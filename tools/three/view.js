// Classic script. Each mount owns the canvas until disposed or replaced.
const base = new URL('.', document.currentScript.src)
const owners = new WeakMap()
const colors = [
  ['#111216', '#fff'], ['#e1e4ed', '#14191d'],
  ['#e9bf80', '#251c16'], ['#fff', '#101114']
]
let font
function loadFont() {
  if (!window.FontFace) return Promise.resolve()
  return font ??= new FontFace('NomeraBarlow', 'url("' + new URL('../fonts/Barlow-Bold.ttf', base) + '")')
    .load().then(face => document.fonts.add(face)).catch(() => {})
}

function plateFace(text, model) {
  const face = document.createElement('canvas')
  face.width = 1536
  face.height = 365
  const g = face.getContext('2d')
  g.scale(face.width / 2048, face.height / 486)
  const [baseColor, ink] = colors[model] || colors[3]
  g.fillStyle = baseColor
  g.fillRect(0, 0, 2048, 486)
  const shine = g.createLinearGradient(0, 0, 1450, 730)
  for (const [pos, color] of [[0,'#ffffff40'], [.4,'#ffffff05'], [.8,'#0002'], [1,'#ffffff18']])
    shine.addColorStop(pos, color)
  g.fillStyle = shine
  g.fillRect(0, 0, 2048, 486)
  g.strokeStyle = ink
  g.lineWidth = 8
  g.beginPath()
  if (g.roundRect) g.roundRect(19, 19, 2010, 448, 32)
  else g.rect(19, 19, 2010, 448)
  g.stroke()

  function label(value, x, y, width, height) {
    g.font = '500px NomeraBarlow, Arial, sans-serif'
    const m = g.measureText(value)
    g.save()
    g.translate(x, y)
    g.scale(width / (m.width || 1), height / (m.actualBoundingBoxAscent || 360))
    g.fillStyle = '#66676e'
    g.fillText(value, 0, 9)
    g.fillStyle = ink
    g.fillText(value, 0, 0)
    g.restore()
  }
  const letters = 'АВЕКМНОРСТУХ'
  const normalized = Array.from(text, c => 'ABEKMHOPCTYX'[letters.indexOf(c)] || c).join('')
  const ru = /^([ABEKMHOPCTYX])(\d{3})([ABEKMHOPCTYX]{2})\s*(\d{2,3})$/.exec(normalized)
  if (ru) {
    g.fillStyle = ink
    g.fillRect(1482, 20, 8, 446)
    label(ru[1], 132, 405, 185, 247)
    label(ru[2], 330, 405, 640, 330)
    label(ru[3], 994, 405, 403, 247)
    label(ru[4], 1542, 294, 378, 221)
    label('RUS', 1543, 403, 195, 76)
    ;['#fff', '#2962af', '#da373d'].forEach((color, i) => {
      g.fillStyle = color
      g.fillRect(1770, 330 + i * 25, 140, 25)
    })
  } else {
    const width = Math.min(1750, Array.from(text).length * 240)
    label(text, 1024 - width / 2, 375, width, 285)
  }
  return face
}

function fallback(ctx, face, opened) {
  const {width, height} = ctx.canvas
  ctx.clearRect(0, 0, width, height)
  ctx.save()
  ctx.translate(width / 2, height / 2)
  if (face) {
    const w = Math.min(width * .9, height * 3.6)
    ctx.drawImage(face, -w / 2, -w * .12, w, w * .24)
  } else {
    const scale = Math.min(width / 300, height / 205)
    ctx.scale(scale, scale)
    ctx.fillStyle = '#252933'
    ctx.strokeStyle = '#969fb0'
    ctx.lineWidth = 3
    ctx.lineJoin = 'round'
    for (const [y, h] of [[0, 68], opened ? [-91, 62] : [-45, 44]]) {
      ctx.fillRect(-110, y, 220, h)
      ctx.strokeRect(-110, y, 220, h)
    }
    ctx.fillStyle = '#afb8c6'
    for (const x of [-66, 50]) ctx.fillRect(x, -6, 16, 29)
    if (opened) {
      ctx.fillStyle = '#e2f2ff'
      ctx.shadowColor = '#78bcff'
      ctx.shadowBlur = 22
      ctx.fillRect(-106, -10, 212, 10)
    }
  }
  ctx.restore()
}

function mount(canvas, text, model) {
  owners.get(canvas)?.()
  const ctx = canvas.getContext('2d')
  const isPlate = text !== undefined
  let face = isPlate && plateFace(text, model)
  let active = true, visible = !window.IntersectionObserver, started = false
  let view, opened = false, resize, observer
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  function update() {
    if (!active) return
    const w = canvas.clientWidth, h = canvas.clientHeight
    const show = !!(visible && w && h && !document.hidden)
    if (show) {
      const ratio = Math.min(devicePixelRatio || 1, 2, 1280 / w, 960 / h)
      const width = Math.max(1, Math.round(w * ratio)), height = Math.max(1, Math.round(h * ratio))
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }
      if (!view) fallback(ctx, face, opened)
      if (!started) {
        started = true
        start().catch(fail)
      }
    }
    view?.update(show, opened, reduced.matches)
  }
  function fail(error) {
    if (!active) return
    view?.dispose()
    view = null
    console.warn('Nomera3D fallback', error)
    fallback(ctx, face, opened)
  }
  async function start() {
    const engine = import(new URL('engine.js', base).href)
    if (isPlate) loadFont().then(() => {
      if (!active) return
      face = plateFace(text, model)
      if (view) view.replace(face)
      else update()
    })
    const lib = await engine
    if (!active) return
    const object = face ? lib.plate(face, model) : await lib.chest()
    if (!active) return object.dispose()
    view = lib.attach(ctx, object, fail)
    update()
  }
  function dispose() {
    if (!active) return
    active = false
    owners.delete(canvas)
    observer?.disconnect()
    resize?.disconnect()
    window.removeEventListener('resize', update)
    document.removeEventListener('visibilitychange', update)
    reduced.removeListener(update)
    view?.dispose()
    view = face = null
    ctx.clearRect(0, 0, canvas.width, canvas.height)
  }
  owners.set(canvas, dispose)
  if (window.IntersectionObserver) {
    observer = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].isIntersecting
      update()
    })
    observer.observe(canvas)
  }
  if (window.ResizeObserver) {
    resize = new ResizeObserver(update)
    resize.observe(canvas)
  }
  window.addEventListener('resize', update)
  document.addEventListener('visibilitychange', update)
  reduced.addListener(update)
  update()
  return {dispose, open() { if (active && !opened) { opened = true; update() } }}
}

window.Nomera3D = {
  plate: (canvas, text, model) => mount(canvas, String(text).trim().toUpperCase(), model).dispose,
  case: canvas => mount(canvas)
}
