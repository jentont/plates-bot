"""Добровольные подписки. История выплат сохраняется при отключении канала."""
from __future__ import annotations

import asyncio
from collections import OrderedDict
import time

from aiohttp import ClientError, web

from .tg import TelegramError

ENERGY = 5
MONEY = 10_000
TG_ERRORS = (TelegramError, ClientError, asyncio.TimeoutError, ValueError, KeyError, TypeError, AttributeError)


def migrate(db):
    db.execute("""CREATE TABLE IF NOT EXISTS reward_channels (
        chat_id INTEGER PRIMARY KEY, title TEXT NOT NULL, link TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1)""")
    db.execute("""CREATE TABLE IF NOT EXISTS reward_claims (
        chat_id INTEGER NOT NULL, user_id INTEGER NOT NULL, ts REAL NOT NULL,
        PRIMARY KEY (chat_id, user_id))""")
    for table in ("reward_channels", "reward_claims"):
        if "multiplier" not in {row[1] for row in db.execute(f"PRAGMA table_info({table})")}:
            db.execute(f"ALTER TABLE {table} ADD COLUMN multiplier INTEGER NOT NULL DEFAULT 1")
    db.execute("CREATE INDEX IF NOT EXISTS reward_user ON reward_claims(user_id)")


def configure(storage, chat_id, title, link):
    with storage.lock, storage.db as db:
        db.execute("""INSERT INTO reward_channels(chat_id,title,link) VALUES (?,?,?)
            ON CONFLICT(chat_id) DO UPDATE SET title=excluded.title,link=excluded.link,active=1""",
                   (chat_id, title, link))


def set_multiplier(storage, cid, factor):
    if factor not in (1, 2, 3):
        raise ValueError("Invalid reward multiplier")
    with storage.lock, storage.db as db:
        db.execute("UPDATE reward_channels SET multiplier=? WHERE chat_id=?", (factor, cid))


def prize(factor):
    return {"energy": ENERGY * factor, "money": MONEY * factor}


def set_active(storage, chat_id, active):
    with storage.lock, storage.db as db:
        db.execute("UPDATE reward_channels SET active=? WHERE chat_id=?", (int(active), chat_id))


def stats(storage):
    return [dict(r) for r in storage.db.execute("""
        SELECT c.*, COALESCE(SUM(p.multiplier),0) AS units, COUNT(p.user_id) AS total, COUNT(CASE WHEN p.ts>? THEN 1 END) AS today
        FROM reward_channels c LEFT JOIN reward_claims p USING(chat_id)
        GROUP BY c.chat_id ORDER BY c.active DESC, c.title, c.chat_id""", (time.time() - 86400,))]


def listing(storage, uid):
    rows = storage.db.execute("""
        SELECT c.chat_id AS id, c.title, c.link, c.multiplier, p.user_id IS NOT NULL AS claimed
        FROM reward_channels c LEFT JOIN reward_claims p ON c.chat_id=p.chat_id AND p.user_id=?
        WHERE c.active=1 ORDER BY claimed, c.title, c.chat_id""", (uid,))
    return {"tasks": [dict(r, claimed=bool(r["claimed"]), reward=prize(r["multiplier"])) for r in rows],
            "reward": {"energy": ENERGY, "money": MONEY}}


async def check_admin(tg, chat_id):
    bot_id = tg.me["id"]
    result = await tg.raw("getChatMember", chat_id=chat_id, user_id=bot_id)
    return result["user"]["id"] == bot_id and result["status"] in ("administrator", "creator")


async def subscribed(tg, chat_id, uid):
    if not await check_admin(tg, chat_id):
        return None
    member = await tg.raw("getChatMember", chat_id=chat_id, user_id=uid)
    if member["user"]["id"] != uid:
        return None
    status = member["status"]
    if status in ("member", "administrator", "creator"):
        return True
    if status == "restricted" and isinstance(member.get("is_member"), bool):
        return member["is_member"]
    return False if status in ("left", "kicked") else None


