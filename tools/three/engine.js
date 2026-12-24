import * as T from 'three'
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js'
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js'
import {RoundedBoxGeometry} from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'

function disposeTree(root) {
  const assets = new Set()
  root.traverse(o => {
    if (!o.isMesh) return
    assets.add(o.geometry)
    assets.add(o.material)
    if (o.material.map) assets.add(o.material.map)
  })
  assets.forEach(a => a.dispose())
}

export function plate(face, model) {
  const root = new T.Group()
  function slab(w, h, d, z, color, metalness, radius) {
    const mesh = new T.Mesh(new RoundedBoxGeometry(w,h,d,3,radius),
      new T.MeshStandardMaterial({color, metalness, roughness:.25}))
    mesh.position.z = z
    root.add(mesh)
    return mesh
  }
  slab(4.92,1.22,.145,-.06,0x131417,.52,.07)
  slab(4.9,1.2,.095,.016,model === 2 ? 0xeac58c : 0xbfc3cc,.91,.045)
  const front = slab(4.83,1.135,.055,.065,0xffffff,.05,.027)
  const map = new T.CanvasTexture(face)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 4
  Object.assign(front.material, {map, roughness:.88, envMapIntensity:.09})
  for (const x of [-2.28, 2.28])
    slab(.074,.074,.06,.096,0x9c9ca1,.95,.03).position.x = x
  return {
    root, isPlate:true,
    replace(image) { map.image = image; map.needsUpdate = true },
    frame(t, f, x, y) {
      root.rotation.set(-.16+y*.42, -.25+Math.sin(t/1450)*.1+x*.6, .147+Math.sin(t/1700)*.023)
    },
    dispose() { disposeTree(root) }
  }
}

let bytes
export async function chest() {
  bytes ??= fetch(new URL('Case.glb', import.meta.url)).then(r => {
    if (!r.ok) throw Error('Case.glb HTTP ' + r.status)
    return r.arrayBuffer()
  }).catch(e => { bytes = null; throw e })
  const {scene} = await new GLTFLoader().parseAsync(await bytes, '')
  const lid = scene.getObjectByName('Lid')
  if (!lid) { disposeTree(scene); throw Error('Missing Lid') }
  const root = new T.Group()
  const light = new T.PointLight(0xc6e4ff, 0, 5)
  light.position.set(0,.52,.1)
  // A soft halo over the recess keeps the light visible on metallic surfaces.
  const glow = document.createElement('canvas')
  glow.width = glow.height = 128
  const g = glow.getContext('2d')
  const gradient = g.createRadialGradient(64,64,0,64,64,64)
  gradient.addColorStop(0, '#e5f6ff')
  gradient.addColorStop(.42, '#83caff77')
  gradient.addColorStop(1, '#438fff00')
  g.fillStyle = gradient
  g.fillRect(0,0,128,128)
  const halo = new T.Sprite(new T.SpriteMaterial({
    map: new T.CanvasTexture(glow), blending:T.AdditiveBlending, depthWrite:false
  }))
  halo.scale.set(3.5,1.5,1)
  halo.position.set(0,.32,.1)
  root.add(scene, light, halo)
  return {
    root,
    frame(t, f) {
      root.rotation.set(.42, -.44+.09*Math.sin(t/1400), -.05)
      root.position.y = .19+.045*Math.sin(t/620)-f*.37
      root.scale.setScalar(1-f*.21)
      lid.rotation.x = -1.87*(1-(1-f)**3)
      halo.material.opacity = f*.78
      light.intensity = f*1.15
    },
    dispose() {
      halo.material.map.dispose()
      halo.material.dispose()
      disposeTree(root)
    }
  }
}

// Share one drawing buffer and one studio environment across all visible views.
let renderer, environment, idle
const clients = new Set()
function release() {
  if (!renderer) return
  renderer.domElement.removeEventListener('webglcontextlost', lost)
  environment?.dispose()
  renderer.dispose()
  renderer.forceContextLoss()
  renderer = environment = null
}
function lost() {
  for (const fail of [...clients]) fail(Error('WebGL context lost'))
  release()
}
function init() {
  clearTimeout(idle)
  if (renderer) return
  renderer = new T.WebGLRenderer({alpha:true, antialias:true, powerPreference:'low-power'})
  renderer.domElement.addEventListener('webglcontextlost', lost)
  const room = new RoomEnvironment()
  const generator = new T.PMREMGenerator(renderer)
  try { environment = generator.fromScene(room, .04) }
  finally { room.dispose(); generator.dispose() }
}

export function attach(ctx, object, fail) {
  try { init() }
  catch (e) { object.dispose(); release(); throw e }
  clients.add(fail)
  const canvas = ctx.canvas
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(32, 2, .05, 50)
  scene.environment = environment.texture
  scene.environmentIntensity = object.isPlate ? .5 : .88
  const key = new T.DirectionalLight(0xffffff, 1.25)
  key.position.set(-3,5,4)
  scene.add(key, object.root)
  let visible, reduced, start, raf, last = -Infinity, x = 0, y = 0
  function request() {
    if (visible && !raf) raf = requestAnimationFrame(draw)
  }
  function draw(now) {
    raf = 0
    if (!reduced && now - last < 32) return request()
    last = now
    try {
      const w = canvas.width, h = canvas.height
      // Grow only, avoiding GPU buffer reallocation between differently sized views.
      const buffer = renderer.domElement
      if (buffer.width < w || buffer.height < h)
        renderer.setSize(Math.max(buffer.width,w), Math.max(buffer.height,h), false)
      renderer.setViewport(0,0,w,h)
      camera.aspect = w/h
      camera.position.z = object.isPlate ? Math.max(4.9,10.4*h/w) : Math.max(6.3,12.3*h/w)
      camera.updateProjectionMatrix()
      const f = start == null ? 0 : reduced ? 1 : T.MathUtils.clamp((now-start)/730,0,1)
      object.frame(reduced ? 0 : now, f, reduced ? 0 : x, reduced ? 0 : y)
      renderer.render(scene,camera)
      ctx.clearRect(0,0,w,h)
      ctx.drawImage(buffer,0,buffer.height-h,w,h,0,0,w,h)
    } catch (e) { fail(e); return }
    if (!reduced) request()
  }
  function move(e) {
    x = e.offsetX/canvas.clientWidth-.5
    y = e.offsetY/canvas.clientHeight-.5
  }
  function leave() { x = y = 0 }
  if (object.isPlate) {
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerleave', leave)
  }
  return {
    replace(image) { object.replace(image); request() },
    update(show, opened, still) {
      visible = show
      reduced = still
      if (opened && start == null) start = performance.now()
      if (!visible) { cancelAnimationFrame(raf); raf = 0 }
      else request()
    },
    dispose() {
      visible = false
      cancelAnimationFrame(raf)
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerleave', leave)
      object.dispose()
      clients.delete(fail)
      if (!clients.size) idle = setTimeout(release, 2500)
    }
  }
}
