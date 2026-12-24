const path = require('node:path')
const fs = require('node:fs')
const lab = path.resolve(__dirname, '../../../NomeraLab')
const modules = path.join(lab, 'node_modules')
const out = path.resolve(__dirname, '../../webapp/three')
const esbuild = require(path.join(modules, 'esbuild'))
fs.mkdirSync(out, { recursive: true })
for (const name of ['view', 'engine']) {
  esbuild.buildSync({
    entryPoints: [path.join(__dirname, name + '.js')],
    nodePaths: [modules], bundle: true, minify: true, target: 'es2020',
    format: name === 'view' ? 'iife' : 'esm',
    external: ['./engine.js'],
    outfile: path.join(out, name + '.js'),
    banner: name === 'engine' ? { js: '/*! three.js r171 | MIT | see LICENSE.txt */' } : {},
  })
}
fs.copyFileSync(path.join(lab, 'Case.glb'), path.join(out, 'Case.glb'))
fs.copyFileSync(path.join(modules, 'three/LICENSE'), path.join(out, 'LICENSE.txt'))
