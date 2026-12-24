"""Только временные SQLite и имитация Telegram. Не импортируем config с .env."""
import gzip
import importlib.util
import sqlite3
import sys
import tempfile
import threading
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from platesbot import backup


def populate(path, users=1):
    with closing(sqlite3.connect(path)) as db:
        db.executescript("""
            CREATE TABLE users(id INTEGER PRIMARY KEY, energy DEFAULT 10, money DEFAULT 0);
            CREATE TABLE rolls(id INTEGER PRIMARY KEY, saved, sold, forever);
            CREATE TABLE user_cars(id);
            CREATE TABLE sponsors(id);
            CREATE TABLE settings(key);
        """)
        db.executemany("INSERT INTO users(id) VALUES (?)", [(i + 1,) for i in range(users)])
        db.commit()
    return path


class Safety(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "номера #1.db"
        self.snapshot = backup.snapshot_path(self.path)
        self.config = SimpleNamespace(db_path=self.path, dev_mode=False, require_existing_db=False,
                                      bot_token="test", admin_ids=(1,), backup_chat="")
        self.pin = self.enterContext(patch.object(backup, "pinned", return_value={}))
        self.download = self.enterContext(patch.object(backup, "download"))
        self.doc = {"file_name": "plates-backup-test.db.gz", "file_id": "test"}
        self.enterContext(patch.object(backup.aiohttp, "ClientSession", side_effect=AssertionError("network")))

    async def test_wal_and_once_per_release(self):
        populate(self.path)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
            db.execute("INSERT INTO rolls(id) VALUES (8)")
            db.commit()
            await backup.prepare_database(self.config)
            original = self.snapshot.read_bytes()
            self.assertEqual(backup._counts(self.snapshot), (1, 1))
            db.execute("ALTER TABLE users ADD COLUMN new_feature")
            db.execute("INSERT INTO users(id) VALUES (2)")
            db.commit()
            await backup.prepare_database(self.config)
            self.assertEqual(self.snapshot.read_bytes(), original)
        self.pin.assert_not_awaited()
        self.assertEqual(backup._counts(self.path), (2, 1))

    async def test_corrupt_existing_snapshot_blocks_migration(self):
        populate(self.path)
        self.snapshot.write_bytes(b"bad")
        with self.assertRaises(sqlite3.DatabaseError):
            await backup.prepare_database(self.config)
        self.assertEqual(self.snapshot.read_bytes(), b"bad")

    async def test_failed_verification_does_not_publish(self):
        populate(self.path)
        with patch.object(backup, "_copy_database", side_effect=lambda src, dst: populate(dst, 0)):
            with self.assertRaises(RuntimeError):
                await backup.prepare_database(self.config)
        self.assertFalse(self.snapshot.exists())
        self.assertEqual(backup._counts(self.path), (1, 0))

    async def test_bad_local_never_replaced(self):
        self.path.write_bytes(b"bad")
        with self.assertRaises(sqlite3.DatabaseError):
            await backup.prepare_database(self.config)
        self.assertEqual(self.path.read_bytes(), b"bad")
        self.pin.assert_not_awaited()

    async def test_other_data_is_not_empty(self):
        populate(self.path, 0)
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("INSERT INTO settings VALUES ('important')")
            db.commit()
        self.pin.return_value = {"document": self.doc}
        with self.assertRaises(RuntimeError):
            await backup.prepare_database(self.config)
        self.download.assert_not_awaited()

    async def test_missing_and_empty_restored_before_snapshot(self):
        for empty in (False, True):
            if empty:
                populate(self.path, 0)
            self.pin.return_value = {"document": self.doc, "caption": "Игроков 2"}
            tmp = populate(self.path.with_name("download.db"), 2)
            self.download.return_value = tmp
            await backup.prepare_database(self.config)
            self.assertEqual(backup._counts(self.path), (2, 0))
            self.assertEqual(backup._counts(self.snapshot), (2, 0))
            self.assertFalse(tmp.exists())
            self.snapshot.unlink()
            self.path.unlink()
        self.pin.return_value = {}
        with self.assertRaises(RuntimeError):
            await backup.prepare_database(self.config)

    async def test_restore_rechecks_database_after_download(self):
        self.pin.return_value = {"document": self.doc}

        def download(*args):
            populate(self.path)
            return populate(self.path.with_name("remote.db"), 4)
        self.download.side_effect = download
        with self.assertRaises(RuntimeError):
            await backup.prepare_database(self.config)
        self.assertEqual(backup._counts(self.path), (1, 0))

    async def test_fresh_strict_and_dev(self):
        await backup.prepare_database(self.config)
        self.assertFalse(self.path.exists())
        self.config.require_existing_db = True
        with self.assertRaises(RuntimeError):
            await backup.prepare_database(self.config)
        self.config.dev_mode = True
        self.pin.reset_mock()
        await backup.prepare_database(self.config)
        self.pin.assert_not_awaited()

    async def test_download_failure_is_fatal_even_without_marker(self):
        self.pin.return_value = {"document": self.doc}
        self.download.side_effect = RuntimeError("bad gzip")
        with self.assertRaises(RuntimeError):
            await backup.prepare_database(self.config)
        self.assertFalse(self.path.exists())

    async def test_orphan_wal(self):
        wal = Path(f"{self.path}-wal")
        wal.write_bytes(b"journal")
        with self.assertRaises(RuntimeError):
            await backup.prepare_database(self.config)
        self.assertEqual(wal.read_bytes(), b"journal")

    def saver(self, users):
        db = sqlite3.connect(populate(self.path, users), check_same_thread=False)
        self.addCleanup(db.close)
        tg = SimpleNamespace(raw=AsyncMock(return_value={"message_id": 1}))
        return backup.Backup(tg, SimpleNamespace(db=db, lock=threading.Lock()), self.config)

    async def test_empty_never_published(self):
        saver = self.saver(0)
        await saver.run_once(force=True)
        saver.tg.raw.assert_not_awaited()

    async def test_protect_pin_even_on_forced_backup(self):
        saver = self.saver(2)
        for caption in ("Игроков 3", "Игроков 2, бросков 1", ""):
            self.pin.return_value = {"document": self.doc, "caption": caption}
            await saver.run_once(force=True)
        self.pin.side_effect = RuntimeError("unavailable")
        await saver.run_once(force=True)
        saver.tg.raw.assert_not_awaited()

    async def test_publish_and_recheck_changed_pin(self):
        saver = self.saver(2)
        await saver.run_once()
        send, pin = saver.tg.raw.await_args_list
        self.assertEqual(pin.args[0], "pinChatMessage")
        copy = self.path.with_name("sent.db")
        copy.write_bytes(gzip.decompress(send.kwargs["files"]["document"][1]))
        self.assertEqual(backup._counts(copy), (2, 0))
        self.pin.return_value = {"document": self.doc, "caption": "Игроков 4"}
        await saver.run_once(force=True)
        self.assertEqual(saver.tg.raw.await_count, 2)

    async def test_main_stops_before_storage_on_snapshot_error(self):
        populate(self.path)
        storage = Mock()
        modules = {
            "platesbot.config": SimpleNamespace(config=self.config),
            "platesbot.api": SimpleNamespace(Feed=None, create_app=None),
            "platesbot.game": SimpleNamespace(Game=None),
            "platesbot.storage": SimpleNamespace(Storage=storage),
        }
        with patch.dict(sys.modules, modules), patch("logging.basicConfig"):
            spec = importlib.util.spec_from_file_location(
                "platesbot._test_main", Path(backup.__file__).with_name("main.py"))
            main = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(main)
            with patch.object(backup, "_copy_database", side_effect=OSError("disk full")):
                with self.assertRaisesRegex(OSError, "disk full"):
                    await main.run()
            storage.assert_not_called()
            self.assertFalse(self.snapshot.exists())

    async def test_pin_lookup_error_blocks_empty_start(self):
        self.pin.side_effect = RuntimeError("lookup failed")
        with self.assertRaisesRegex(RuntimeError, "lookup failed"):
            await backup.prepare_database(self.config)
        self.assertFalse(self.path.exists())

    async def test_lost_db_without_marker_but_with_snapshot(self):
        populate(self.snapshot)
        with self.assertRaises(RuntimeError):
            await backup.prepare_database(self.config)
        self.assertFalse(self.path.exists())

    async def test_mismatched_pinned_counts(self):
        self.pin.return_value = {"document": self.doc, "caption": "Игроков 20"}
        self.download.return_value = populate(self.path.with_name("remote.db"), 2)
        with self.assertRaises(RuntimeError):
            await backup.prepare_database(self.config)
        self.assertFalse(self.path.exists())
        self.assertFalse(self.snapshot.exists())

    async def test_incomplete_pinned_message(self):
        self.pin.return_value = {"caption": "Игроков 10"}
        with self.assertRaises(RuntimeError):
            await backup.prepare_database(self.config)
        self.assertFalse(self.path.exists())
