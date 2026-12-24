"""Бэкап базы в Telegram и восстановление после передеплоя.

Хостинг пересоздаёт контейнер при каждом обновлении, и файл SQLite внутри него
пропадает. Поэтому бот сам держит копию базы в Telegram:

* раз в BACKUP_EVERY секунд, если в базе что-то поменялось, отправляет сжатую
  копию документом в чат-хранилище и закрепляет её;
* до миграций проверяет локальную базу, восстанавливает только пустую
  и сохраняет проверенный снимок рядом с базой один раз на релиз.

Куда складывать: BACKUP_CHAT (id приватного канала, где бот админ с правом
закреплять), иначе личка первого админа из ADMIN_IDS. Оба варианта заданы в
переменных окружения, поэтому переживают потерю базы — в отличие от настроек
из админки, которые живут в самой базе.
"""
from __future__ import annotations

import asyncio
import gzip
import logging
import os
import re
import sqlite3
import tempfile
import time
from contextlib import closing
from pathlib import Path

import aiohttp

from .tg import TelegramError

log = logging.getLogger("backup")
API = "https://api.telegram.org"          # переопределяется в тестах


def target(config) -> int | None:
    if config.backup_chat:
        try:
            return int(config.backup_chat)
        except ValueError:
            log.warning("BACKUP_CHAT не число: %s", config.backup_chat)
    return config.admin_ids[0] if config.admin_ids else None


def _readonly(path: Path) -> sqlite3.Connection:
    return sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True)


def _counts(path: Path) -> tuple[int, int]:
    """Ошибки чтения и чужая схема никогда не означают пустую базу."""
    with closing(_readonly(path)) as db:
        db.execute("BEGIN")
        if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise RuntimeError(f"Нарушена целостность SQLite: {path}")
        tables = {row[0] for row in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*'")}
        if not {"users", "rolls"} <= tables:
            raise RuntimeError(f"Неизвестная схема SQLite: {path}")
        for table in ("users", "rolls"):
            db.execute(f"SELECT id FROM {table} LIMIT 0")
        users = db.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        rolls = db.execute("SELECT COUNT(*) FROM rolls").fetchone()[0]
        return users, rolls


def _local_counts(path: Path, *, dev: bool = False) -> tuple[int, int]:
    try:
        size = path.stat().st_size
    except FileNotFoundError:
        size = 0
    if size:
        counts = _counts(path)
        if not counts[0] and not dev:
            # Даже без игроков могут остаться настройки, чаты и имущество.
            with closing(_readonly(path)) as db:
                tables = db.execute("SELECT name FROM sqlite_master WHERE type='table' "
                                    "AND name NOT GLOB 'sqlite_*'")
                for (table,) in tables:
                    name = table.replace('"', '""')
                    if db.execute(f'SELECT 1 FROM "{name}" LIMIT 1').fetchone():
                        raise RuntimeError(f"Нет игроков, но таблица {table} содержит данные. Нужна ручная проверка")
        return counts
    if any(Path(f"{path}{suffix}").exists() for suffix in ("-wal", "-shm", "-journal")):
        raise RuntimeError("Найдены файлы журнала без основной базы")
    return 0, 0


def _copy_database(source: sqlite3.Connection, dest: Path) -> None:
    with closing(sqlite3.connect(str(dest))) as db:
        source.backup(db)
        # Снимок должен быть самостоятельным файлом даже для источника в WAL.
        db.execute("PRAGMA journal_mode=DELETE")


def snapshot_path(path: Path) -> Path:
    return path.with_name(path.name + ".pre-nomeralab-v1.sqlite3")


def ensure_snapshot(path: Path) -> Path:
    """Публикуем снимок только после закрытия и независимой проверки."""
    dest = snapshot_path(path)
    if dest.exists():
        _counts(dest)
        return dest
    with tempfile.TemporaryDirectory(dir=path.parent) as folder:
        stage = Path(folder) / "snapshot.db"
        with closing(_readonly(path)) as source:
            source.execute("BEGIN")
            expected = tuple(source.execute(f"SELECT COUNT(*) FROM {name}").fetchone()[0]
                             for name in ("users", "rolls"))
            _copy_database(source, stage)
        if _counts(stage) != expected:
            raise RuntimeError("Снимок SQLite не совпадает с исходной базой")
        # Атомарное создание без замены уже сохранённого снимка.
        os.link(stage, dest)
    return dest


PLAYERS_RE = re.compile(r"Игроков (\d+)")


def is_backup(doc: dict | None) -> bool:
    return bool(doc) and str(doc.get("file_name", "")).startswith("plates-backup")


async def download(token: str, file_id: str) -> Path:
    """Скачать файл бэкапа из Telegram и распаковать во временный .db. Бросает RuntimeError с понятным текстом."""
    base = f"{API}/bot{token}/"
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=90)) as s:
        async with s.post(base + "getFile", json={"file_id": file_id}) as r:
            path = ((await r.json(content_type=None)).get("result") or {}).get("file_path")
        if not path:
            raise RuntimeError("Telegram не отдал файл (больше 20 МБ?)")
        async with s.get(f"{API}/file/bot{token}/{path}") as r:
            blob = await r.read()
    try:
        raw = gzip.decompress(blob)
    except OSError as e:
        raise RuntimeError(f"бэкап повреждён: {e}") from e
    with tempfile.NamedTemporaryFile(delete=False, suffix=".db") as tmp:
        tmp.write(raw)
    path = Path(tmp.name)
    try:
        if not _counts(path)[0]:
            raise RuntimeError("в бэкапе нет игроков")
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return path


