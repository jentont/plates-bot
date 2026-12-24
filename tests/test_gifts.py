import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from platesbot.admin import Admin


class GiftTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tg = AsyncMock()
        self.tg.raw.side_effect = self.api
        self.admin = Admin(self.tg, None, None, SimpleNamespace(admin_ids=(7,8)))
        self.balance = 180
        self.price = 15
        self.sent = []
        self.timeout = False

    async def api(self, method, **kw):
        if method=="getChat":
            return {"id": 123, "type":"private", "first_name":"<Tester>"}
        if method=="getAvailableGifts":
            return {"gifts":[{"id":"bear","star_count":self.price,"sticker":{"emoji":"🧸"}}]}
        if method=="getMyStarBalance":
            return {"amount":self.balance}
        if method=="sendGift":
            if self.timeout and len(self.sent)==2:
                raise asyncio.TimeoutError()
            self.sent.append(kw)
            return True
        self.fail(method)

    async def click(self, data, uid=7, chat=7):
        await self.admin.on_callback({"from":{"id":uid},"id":"1","data":data,
            "message":{"chat":{"id":chat,"type":"private"},"message_id":1}})

    async def say(self,text):
        await self.admin.on_message({"from":{"id":7},"chat":{"id":7,"type":"private"},"text":text})

    def button(self, part):
        return next(b["callback_data"] for row in self.tg.call_args.kwargs["reply_markup"]["inline_keyboard"]
                    for b in row if part in b["text"])

    async def draft(self):
        await self.say("/admin")
        await self.click(self.button("Отправить подарок"))
        await self.say("123")
        await self.click(self.button("Мишка"))
        await self.click(self.button("6×"))
        await self.say("Удачи <3")
        self.assertFalse(self.sent)

    async def test_send_once(self):
        await self.draft()
        pay=self.button("90 Stars")
        with patch("platesbot.gifts.asyncio.sleep",new_callable=AsyncMock):
            await asyncio.gather(self.click(pay),self.click(pay))
            await self.click(pay)
        self.assertEqual(self.sent,[dict(user_id=123,gift_id="bear",text="Удачи <3")]*6)

    async def test_permissions(self):
        for uid,chat in [(7,-1),(8,8),(9,9)]:
            await self.click("a:gift:new",uid,chat)
        self.assertFalse(self.admin.state)

    async def test_recheck(self):
        await self.draft()
        self.price=20
        await self.click(self.button("90 Stars"))
        self.assertFalse(self.sent)
        self.balance=1
        await self.draft()
        self.assertNotIn(7,self.admin.state)

    async def test_timeout(self):
        await self.draft()
        self.timeout=True
        with patch("platesbot.gifts.asyncio.sleep",new_callable=AsyncMock):
            await self.click(self.button("90 Stars"))
        self.assertEqual(len(self.sent),2)
        self.assertIn("неизвестен",self.tg.call_args.kwargs["text"])

    async def test_cancel(self):
        await self.draft()
        pay=self.button("90 Stars")
        await self.click(self.button("Отмена"))
        await self.click(pay)
        self.assertFalse(self.sent)
