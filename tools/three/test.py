"""Offline browser test. Only explicitly listed static assets can be served."""
from pathlib import Path
from io import BytesIO
from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2] / 'webapp'
files = {'three/view.js':'text/javascript', 'three/engine.js':'text/javascript',
         'three/Case.glb':'model/gltf-binary', 'fonts/Barlow-Bold.ttf':'font/ttf'}
html = """<!doctype html><style>body{margin:0;background:#434854;display:grid;grid-template-columns:400px 400px}
canvas{width:400px;height:160px}#box{height:300px}</style>
<script src="/three/view.js"></script>
<canvas></canvas><canvas></canvas><canvas></canvas><canvas></canvas><canvas id="box"></canvas>"""
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='msedge', args=['--enable-unsafe-swiftshader','--use-angle=swiftshader'])
    page = browser.new_page(viewport={'width':800,'height':620}, reduced_motion='reduce')
    errors, requests = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    def log(m):
        if 'Nomera3D fallback' in m.text or m.type == 'error':
            errors.append(m.text)
    page.on('console', log)
    def serve(route):
        name = route.request.url.removeprefix('https://test.invalid/')
        requests.append(name)
        if not name:
            return route.fulfill(body=html, content_type='text/html')
        if name in files:
            return route.fulfill(path=root/name, content_type=files[name])
        route.abort()
    page.route('**/*', serve)
    page.goto('https://test.invalid/')
    assert 'three/engine.js' not in requests
    page.evaluate("""() => {
      window.nodes = Array.from(document.querySelectorAll('canvas'))
      window.stopAll = ['А777АА 777','В009ТХ 77','B-AB 1234','К001КК 99']
        .map((v,i)=>Nomera3D.plate(nodes[i],v,i))
    }""")
    page.wait_for_function("nodes[0].getContext('2d').getImageData(200,80,1,1).data[3] > 0")
    page.wait_for_timeout(1000)
    assert 'three/Case.glb' not in requests
    page.evaluate('window.chest=Nomera3D.case(box); void 0')
    page.wait_for_timeout(1250)
    def snap():
        return Image.open(BytesIO(page.screenshot())).convert('RGB')
    before = snap()
    # Only Russian plates have a red flag stripe.
    for i in range(4):
        x, y = i % 2 * 400, i // 2 * 160
        pixels = before.crop((x,y,x+400,y+160)).get_flattened_data()
        assert any(r > 125 and r > 2*g and r > 2*b for r,g,b in pixels) == (i != 2), i
    page.emulate_media(reduced_motion='no-preference')
    page.evaluate('chest.open()')
    page.wait_for_timeout(1000)
    after = snap()
    before.paste(after.crop((0,320,400,620)),(400,320))
    if __name__ == '__main__':
        import sys
        if '--preview' in sys.argv:
            before.save(Path(__file__).with_name('preview.png'))
    print(requests, errors)
    assert not errors and requests.count('three/Case.glb') == 1
    assert ImageChops.difference(before,after).crop((0,320,400,620)).getbbox()
    page.evaluate("stopAll.forEach(fn=>fn()); chest.dispose(); chest.dispose(); chest.open()")
    page.wait_for_timeout(150)
    assert page.evaluate("nodes.every(c=>!c.getContext('2d').getImageData(0,0,c.width,c.height).data.some(Boolean))")
    page.evaluate("""() => {
        const old = Nomera3D.plate(box, 'AB-123', 2)
        window.again = Nomera3D.case(box)
        old()
        again.open()
        box.style.width = '280px'
    }""")
    page.wait_for_function("box.width === 280 && box.getContext('2d').getImageData(140,150,1,1).data[3] > 0")
    page.wait_for_timeout(450)
    page.evaluate('again.dispose()')
    assert not errors, errors
    page.reload()
    page.route('**/engine.js', lambda r:r.abort())
    page.evaluate("window.closePlate=Nomera3D.plate(box,'TEST 123',3); void 0")
    page.wait_for_timeout(500)
    assert any('Nomera3D fallback' in m for m in errors)
    assert page.evaluate("box.getContext('2d').getImageData(200,150,1,1).data[3] > 0")
    browser.close()
    print('OK')
