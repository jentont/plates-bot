"""Only an in-memory SQLite database and a fake Telegram client."""
import asyncio
import sqlite3
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from platesbot import rewards
from platesbot.admin import Admin
from platesbot.storage import Storage
from platesbot.tg import TelegramError


CID = -1001234567890
LINK = "https://t.me/testchannel"


class RewardsTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.store = Storage(Path(":memory:"), 30, 600, 5, 3600)
        self.addCleanup(self.store.db.close)
        self.store.touch_user({"id": 7})
        rewards.migrate(self.store.db)
        rewards.configure(self.store, CID, "Канал", LINK)
        self.bot_status = "administrator"
        self.member = {"status": "member"}
        self.tg = AsyncMock()
        self.tg.me = {"id": 99}
        self.tg.raw.side_effect = self.raw

        def user_of(request):
            if request.headers.get("X-Init-Data") != "test":
                raise web.HTTPUnauthorized()
            return {"id": 7}

        routes = web.RouteTableDef()
        rewards.install(routes, self.store, user_of, self.tg)
        app = web.Application()
        app.add_routes(routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.headers = {"X-Init-Data": "test"}

    async def raw(self, method, **kw):
        if method == "getChat":
            return {"id": CID, "type": "channel", "title": "<Канал>", "username": "testchannel"}
        self.assertEqual(method, "getChatMember")
        uid = kw["user_id"]
        if uid == 99:
            return {"user": {"id": uid}, "status": self.bot_status}
        self.assertEqual(uid, 7)
        await asyncio.sleep(0.01)
        return {"user": {"id": uid}, **self.member}

    async def claim(self, cid=CID):
        return await self.client.post("/api/rewards/claim", headers=self.headers,
                                      json={"id": cid, "user_id": 8, "money": 999999})

    async def test_avatar_access_and_cache(self):
        path = f"/api/rewards/avatar/{CID}"
        self.assertEqual((await self.client.get(path)).status, 401)
        self.tg.raw.side_effect = [{"photo": {"small_file_id": "id"}}, {"file_path": "photos/photo.jpg"}]
        self.tg.base = "https://api.telegram.org/bottest/"
        from unittest.mock import MagicMock
        self.tg.session = MagicMock()
        async def chunks(size):
            yield b"\xff\xd8photo"
        resp = self.tg.session.get.return_value.__aenter__.return_value
        resp.status = 200
        resp.content.iter_chunked = chunks
        for _ in range(2):
            result = await self.client.get(path, headers=self.headers)
            self.assertEqual(await result.read(), b"\xff\xd8photo")
        self.tg.session.get.assert_called_once_with("https://api.telegram.org/file/bottest/photos/photo.jpg", allow_redirects=False)
        rewards.set_active(self.store, CID, False)
        self.assertEqual((await self.client.get(path, headers=self.headers)).status, 404)

    async def test_authenticated_and_validated(self):
        self.assertEqual((await self.client.get("/api/rewards")).status, 401)
        self.assertEqual((await self.client.post("/api/rewards/claim")).status, 401)
        for bad in [True, "1", None, 1, -2**70, 1.2]:
            self.assertEqual((await self.claim(bad)).status, 400)
        self.assertEqual((await self.claim(-5)).status, 404)
        self.tg.raw.assert_not_called()

    async def test_concurrent_and_readded(self):
        responses = await asyncio.gather(self.claim(), self.claim())
        data = [await r.json() for r in responses]
        self.assertEqual(sum(d["paid"] for d in data), 1)
        for d in data:
            self.assertEqual(d["wallet"]["money"], 10000)
            self.assertEqual(d["energy"]["current"], 35)
            self.assertTrue(d["tasks"][0]["claimed"])
        rewards.set_active(self.store, CID, False)
        self.assertEqual((await self.claim()).status, 404)
        rewards.migrate(self.store.db)
        rewards.configure(self.store, CID, "Новое имя", LINK)
        self.assertFalse((await (await self.claim()).json())["paid"])
        self.store.touch_user({"id": 8})
        self.assertTrue(rewards.payout(self.store, 8, CID))
        self.assertEqual(rewards.stats(self.store)[0]["today"], 2)
        rewards.configure(self.store, CID-1, "Ещё", LINK)
        self.assertTrue((await (await self.claim(CID-1)).json())["paid"])
        self.assertEqual(self.store.wallet(7)["money"], 20000)

    async def test_fail_closed(self):
        for member in [{"status": "left", "is_member": True}, {"status": "kicked"},
                       {"status": "restricted", "is_member": False}]:
            self.member = member
            self.assertEqual((await self.claim()).status, 403)
        for member in [{}, {"status": "restricted"}, {"status": "member", "user": {"id": 8}}]:
            self.member = member
            self.assertEqual((await self.claim()).status, 503)
        self.member = {"status": "member"}
        self.bot_status = "member"
        self.assertEqual((await self.claim()).status, 503)
        for error in [TelegramError("getChatMember", 400, "error"), asyncio.TimeoutError()]:
            self.tg.raw.side_effect = error
            self.assertEqual((await self.claim()).status, 503)
        self.assertEqual(rewards.stats(self.store)[0]["total"], 0)
        self.assertEqual(self.store.wallet(7)["money"], 0)

    async def test_empty_energy_and_regeneration(self):
        with self.store.db as db:
            db.execute("UPDATE users SET energy=0,energy_ts=?", (time.time()-650,))
        self.member = {"status": "restricted", "is_member": True}
        result = await (await self.claim()).json()
        self.assertEqual(result["energy"]["current"], 6)
        self.assertLessEqual(result["energy"]["next_in"], 550)

    async def test_disabled_during_check(self):
        async def disable(method, **kw):
            if kw["user_id"] == 7:
                rewards.set_active(self.store, CID, False)
            return await self.raw(method, **kw)
        self.tg.raw.side_effect = disable
        self.assertEqual((await self.claim()).status, 404)
        self.assertEqual(rewards.stats(self.store)[0]["total"], 0)

    async def test_atomic_rollback(self):
        self.store.db.execute("""CREATE TRIGGER fail BEFORE UPDATE OF money ON users
            BEGIN SELECT RAISE(ABORT, 'test'); END""")
        with self.assertRaises(sqlite3.IntegrityError):
            rewards.payout(self.store, 7, CID)
        self.assertEqual(rewards.stats(self.store)[0]["total"], 0)
        self.assertEqual(self.store.energy(7)["current"], 30)
        self.assertEqual(self.store.wallet(7)["money"], 0)

    async def test_admin_and_mandatory_are_separate(self):
        admin = Admin(self.tg, self.store, None, SimpleNamespace(admin_ids={7}))
        cq = {"from": {"id": 7}, "id": "a", "message": {"chat": {"id": 7}, "message_id": 1}}
        await admin.on_callback({**cq, "data": f"a:rw:0:0:{CID}"})
        self.assertEqual(rewards.listing(self.store, 7)["tasks"], [])
        await admin.on_callback({**cq, "data": "a:rw:add"})
        msg = {"chat": {"type": "private"}, "text": "@testchannel"}
        self.assertFalse(await admin.on_message({**msg, "from": {"id": 8}}))
        self.assertTrue(await admin.on_message({**msg, "from": {"id": 7}}))
        self.assertIn("&lt;Канал&gt;", admin._rewards_screen()[0])
        self.assertEqual(self.store.sponsors(False), [])
        data = await (await self.client.get("/api/rewards", headers=self.headers)).json()
        self.assertEqual(data["tasks"][0]["link"], LINK)
        self.assertFalse(data["tasks"][0]["claimed"])

    async def test_partner_level_and_history(self):
        admin = Admin(self.tg, self.store, None, SimpleNamespace(admin_ids={7}))
        await admin.on_callback({"from":{"id":7}, "id":"a", "data":f"a:rw:0:x3:{CID}",
                                 "message":{"chat":{"id":7},"message_id":1}})
        data = await (await self.claim()).json()
        self.assertEqual(data["wallet"]["money"], 30000)
        self.assertEqual(data["reward"]["energy"], 15)
        rewards.set_multiplier(self.store, CID, 1)
        self.assertFalse((await (await self.claim()).json())["paid"])
        self.assertEqual(rewards.stats(self.store)[0]["units"], 3)

    async def test_sponsor_groups(self):
        admin = Admin(self.tg, self.store, None, SimpleNamespace(admin_ids={7}))
        for kind, cid in [("group", -45678), ("supergroup", CID-2)]:
            async def chat(method, **kw):
                if method == "getChat":
                    return dict(type=kind, id=cid, title="Группа", username="mygroup" if kind=="supergroup" else None)
                if method == "createChatInviteLink":
                    return {"invite_link":"https://t.me/+private"}
                return await self.raw(method, **kw)
            self.tg.raw.side_effect = chat
            data = {}
            admin.state[7] = ("reward", data)
            await admin._got_reward(7, {"text":str(cid)}, data)
            links = [t["link"] for t in rewards.listing(self.store,7)["tasks"]]
            self.assertIn("https://t.me/mygroup" if kind=="supergroup" else "https://t.me/+private", links)
            self.member = {"status":"restricted","is_member":False}
            self.assertFalse((await (await self.claim(cid)).json()).get("paid"))
            self.member = {"status":"member"}
            self.assertTrue((await (await self.claim(cid)).json())["paid"])
            self.assertFalse((await (await self.claim(cid)).json())["paid"])
