"""Private owner-only gift orders. Drafts are single-use and expire on restart."""
import asyncio
import secrets
import time

from aiohttp import ClientError
from .tg import TelegramError, btn, esc, kb

ERRORS = (TelegramError, ClientError, asyncio.TimeoutError, ValueError, KeyError, TypeError)
BACK = [btn("В админку", "a:main")]
BEAR = "5170233102089322756"


def label(gift):
    icon = gift.get("sticker", {}).get("emoji", "")
    if icon == "🧸" or gift["id"] == BEAR:
        return "🧸 Мишка"
    return icon or "Подарок " + gift["id"][-5:]


def available(gift, count):
    return all(gift.get(key, count) >= count for key in ("remaining_count", "personal_remaining_count"))


class Gifts:
    def __init__(self, admin):
        self.admin = admin
        self.tg = admin.tg
        self.lock = asyncio.Lock()

    def owner(self, uid):
        return next(iter(self.admin.config.admin_ids), None) == uid

    async def catalog(self):
        data = await self.tg.raw("getAvailableGifts")
        return sorted([g for g in data["gifts"] if available(g, 1)],
                      key=lambda g: (label(g) != "🧸 Мишка", g["star_count"]))

    async def balance(self):
        return (await self.tg.raw("getMyStarBalance"))["amount"]

    async def run(self, uid, msg, action=None):
        if not self.owner(uid) or msg.get("chat", {}).get("id") != uid:
            return
        if self.lock.locked():
            return
        async with self.lock:
            try:
                await self.step(uid, msg, action)
            except ERRORS:
                self.admin.state.pop(uid, None)
                await self.admin.send(uid, "Не удалось получить данные Telegram. Проверь ID и баланс. "
                                      "Если отправка уже началась, проверь операции Stars перед повтором.", kb([BACK]))

    async def step(self, uid, msg, action):
        state = self.admin.state
        if action == "new":
            state[uid] = ("gift", {"stage": "recipient"})
            await self.admin.edit(msg, "<b>Подарок от имени бота</b>\n\nПришли числовой Telegram ID "
                                  "получателя или перешли его сообщение с открытым автором.", kb([BACK]))
            return
        name, order = state.get(uid, ("", {}))
        if name != "gift":
            return
        stage = order["stage"]
        text = (msg.get("text") or "").strip()
        if action is None and stage == "recipient":
            origin = msg.get("forward_origin")
            rid = ((origin.get("sender_user") or {}).get("id") if origin else
                   int(text) if text.isascii() and text.isdigit() and len(text) <= 16 else None)
            if not rid or not 0 < rid < 2**52:
                await self.admin.send(uid, "Нужен числовой ID пользователя или пересылка с видимым автором.", kb([BACK]))
                return
            chat = await self.tg.raw("getChat", chat_id=rid)
            if chat["id"] != rid or chat["type"] != "private":
                await self.admin.send(uid, "Нужен личный аккаунт получателя.", kb([BACK]))
                return
            title = " ".join(chat.get(k, "") for k in ("first_name", "last_name")).strip()
            if chat.get("username"):
                title += " @" + chat["username"]
            order.update(recipient=rid, title=f"{esc(title)} · <code>{rid}</code>",
                         gifts=await self.catalog(), stage="pick", token=secrets.token_hex(7))
            action = "page:0"
        elif action is not None:
            token, _, action = action.partition(":")
            if token != order.get("token"):
                return

        def key(title, value, **kw):
            return btn(title, "a:gift:" + order["token"] + ":" + value, **kw)

        cancel = [key("Отмена", "cancel")]
        if action == "cancel":
            state.pop(uid, None)
            await self.admin.edit(msg, "Заказ отменён. Подарки не отправлены.", kb([BACK]))
            return
        if stage in ("recipient", "pick") and action and action.startswith("page:"):
            start = int(action[5:])
            items = order["gifts"]
            if start < 0 or start >= len(items):
                await self.admin.send(uid, "Доступных подарков нет.", kb([BACK]))
                return
            rows = [[key(f'{label(g)} · {g["star_count"]} Stars', f"pick:{i}")
                     for i, g in enumerate(items[j:j+2], j)] for j in range(start, min(start+8,len(items)),2)]
            nav = [key(t, f"page:{n}") for t,n in (("Назад",start-8),("Далее",start+8)) if 0 <= n < len(items)]
            prompt = f'<b>Выбери подарок</b>\n{order["title"]}\nБаланс бота · {await self.balance()} Stars'
            markup = kb(rows + ([nav] if nav else []) + [cancel])
            if stage == "recipient":
                await self.admin.send(uid, prompt, markup)
            else:
                await self.admin.edit(msg, prompt, markup)
            return
        if stage == "pick" and action and action.startswith("pick:"):
            index = int(action[5:])
            if not 0 <= index < len(order["gifts"]):
                return
            gift = order["gifts"][index]
            order.update(gift=gift, stage="count")
            await self.admin.edit(msg, f'<b>{esc(label(gift))}</b> · {gift["star_count"]} Stars за штуку\n'
                                  'Выбери количество или введи число от 1 до 20.',
                                  kb([[key(f"{n}×", f"count:{n}") for n in (1,3,6,10)],cancel]))
            return
        if stage == "count":
            if action is not None and not action.startswith("count:"):
                return
            raw = action[6:] if action else text.lower().rstrip("xх×").strip()
            if not raw.isdigit() or len(raw)>2 or not 1 <= int(raw) <= 20 or not available(order["gift"], int(raw)):
                await self.admin.send(uid,"Выбери доступное количество от 1 до 20.",kb([cancel]))
                return
            order.update(count=int(raw),stage="caption")
            await self.admin.send(uid, "Напиши подпись до 128 символов. Она будет у каждого подарка.",
                                  kb([[key("Без подписи","skip")],cancel]))
            return
        if stage == "caption" and action in (None,"skip"):
            caption = "" if action else text
            if (not action and not caption) or len(caption)>128:
                await self.admin.send(uid,"Пришли текст до 128 символов.",kb([cancel]))
                return
            gift, count = order["gift"], order["count"]
            total = gift["star_count"] * count
            balance = await self.balance()
            if balance < total:
                state.pop(uid,None)
                await self.admin.send(uid,f"Нужно {total} Stars. На балансе бота {balance} Stars.",kb([BACK]))
                return
            order.update(stage="confirm",caption=caption,total=total,expires=time.monotonic()+300,
                         token=secrets.token_hex(10))
            await self.admin.send(uid, f'<b>Проверь отправку</b>\n\nКому · {order["title"]}\n'
                                  f'{esc(label(gift))} · {count} × {gift["star_count"]} Stars\n'
                                  f'Подпись · {esc(caption) or "без подписи"}\n\n'
                                  f'Баланс бота · {balance} Stars\n<b>К списанию · {total} Stars</b>\n'
                                  'Отменить отправленные подарки нельзя.',
                                  kb([[key(f"Отправить {count}× за {total} Stars","pay",style="primary")], [key("Отмена", "cancel")]]))
            return
        if stage != "confirm" or action != "pay":
            return
        state.pop(uid,None)
        gift, count = order["gift"], order["count"]
        if time.monotonic() > order["expires"]:
            await self.admin.edit(msg,"Подтверждение устарело. Создай новый заказ.",kb([BACK]))
            return
        current = next((g for g in await self.catalog() if g["id"] == gift["id"]),None)
        if (not current or not available(current,count) or current["star_count"] != gift["star_count"]
                or await self.balance() < order["total"]):
            await self.admin.edit(msg,"Изменились цена, остаток или баланс. Ничего не отправлено.",kb([BACK]))
            return
        await self.admin.edit(msg,f"Отправляю {count} подарков…")
        sent = 0
        note = ""
        for i in range(count):
            if i:
                await asyncio.sleep(0.35)
            try:
                ok = await self.tg.raw("sendGift", user_id=order["recipient"], gift_id=gift["id"],
                                       text=order["caption"] or None)
                if ok is not True:
                    raise ValueError()
                sent += 1
            except TelegramError as exc:
                note = f"\nTelegram остановил отправку · {esc(exc.description)}"
                break
            except ERRORS:
                note = f"\nСтатус подарка №{i+1} неизвестен. Проверь операции Stars. Автоповтора нет."
                break
        await self.admin.edit(msg, f'{order["title"]}\n{esc(label(gift))} · подтверждено {sent} из {count}\n'
                              f'За подтверждённые подарки · {sent * gift["star_count"]} Stars{note}',kb([BACK]))
