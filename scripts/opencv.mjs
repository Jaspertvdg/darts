// Splitst OpenCV.js in een klein script en een los .wasm-bestand. Dat scheelt geheugen en
// laadtijd: het origineel bevat de wasm als een tekst van 10 MB.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const file = createRequire(import.meta.url).resolve('@techstark/opencv-js')
let js = readFileSync(file, 'utf8')
const prefix = 'wasmBinaryFile="data:application/octet-stream;base64,'
const from = js.indexOf(prefix)
const to = js.indexOf('"', from + prefix.length)
if (from < 0 || js.indexOf(prefix, to) >= 0) throw new Error('OpenCV.js ziet er anders uit dan verwacht')
const wasm = Buffer.from(js.slice(from + prefix.length, to), 'base64')
js = js.slice(0, from) + 'wasmBinaryFile="opencv.wasm' + js.slice(to)
const option = 'var Module = {};'
if (js.split(option).length !== 2) throw new Error('Module-regel niet gevonden')
js = js.replace(option, 'var Module = cvOptions;')
const out = new URL('../public/opencv/', import.meta.url)
mkdirSync(out, { recursive: true })
writeFileSync(new URL('opencv.wasm', out), wasm)
writeFileSync(new URL('opencv.js', out), js)
console.log(`opencv.js ${(js.length / 1e3).toFixed(0)} kB, opencv.wasm ${(wasm.length / 1e6).toFixed(1)} MB`)
