"""Collectible metadata, crafting and escrow in the same SQLite file as wallets."""
import asyncio
import json
import random
import time

from aiohttp import web
from core.plates import generate
from core.rarity import evaluate

COST = 10_000
STEP = 10_000
MAX_PRICE = 10_000_000_000
# Values in permille, indexed by input count and matching attributes.
INHERIT = [[100], [80, 400], [70, 350, 700], [60, 300, 600, 1000]]
MODELS = [("Чёрный хром", 5), ("Платина", 15), ("Шампань", 25), ("Эмаль", 55)]
BACKS = [("Графит", 35), ("Лёд", 30), ("Коньяк", 25), ("Обсидиан", 10)]
PATTERNS = [("Шахматка", 35), ("Искры", 30), ("Ромбы", 25), ("Полосы", 10)]
rng = random.SystemRandom()


def migrate(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS collectibles(
      serial INTEGER PRIMARY KEY AUTOINCREMENT, roll_id INTEGER UNIQUE NOT NULL,
      model INTEGER NOT NULL, backdrop INTEGER NOT NULL, pattern INTEGER NOT NULL,
      chance INTEGER NOT NULL, crafted INTEGER NOT NULL, created REAL NOT NULL,
      consumed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS crafts(
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, inputs TEXT NOT NULL,
      chance INTEGER NOT NULL, output INTEGER, created REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS auctions(
      id INTEGER PRIMARY KEY AUTOINCREMENT, roll_id INTEGER NOT NULL, seller INTEGER NOT NULL,
      price INTEGER NOT NULL, bidder INTEGER, ends REAL NOT NULL, state TEXT NOT NULL DEFAULT 'open');
    CREATE UNIQUE INDEX IF NOT EXISTS auction_active ON auctions(roll_id) WHERE state='open';
    CREATE INDEX IF NOT EXISTS auction_due ON auctions(state,ends);
    CREATE TABLE IF NOT EXISTS auction_bids(
      id INTEGER PRIMARY KEY, auction_id INTEGER NOT NULL, bidder INTEGER NOT NULL,
      amount INTEGER NOT NULL, created REAL NOT NULL);
    """)


class Invalid(Exception):
    pass


def number(value):
    if type(value) is not int or not 0 < value <= 2**53-1:
        raise Invalid("Проверь сумму и выбор номера")
    return value


def draw(items):
    return rng.choices(range(len(items)), weights=[v for _, v in items])[0]


def inherit(rows, field, items):
    attrs = [r[field] for r in rows]
    ticket = rng.randrange(1000)
    for attr in sorted(set(attrs)):
        ticket -= INHERIT[len(rows)-1][attrs.count(attr)-1]
        if ticket < 0:
            return attr
    rest = [i for i in range(len(items)) if i not in attrs]
    return rng.choice(rest) if rest else draw(items)


def mint(db, rid, rows=None):
    if rows:
        model = rng.choice([0, 0, 1, 2])
        bg = inherit(rows, "backdrop", BACKS)
        pattern = inherit(rows, "pattern", PATTERNS)
    else:
        model, bg, pattern = draw(MODELS), draw(BACKS), draw(PATTERNS)
    db.execute("""INSERT INTO collectibles(roll_id,model,backdrop,pattern,chance,crafted,created)
                  VALUES(?,?,?,?,?,?,?)""",
               (rid, model, bg, pattern, 0 if rows else rng.choice([200, 220, 230, 240, 250]),
                int(bool(rows)), time.time()))


def own(db, uid, rid):
    row = db.execute("""SELECT r.country,r.id,c.serial,c.backdrop,c.pattern,c.chance,c.crafted
        FROM rolls r LEFT JOIN collectibles c ON c.roll_id=r.id
        WHERE r.id=? AND r.user_id=? AND r.saved=1 AND r.sold=0 AND (r.forever=1 OR r.expires>?)
        AND NOT EXISTS(SELECT 1 FROM auctions WHERE roll_id=r.id AND state='open')""",
                     (number(rid), uid, time.time())).fetchone()
    if not row:
        raise Invalid("Номер недоступен или выставлен на торги")
    return row


def spend(db, uid, amount):
    if not db.execute("UPDATE users SET money=money-? WHERE id=? AND money>=?",
                      (amount, uid, amount)).rowcount:
        raise Invalid("Не хватает игровых рублей")


def craft(db, uid, ids):
    if not isinstance(ids, list) or not 1 <= len(ids) <= 4 or len(set(map(number, ids))) != len(ids):
        raise Invalid("Выбери от одного до четырёх разных номеров")
    rows = [own(db, uid, i) for i in ids]
    if any(not r["chance"] for r in rows) or len({r["country"] for r in rows}) != 1:
        raise Invalid("Нужны улучшенные номера одной страны без предыдущего крафта")
    rate = sum(r["chance"] for r in rows)
    now = time.time()
    for rid in ids:
        db.execute("UPDATE rolls SET saved=0,forever=0,sold=1,expires=0 WHERE id=?", (rid,))
        db.execute("UPDATE collectibles SET consumed=1 WHERE roll_id=?", (rid,))
    output = None
    if rng.randrange(1000) < rate:
        country = rows[0]["country"]
        candidates = [generate(country, rng) for _ in range(8)]
        plate, ev = max(((p, evaluate(p)) for p in candidates), key=lambda x: x[1].score)
        output = db.execute("""INSERT INTO rolls(user_id,country,text,plate,eval,score,price_rub,
             source,created,expires,saved,forever) VALUES(?,?,?,?,?,?,?,'craft',?,?,1,1)""",
             (uid, country, plate.text, json.dumps(plate.to_dict()), json.dumps(ev.to_dict()),
              ev.score, ev.price_rub, now, now)).lastrowid
        mint(db, output, rows)
        db.execute("UPDATE users SET best_score=MAX(best_score,?) WHERE id=?", (ev.score, uid))
    db.execute("INSERT INTO crafts(user_id,inputs,chance,output,created) VALUES(?,?,?,?,?)",
               (uid, json.dumps(ids), rate, output, now))
    return output


def settle(db, now):
    for lot in db.execute("SELECT * FROM auctions WHERE state='open' AND ends<=?", (now,)).fetchall():
        if lot["bidder"] is not None:
            moved = db.execute("""UPDATE rolls SET user_id=?,saved=1,forever=1
                 WHERE id=? AND user_id=? AND saved=1 AND sold=0""",
                 (lot["bidder"], lot["roll_id"], lot["seller"])).rowcount
            if moved:
                db.execute("UPDATE users SET money=money+? WHERE id=?", (lot["price"], lot["seller"]))
            else:
                db.execute("UPDATE users SET money=money+? WHERE id=?", (lot["price"], lot["bidder"]))
                db.execute("UPDATE auctions SET state='cancelled' WHERE id=?", (lot["id"],))
                continue
        db.execute("UPDATE auctions SET state='closed' WHERE id=?", (lot["id"],))


def transact(storage, uid, body):
    db = storage.db
    with storage.lock, db:
        # Acquire the SQLite write lock before checking ownership and available funds.
        if not db.in_transaction:
            db.execute("BEGIN IMMEDIATE")
        now = time.time()
        settle(db, now)
        action = body.get("action")
        rid = body.get("id")
        if action == "upgrade":
            if own(db, uid, rid)["serial"]:
                raise Invalid("Этот номер уже улучшен")
            spend(db, uid, COST)
            db.execute("UPDATE rolls SET forever=1 WHERE id=?", (rid,))
            mint(db, rid)
        elif action == "craft":
            rid = craft(db, uid, body.get("ids"))
        elif action == "list":
            if not own(db, uid, rid)["serial"]:
                raise Invalid("Сначала улучши номер")
            price, hours = number(body.get("price")), number(body.get("hours"))
            if not STEP <= price <= MAX_PRICE or hours not in (1, 6, 12, 24):
                raise Invalid("Проверь цену и срок торгов")
            db.execute("INSERT INTO auctions(roll_id,seller,price,ends) VALUES(?,?,?,?)",
                       (rid, uid, price, now + 3600*hours))
        elif action in ("bid", "cancel"):
            lot = db.execute("SELECT * FROM auctions WHERE id=? AND state='open'", (number(rid),)).fetchone()
            if not lot:
                raise Invalid("Торги завершены")
            if action == "cancel":
                if lot["seller"] != uid or lot["bidder"] is not None:
                    raise Invalid("Можно снять только свой лот без ставок")
                db.execute("UPDATE auctions SET state='cancelled' WHERE id=?", (rid,))
            else:
                price = number(body.get("price"))
                if uid in (lot["seller"], lot["bidder"]):
                    raise Invalid("На этот лот нельзя сделать ставку")
                if price != lot["price"] + (STEP if lot["bidder"] is not None else 0):
                    raise Invalid("Ставка изменилась. Обнови аукцион")
                spend(db, uid, price)
                if lot["bidder"] is not None:
                    db.execute("UPDATE users SET money=money+? WHERE id=?", (lot["price"], lot["bidder"]))
                db.execute("UPDATE auctions SET price=?,bidder=? WHERE id=?", (price, uid, rid))
                db.execute("INSERT INTO auction_bids(auction_id,bidder,amount,created) VALUES(?,?,?,?)",
                           (rid, uid, price, now))
        else:
            raise Invalid("Неизвестное действие")
        return rid


def install(routes, storage, user_of, body_of, roll_payload, app):
    db = storage.db

    def finish():
        with storage.lock, db:
            if not db.in_transaction:
                db.execute("BEGIN IMMEDIATE")
            settle(db, time.time())

    async def clock(_):
        async def run():
            while True:
                finish()
                await asyncio.sleep(10)
        task = asyncio.create_task(run())
        try:
            yield
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    app.cleanup_ctx.append(clock)

    @routes.get("/api/collect")
    async def view(request):
        uid = user_of(request)["id"]
        finish()
        lots = [dict(r) for r in db.execute("""SELECT a.id,a.roll_id,a.price,a.ends,
            a.seller=? AS mine,a.bidder=? AS leading,a.bidder IS NOT NULL AS has_bid,
            c.serial,c.model,c.backdrop,c.pattern,c.crafted,r.text,r.country
            FROM auctions a JOIN collectibles c ON c.roll_id=a.roll_id JOIN rolls r ON r.id=a.roll_id
            WHERE a.state='open' ORDER BY mine DESC,leading DESC,a.ends""", (uid, uid))]
        return web.json_response(dict(lots=lots, wallet=storage.wallet(uid), now=time.time(),
             garage=[roll_payload(r) for r in storage.garage(uid)], cost=COST, step=STEP,
             models=MODELS, backs=BACKS, patterns=PATTERNS, inherit=INHERIT,
             issued=db.execute("SELECT COUNT(*) FROM collectibles").fetchone()[0]))

    @routes.post("/api/collect")
    async def change(request):
        uid = user_of(request)["id"]
        body = await body_of(request)
        try:
            rid = transact(storage, uid, body)
        except Invalid as exc:
            return web.json_response({"error": str(exc)}, status=409)
        return web.json_response({"id": rid})
