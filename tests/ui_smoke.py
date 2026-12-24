"""Optional local smoke test. No real config, database or Telegram calls."""
import asyncio
import tempfile
from pathlib import Path
from aiohttp.test_utils import TestServer
from playwright.async_api import async_playwright
from platesbot.game import Game
from platesbot.api import create_app, Feed
from platesbot.config import Config
from platesbot.storage import Storage
from platesbot.collectibles import transact
from core.plates import parse_ru
from core.rarity import evaluate

async def main():
    with tempfile.TemporaryDirectory() as folder:
        cfg = Config(dev_mode=True, db_path=Path(folder)/"fake.db",bot_token="")
        store = Storage(cfg.db_path,30,90,5,86400)
        game = Game(store,cfg)
        store.touch_user({"id":1})
        store.db.execute("UPDATE users SET money=10000000")
        store.db.commit()
        for text in ["А777АА 777","М555ММ 77","А123АА 77","А007АА 77"]:
            p=parse_ru(text)
            rid=store.add_roll(1,p,evaluate(p),"app")["id"]
            store.save_roll(rid,1)
            if rid!=1:
                transact(store,1,dict(action="upgrade",id=rid))
        async with TestServer(create_app(cfg,game,Feed(game,2))) as server, async_playwright() as pw:
            browser=await pw.chromium.launch(channel="msedge",args=["--enable-unsafe-swiftshader"])
            page=await browser.new_page(viewport={"width":390,"height":844})
            errors=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            page.on("console",lambda msg:print(msg.text[:130]) if "fallback" in msg.text else None)
            await page.route("https://**",lambda route:route.abort())
            await page.add_init_script("localStorage.setItem('plates_tour','1')")
            page.set_default_timeout(4000)
            await page.goto(str(server.make_url("/")))
            async def click(s):
                await page.locator(s).first.click()
            async def snap(name):
                await page.wait_for_timeout(600)
                if Path("../NomeraLab").exists():
                    await page.screenshot(path="../NomeraLab/live-"+name+".png")
            try:
                await click('[data-tab=garage]')
                await click('[data-open="1"]')
                await click('[data-upplate]')
                await click('#pay')
                await page.wait_for_selector('#cnMore')
                await snap("card")
                await click('#cnMore')
                await click('#cnForge')
                for i in range(3):
                    await click('.cell:has(strong)')
                    await click('[data-choice]')
                await snap("forge")
                await click('#cnClose')
                await click('[data-open="1"]')
                await click('#cnMore')
                await click('#cnSell')
                await click('#cnList')
                await page.wait_for_selector('[data-lot]')
                await snap("market")
                await click('[data-lot]')
                await click('#cnBid')
                await click('#cnClose')
                await click('#bonus-open')
                await page.wait_for_selector('.rw-panel')
                assert not errors,errors
            finally:
                print("Browser errors",errors)
                await browser.close()
                store.db.close()

if __name__=="__main__":
    asyncio.run(main())
