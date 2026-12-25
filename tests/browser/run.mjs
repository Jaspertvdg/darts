// Speelt een hele beurt in een echte browser met een nagemaakte camera. Het camerabeeld is een y4m-bestand van de
// voorbeeldfoto's: leeg bord, drie pijlen, weer leeg. Gebruik: node tests/browser/run.mjs [staand|liggend]
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import sharp from 'sharp'

const root = fileURLToPath(new URL('../..', import.meta.url)), out = `${root}tests/browser/out`
const require = createRequire(import.meta.url)
const playwright = require('playwright') // staat los van dit project: npm install -g playwright
const views = { staand: { width: 390, height: 844, turn: 1 }, liggend: { width: 844, height: 390, turn: 6 } }
const PORT = 4611, url = process.env.APP_URL ?? `http://localhost:${PORT}/darts/` // APP_URL: test een al gepubliceerde versie
const [, , name, child] = process.argv
if (!child) {
  // Eén testserver; de standen draaien tegelijk, elk in een eigen proces.
  assert(existsSync(`${root}dist/index.html`), 'Draai eerst npm run build')
  const server = process.env.APP_URL ? null : spawn(process.execPath, [`${root}node_modules/vite/bin/vite.js`, 'preview', '--base', '/darts/', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
  let codes = [1]
  try {
    for (let i = 0; server; i++) { try { if ((await fetch(url)).ok) break } catch { assert(i < 150 && server.exitCode === null, 'testserver start niet') } await new Promise((r) => setTimeout(r, 100)) }
    codes = await Promise.all((name ? [name] : Object.keys(views)).map((v) => new Promise((ok) => spawn(process.execPath, [fileURLToPath(import.meta.url), v, 'kind'], { stdio: 'inherit' }).on('exit', ok))))
  } finally { server?.kill() }
  process.exit(codes.some((c) => c !== 0) ? 1 : 0)
}
const view = views[name], EMPTY = 14, HOLD = 5, AFTER = 60 // seconden
mkdirSync(out, { recursive: true })

const dir = `${root}tests/fixtures/kast/`
const ids = [...new Set(readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)))].sort().slice(view.turn * 3, view.turn * 3 + 3)
const metas = ids.map((id) => JSON.parse(readFileSync(`${dir}${id}.json`, 'utf8'))), [w, h] = metas[0].size

async function yuv(id, kind, meta) {
  const [left, top] = meta.box
  const full = await sharp({ create: { width: w, height: h, channels: 3, background: '#555' } }).composite([{ input: `${dir}${id}-${kind}.jpg`, left, top }]).removeAlpha().raw().toBuffer()
  const buf = Buffer.alloc((w * h * 3) / 2), n = w * h
  for (let i = 0; i < n; i++) buf[i] = 16 + 0.257 * full[i * 3] + 0.504 * full[i * 3 + 1] + 0.098 * full[i * 3 + 2]
  for (let y = 0, k = n; y < h; y += 2) for (let x = 0; x < w; x += 2, k++) {
    let r = 0, g = 0, b = 0
    for (const j of [y * w + x, y * w + x + 1, (y + 1) * w + x, (y + 1) * w + x + 1]) { r += full[j * 3]; g += full[j * 3 + 1]; b += full[j * 3 + 2] }
    buf[k] = 128 + (-0.148 * r - 0.291 * g + 0.439 * b) / 4
    buf[k + n / 4] = 128 + (0.439 * r - 0.368 * g - 0.071 * b) / 4
  }
  return buf
}
const film = `${out}/camera-${name}.y4m`, empty = await yuv(ids[0], 'before', metas[0]), fd = openSync(film, 'w')
writeSync(fd, `YUV4MPEG2 W${w} H${h} F1:1 Ip A1:1 C420mpeg2\n`)
const put = (img, seconds) => { for (let i = 0; i < seconds; i++) { writeSync(fd, 'FRAME\n'); writeSync(fd, img) } }
put(empty, EMPTY)
for (let i = 0; i < 3; i++) put(await yuv(ids[i], 'after', metas[i]), HOLD)
put(empty, AFTER)
closeSync(fd)

