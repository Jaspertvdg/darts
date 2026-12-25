// Videobeeld bewaart kleur op een kwart van de pixels. Vindt de app het bord dan nog, op elke maat?
import { beforeAll, expect, test } from 'vitest'
import { findBoard } from '../../src/vision/board.ts'
import { shrink, type Img } from '../../src/vision/cv.ts'
import { calibrate } from '../../src/vision/calibration.ts'
import { FIRSTS, turnFrames } from './engine.ts'
import { ready } from './helpers.ts'

beforeAll(ready)

/** Kleur per blok van 2x2 (of grover) gemiddeld, helderheid per pixel. */
function video(img: Img, block: number): Img {
  const out = { ...img, data: new Uint8Array(img.data.length) }, d = img.data, w = img.w
  const grey = (i: number) => 0.114 * d[i] + 0.587 * d[i + 1] + 0.299 * d[i + 2]
  for (let y = 0; y < img.h; y += block) for (let x = 0; x < w; x += block) {
    let n = 0, b = 0, r = 0, g = 0
    const each = (f: (i: number) => void) => { for (let v = y; v < Math.min(img.h, y + block); v++) for (let u = x; u < Math.min(w, x + block); u++) f((v * w + u) * 3) }
    each((i) => { const l = grey(i); n++; b += d[i] - l; g += d[i + 1] - l; r += d[i + 2] - l })
    each((i) => { const l = grey(i); out.data[i] = Math.min(255, Math.max(0, Math.round(l + b / n))); out.data[i + 1] = Math.min(255, Math.max(0, Math.round(l + g / n))); out.data[i + 2] = Math.min(255, Math.max(0, Math.round(l + r / n))) })
  }
  return out
}

test.each(FIRSTS)('%s', async (first) => {
  const img = (await turnFrames(first)).frames[0], truth = calibrate(img)!
  const want = findBoard(img)!
  for (const block of [2, 4, 6]) {
    const v = video(img, block)
    for (const k of [1, 1.2, 1.5, 2]) {
      const b = findBoard(k === 1 ? v : shrink(v, k))!, name = `blok ${block}, ${k}x kleiner`
      expect(b, name).not.toBeNull()
      expect(Math.abs(b.major * k - want.major), name).toBeLessThan(0.05 * want.major)
      expect(Math.hypot(b.cx * k - want.cx, b.cy * k - want.cy), name).toBeLessThan(0.05 * want.major)
    }
    const c = calibrate(v)
    expect(c, `kalibratie blok ${block}`).not.toBeNull()
    expect(c!.distanceTo(truth), `kalibratie blok ${block}`).toBeLessThan(0.7)
  }
})
