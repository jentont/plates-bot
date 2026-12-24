import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from platesbot import collectibles as c
from platesbot.storage import Storage
from core.plates import generate
from core.rarity import evaluate


class CollectionTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "test.db"
        self.connect()
        for uid in (1, 2, 3):
            self.s.touch_user({"id":uid})
        self.db.execute("UPDATE users SET money=1000000")
        self.db.commit()

    def connect(self):
        self.s = Storage(self.path, 30, 90, 5, 86400)
        self.db = self.s.db
        self.addCleanup(self.db.close)

    def new(self, uid=1, country="RU"):
        plate = generate(country)
        rid = self.s.add_roll(uid, plate, evaluate(plate), "app")["id"]
        self.s.save_roll(rid, uid)
        c.transact(self.s, uid, dict(action="upgrade", id=rid))
        return rid

    def bid(self, uid, price):
        c.transact(self.s, uid, dict(action="bid", id=1, price=price))

    def test_upgrade_guards(self):
        rid = self.new()
        for uid in (1,2):
            with self.assertRaises(c.Invalid):
                c.transact(self.s,uid,dict(action="upgrade",id=rid))
        self.assertEqual(self.s.wallet(1)["money"],990000)
        self.assertTrue(self.s.get_roll(rid)["forever"])

    def test_escrow_and_reboot(self):
        rid = self.new()
        c.transact(self.s,1,dict(action="list",id=rid,hours=1,price=10000))
        self.assertIsNone(self.s.drop_from_garage(rid,1))
        self.assertEqual(self.s.sell_roll(rid,1,lambda _:10000,True)[0],"listed")
        with self.assertRaises(c.Invalid):
            c.transact(self.s,1,dict(action="craft",ids=[rid]))
        with self.assertRaises(c.Invalid):
            self.bid(1,10000)
        self.bid(2,10000)
        with self.assertRaises(c.Invalid):
            c.transact(self.s,1,dict(action="cancel",id=1))
        with self.assertRaises(c.Invalid):
            self.bid(3,10000)
        self.assertEqual(self.s.wallet(2)["money"],990000)
        self.bid(3,20000)
        self.assertEqual(self.s.wallet(2)["money"],1000000)
        self.db.close()
        self.connect()
        for _ in range(2):
            with self.db:
                c.settle(self.db,10**11)
        self.assertEqual(self.s.wallet(1)["money"],1010000)
        self.assertEqual(self.s.wallet(3)["money"],980000)
        self.assertEqual(self.s.garage(3)[0]["id"],rid)
        self.assertFalse(self.s.garage(1))
        self.assertEqual(self.s.sell_roll(rid,1,lambda _:1)[0],"missing")

    def test_cancel(self):
        rid=self.new()
        c.transact(self.s,1,dict(action="list",id=rid,hours=1,price=10000))
        c.transact(self.s,1,dict(action="cancel",id=1))
        self.assertTrue(self.s.drop_from_garage(rid,1))

    def test_burn(self):
        rid=self.new()
        with patch.object(c.rng,"randrange",return_value=999):
            self.assertIsNone(c.transact(self.s,1,dict(action="craft",ids=[rid])))
        self.assertFalse(self.s.garage(1))
        self.assertEqual(self.s.save_roll(rid,1)[0],"sold")

    def test_craft(self):
        ids=[self.new() for _ in range(4)]
        for invalid in [[],[ids[0]]*2,[True],ids+[88],[self.new(2)],[ids[0],self.new(country="US")]]:
            with self.assertRaises(c.Invalid):
                c.transact(self.s,1,dict(action="craft",ids=invalid))
        with patch.object(c.rng,"randrange",return_value=0):
            out=c.transact(self.s,1,dict(action="craft",ids=ids))
        self.assertTrue(self.s.get_roll(out)["forever"])
        for spent in [ids,[out]]:
            with self.assertRaises(c.Invalid):
                c.transact(self.s,1,dict(action="craft",ids=spent))
        self.assertEqual(len(self.s.garage(1)),2)

    def test_rollback(self):
        rid=self.new()
        with patch.object(c.rng,"randrange",return_value=0), patch.object(c,"mint",side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                c.transact(self.s,1,dict(action="craft",ids=[rid]))
        self.assertEqual(self.s.garage(1)[0]["id"],rid)
        self.assertEqual(self.db.execute("PRAGMA integrity_check").fetchone()[0],"ok")