async def pinned(token: str, chat: int) -> dict:
    """Закреплённое сообщение в чате бэкапов (или {})."""
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=30)) as s:
        async with s.post(f"{API}/bot{token}/getChat", json={"chat_id": chat}) as r:
            info = await r.json(content_type=None)
    if not info.get("ok") or not isinstance(info.get("result"), dict):
        raise RuntimeError("Не удалось проверить закреплённый бэкап Telegram")
    return info["result"].get("pinned_message") or {}


def _marker(path: Path) -> Path:
    return path.with_name(path.name + ".established")


async def restore_if_empty(config) -> str:
    path = config.db_path
    dev = getattr(config, "dev_mode", False)
    users, _ = _local_counts(path, dev=dev)
    if dev:
        return "DEV_MODE: без восстановления из Telegram"
    if users:
        _marker(path).touch(exist_ok=True)
        return f"база на месте ({users} игроков)"

    required = getattr(config, "require_existing_db", False) or _marker(path).exists()
    snapshot = snapshot_path(path)
    if snapshot.exists() and _counts(snapshot)[0]:
        required = True
    chat = target(config)
    message = await pinned(config.bot_token, chat) if config.bot_token and chat else {}
    doc = message.get("document")
    if not is_backup(doc):
        if required or PLAYERS_RE.search(message.get("caption") or ""):
            raise RuntimeError("База потеряна, закреплённый бэкап недоступен. Запуск остановлен")
        return "первый запуск без бэкапа"

    existed = path.exists()
    tmp = await download(config.bot_token, doc["file_id"])
    try:
        restored = _counts(tmp)
        found = PLAYERS_RE.search(message.get("caption") or "")
        if not restored[0] or (found and restored[0] != int(found.group(1))):
            raise RuntimeError("Число игроков в бэкапе не прошло проверку")
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=path.parent) as folder:
            stage = Path(folder) / "restore.db"
            with closing(_readonly(tmp)) as source:
                _copy_database(source, stage)
            if _counts(stage) != restored or _local_counts(path)[0]:
                raise RuntimeError("База изменилась при восстановлении")
            if any(Path(f"{path}{suffix}").exists() for suffix in ("-wal", "-shm", "-journal")):
                raise RuntimeError("Перед восстановлением требуется проверить журналы SQLite")
            if existed:
                stage.replace(path)
            else:
                os.link(stage, path)
            _marker(path).touch(exist_ok=True)
    finally:
        tmp.unlink(missing_ok=True)
    return f"база восстановлена: {restored[0]} игроков, {restored[1]} бросков"


async def prepare_database(config) -> str:
    """Обязательная точка входа перед первым Storage(...)."""
    result = await restore_if_empty(config)
    path = config.db_path
    if path.exists() and path.stat().st_size:
        result += f", снимок: {ensure_snapshot(path)}"
    return result