let browser, last
try {
  browser = await playwright.chromium.launch({ ...(process.env.APP_URL && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {}), args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`] })
  const page = await (await browser.newContext({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'nl-NL', permissions: ['camera'] })).newPage()
  last = page
  const problems = [], outside = []
  page.on('pageerror', (e) => problems.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  page.on('request', (r) => !/^(blob:|data:)/.test(r.url()) && !r.url().startsWith(new URL('/', url).href) && outside.push(r.url()))
  const shot = (n) => page.screenshot({ path: `${out}/${name}-${n}.png` })

  await page.goto(url)
  await shot('1-begin')
  await page.click('#open')
  await page.waitForSelector('#start:not([disabled])', { timeout: 11000 })
  await page.waitForTimeout(300)
  await shot('2-kalibratie')
  await page.click('#start')
  await page.waitForFunction(() => document.querySelector('#state').textContent === 'Gooi maar', null, { timeout: 9000 })
  await page.waitForFunction(() => document.querySelectorAll('#throws li').length === 3, null, { timeout: 35000 })
  await page.waitForFunction(() => document.querySelector('#state').textContent.startsWith('Drie pijlen'), null, { timeout: 4000 })
  await shot('3-worpen')
  const seen = await page.$$eval('#throws li b', (all) => all.map((b) => b.textContent))
  const want = metas.map(({ guess }) => ({ MISS: '0', 25: '25', BULL: 'BULL' })[guess] ?? (guess[0] === 'S' ? guess.slice(1) : guess))
  assert.deepEqual(seen, want)
  await page.waitForFunction(() => document.querySelectorAll('#throws li').length === 0, null, { timeout: 15000 })

  // Valt de camera weg, zoals na vergrendelen, dan start de app hem zelf weer en telt door zonder nieuwe kalibratie.
  await page.evaluate(() => { const v = document.querySelector('video'); window.oud = v.srcObject; v.srcObject.getTracks().forEach((t) => t.stop()) })
  await page.waitForFunction(() => { const v = document.querySelector('video'); return v.srcObject && v.srcObject !== window.oud && v.srcObject.active }, null, { timeout: 15000 })
  await page.waitForFunction(() => document.querySelectorAll('#throws li').length === 3, null, { timeout: 35000 })
  assert.deepEqual(await page.$$eval('#throws li b', (all) => all.map((b) => b.textContent)), want, 'na herstel van de camera')

  // Een gemiste pijl melden bewaart de beelden.
  await page.click('#missed')
  await page.waitForFunction(() => document.querySelectorAll('#throws li').length === 4, null, { timeout: 5000 })

  // Diagnosebestand: eerste tik maakt het, tweede tik geeft het door.
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), (async () => {
    await page.click('#share')
    await page.waitForFunction(() => /^(Delen|Diagnosebestand)/.test(document.querySelector('#share').textContent))
    if ((await page.textContent('#share')).startsWith('Delen')) await page.click('#share')
  })()])
  const data = JSON.parse(readFileSync(await file.path(), 'utf8'))
  assert.equal(data.throws.length, 7)
  assert(data.log.some((l) => l.includes('camera herstellen')))
  assert(data.throws.every((t) => t.before.startsWith('data:image/jpeg') && t.after.startsWith('data:image/jpeg')))
  assert(data.view.startsWith('data:image/jpeg'))
  const small = await page.$$eval('button, select', (all) => all.filter((b) => b.offsetParent && (b.offsetHeight < 48 || b.offsetWidth < 48)).map((b) => b.id || b.textContent))
  assert.deepEqual(small, [], 'knoppen kleiner dan 48 px')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'pagina is breder dan het scherm')
  assert.deepEqual(problems, [])
  assert.deepEqual(outside, [], 'verkeer naar buiten')
  console.log(`${name}: goed. ${seen.join(', ')}; ${data.fps.toFixed(1)} beelden/s, traagste worp ${(data.slowest / 1000).toFixed(2)} s, geheugen ${(data.frame.heap / 1e6).toFixed(0)} MB, laden ${(data.loadMs / 1000).toFixed(2)} s`)
} catch (e) {
  console.error(`${name}: FOUT`, e)
  process.exitCode = 1
  await last?.screenshot({ path: `${out}/${name}-fout.png` }).catch(() => {})
  // Ook het kale camerabeeld, om de fout na te kunnen rekenen.
  const raw = await last?.evaluate(() => { const v = document.querySelector('video'), c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); return c.toDataURL('image/png') }).catch(() => null)
  console.error(await last?.evaluate(() => { const v = document.querySelector('video'); return { staat: document.querySelector('#state').textContent, tijd: v.currentTime, stil: v.paused, einde: v.ended, bron: !!v.srcObject, actief: v.srcObject?.active, verborgen: document.hidden } }).catch(String))
  if (raw) writeFileSync(`${out}/${name}-camera.png`, Buffer.from(raw.split(',')[1], 'base64'))
} finally {
  await browser?.close()
  rmSync(film, { force: true })
}