def payout(storage, uid, chat_id):
    # Сначала пишем, чтобы SQLite сериализовал выплаты даже на разных соединениях.
    with storage.lock, storage.db as db:
        inserted = db.execute("""
            INSERT INTO reward_claims(chat_id,user_id,ts,multiplier)
            SELECT chat_id,?,?,multiplier FROM reward_channels WHERE chat_id=? AND active=1
            ON CONFLICT(chat_id,user_id) DO NOTHING""", (uid, time.time(), chat_id))
        if not inserted.rowcount:
            return False
        user = db.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        if user is None:
            raise LookupError("Unknown reward recipient")
        energy, ts = storage._energy_now(user)
        factor = db.execute("SELECT multiplier FROM reward_claims WHERE chat_id=? AND user_id=?",
                            (chat_id, uid)).fetchone()[0]
        energy += ENERGY * factor
        if energy >= storage.energy_max:
            ts = time.time()
        db.execute("UPDATE users SET energy=?,energy_ts=?,money=money+? WHERE id=?",
                   (energy, ts, MONEY * factor, uid))
        return True


def install(routes, storage, user_of, tg):
    def response(data, status=200):
        return web.json_response(data, status=status, headers={"Cache-Control": "no-store"})

    @routes.get("/api/rewards")
    async def tasks(request):
        return response(listing(storage, user_of(request)["id"]))

    # Keep the Bot API file URL (which contains the token) on the server.
    photos = OrderedDict()
    locks = [asyncio.Lock() for _ in range(16)]

    async def fetch_avatar(cid):
        chat = await tg.raw("getChat", chat_id=cid)
        file_id = (chat.get("photo") or {}).get("small_file_id")
        if not file_id:
            return None
        info = await tg.raw("getFile", file_id=file_id)
        url = tg.base.replace("/bot", "/file/bot", 1) + info["file_path"]
        async with tg.session.get(url, allow_redirects=False) as resp:
            if resp.status != 200:
                return None
            data = bytearray()
            async for chunk in resp.content.iter_chunked(16384):
                data.extend(chunk)
                if len(data) > 512 * 1024:
                    return None
            if data.startswith((b"\xff\xd8", b"\x89PNG")):
                return bytes(data)
        return None

    @routes.get("/api/rewards/avatar/{cid}")
    async def avatar(request):
        user_of(request)
        try:
            cid = int(request.match_info["cid"])
        except ValueError:
            raise web.HTTPNotFound()
        if not tg or not -(2**52) < cid < 0 or not storage.db.execute(
                "SELECT 1 FROM reward_channels WHERE chat_id=? AND active=1", (cid,)).fetchone():
            raise web.HTTPNotFound()
        async with locks[cid % len(locks)]:
            expires, data = photos.get(cid, (0, None))
            if expires <= time.monotonic():
                try:
                    data = await asyncio.wait_for(fetch_avatar(cid), timeout=5)
                except TG_ERRORS:
                    data = None
                photos[cid] = (time.monotonic() + (1800 if data else 60), data)
                photos.move_to_end(cid)
                if len(photos) > 64:
                    photos.popitem(last=False)
        if not data:
            raise web.HTTPNotFound()
        return web.Response(body=data, content_type="image/png" if data.startswith(b"\x89") else "image/jpeg",
                            headers={"Cache-Control": "private, max-age=600", "X-Content-Type-Options": "nosniff"})

    @routes.post("/api/rewards/claim")
    async def claim(request):
        uid = user_of(request)["id"]
        try:
            body = await request.json()
        except (ValueError, LookupError):
            body = None
        cid = body.get("id") if isinstance(body, dict) else None
        if type(cid) is not int or not -(2**52) < cid < 0:
            return response({"error": "invalid_task"}, 400)

        def result(paid):
            factor = storage.db.execute("SELECT multiplier FROM reward_claims WHERE chat_id=? AND user_id=?",
                                        (cid, uid)).fetchone()[0]
            return response({**listing(storage, uid), "ok": True, "paid": paid, "reward": prize(factor),
                             "energy": storage.energy(uid), "wallet": storage.wallet(uid)})

        def existing():
            row = storage.db.execute("""
                SELECT p.user_id FROM reward_channels c LEFT JOIN reward_claims p
                ON p.chat_id=c.chat_id AND p.user_id=? WHERE c.chat_id=? AND c.active=1""",
                                     (uid, cid)).fetchone()
            if row is None:
                return response({"error": "task_unavailable"}, 404)
            if row[0] is not None:
                return result(False)
            return None

        previous = existing()
        if previous is not None:
            return previous
        try:
            joined = await asyncio.wait_for(subscribed(tg, cid, uid), timeout=12) if tg else None
        except TG_ERRORS:
            joined = None
        if joined is None:
            return response({"error": "check_failed"}, 503)
        if not joined:
            return response({"error": "not_subscribed"}, 403)
        if payout(storage, uid, cid):
            return result(True)
        previous = existing()
        return previous if previous is not None else response({"error": "task_unavailable"}, 404)