class Backup:
    def __init__(self, tg, storage, config):
        self.tg, self.storage, self.config = tg, storage, config
        self.last_sig: tuple | None = None
        self.last_users = 0
        self._lock = asyncio.Lock()
        self.last_at = 0.0
        self.last_msg: int | None = None
        self.last_day = ""
        self.status = "ещё не делали"

    def _signature(self) -> tuple:
        db = self.storage.db
        one = lambda sql: db.execute(sql).fetchone()[0]  # noqa: E731
        return (one("SELECT COUNT(*) FROM users"), one("SELECT COALESCE(MAX(id), 0) FROM rolls"),
                one("SELECT COALESCE(SUM(saved + sold + forever), 0) FROM rolls"),
                one("SELECT COALESCE(SUM(energy + money), 0) FROM users"),
                one("SELECT COUNT(*) FROM user_cars"), one("SELECT COUNT(*) FROM sponsors"),
                one("SELECT COUNT(*) FROM settings"), db.total_changes)

    def _dump(self) -> tuple[bytes, int, int]:
        """Согласованная копия через sqlite backup API, сжатая gzip."""
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "copy.db"
            with self.storage.lock:
                _copy_database(self.storage.db, path)
            users, _ = _counts(path)
            with closing(_readonly(path)) as db:
                last_roll = db.execute("SELECT COALESCE(MAX(id), 0) FROM rolls").fetchone()[0]
            return gzip.compress(path.read_bytes(), 9), users, last_roll

    async def run_once(self, force: bool = False) -> str:
        async with self._lock:
            return await self._publish(force)

    async def _publish(self, force: bool) -> str:
        sig = self._signature()
        if sig[0] and not self.config.dev_mode and not _marker(self.config.db_path).exists():
            _marker(self.config.db_path).touch()
        chat = target(self.config)
        if not chat:
            self.status = "некуда сохранять: задай ADMIN_IDS или BACKUP_CHAT"
            return self.status
        if not force and sig == self.last_sig:
            return self.status
        if not sig[0]:
            self.status = "пропустил: пустая база"
            return self.status
        blob, users, last_roll = await asyncio.to_thread(self._dump)
        if not users:
            self.status = "пропустил: пустой снимок"
            return self.status
        try:
            message = await pinned(self.config.bot_token, chat)
        except Exception:
            self.status = "пропустил: не удалось проверить закреплённый бэкап"
            log.warning(self.status)
            return self.status
        caption = message.get("caption") or ""
        found = PLAYERS_RE.search(caption)
        if is_backup(message.get("document")) and not found:
            self.status = "пропустил: неизвестно число игроков в закреплённом бэкапе"
            return self.status
        if found:
            self.last_users = max(self.last_users, int(found.group(1)))
        # В старых подписях «бросков» означает MAX(id), поскольку purge удаляет старые строки.
        previous_roll = re.search(r"бросков (\d+)", caption)
        if users < self.last_users or (previous_roll and last_roll < int(previous_roll.group(1))):
            self.status = "пропустил: игроков или бросков меньше, чем в предыдущей копии. Проверь /restore"
            log.warning(self.status)
            return self.status
        stamp = time.strftime("%Y-%m-%d %H:%M", time.gmtime(time.time() + 3 * 3600))
        try:
            sent = await self.tg.raw("sendDocument", chat_id=chat, disable_notification=True,
                                     files={"document": (f"plates-backup-{stamp.replace(' ', '_').replace(':', '-')}.db.gz", blob)},
                                     caption=f"💾 Бэкап базы «Номера» · {stamp} МСК\nИгроков {users}, бросков {last_roll}")
            await self.tg.raw("pinChatMessage", chat_id=chat, message_id=sent["message_id"], disable_notification=True)
        except TelegramError as e:
            self.status = f"не отправился в {chat}: {e.description}"
            log.warning(self.status)
            return self.status
        # Первая копия за сутки остаётся навсегда (для отката), промежуточные за день заменяют друг друга
        day = stamp[:10]
        if day != self.last_day:
            self.last_day, self.last_msg = day, None
        else:
            if self.last_msg:
                try:
                    await self.tg.raw("deleteMessage", chat_id=chat, message_id=self.last_msg)
                except TelegramError:
                    pass
            self.last_msg = sent["message_id"]
        self.last_sig, self.last_users, self.last_at = sig, users, time.time()
        self.status = f"последний: {stamp} МСК, {len(blob) // 1024} КБ, игроков {users}"
        log.info("бэкап: %s", self.status)
        return self.status

    async def restore(self, file_id: str) -> tuple[int, int]:
        """Вернуть базу из присланного файла бэкапа прямо в работающего бота. Потом сразу свежий бэкап с закрепом."""
        tmp = await download(self.config.bot_token, file_id)
        try:
            users, rolls = _counts(tmp)
            async with self._lock:
                await asyncio.to_thread(self.storage.restore_from, tmp)
                self.last_sig, self.status = None, "восстановлено, делаю свежую копию"
                await self._publish(force=True)
        finally:
            tmp.unlink(missing_ok=True)
        return users, rolls

    async def loop(self) -> None:
        await asyncio.sleep(60)               # дать боту подняться
        while True:
            try:
                await self.run_once()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.exception("бэкап упал")
            await asyncio.sleep(max(120, self.config.backup_every))
