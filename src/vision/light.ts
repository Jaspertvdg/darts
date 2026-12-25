// Heldert het beeld op, zodat vaste drempels en het netwerk ook bij weinig of ongelijk licht werken.
// Niet in de Python-referentie. De witte vakken van het lege bord zijn de maat.
import { SECTORS, type Calibration } from './calibration.ts'
import { cv, floats, sampleGray, scope, toGray, toMat, type Img } from './cv.ts'
import { clamp, lstsq, median, rad, type P2 } from './math.ts'

const WHITE = 205 // hier komt het wit van het bord op uit
const MAX_GAIN = 4

/** Helderheid van het wit over het beeld als vlak: exp(a + b·x + c·y), met x en y in duizenden pixels. */
export type Light = [number, number, number]

export function measureLight(img: Img, cal: Calibration, offset: P2): Light {
  const grey = toGray(img), at: P2[] = [], level: number[] = []
  for (const r0 of [60, 80, 125, 145]) for (let s = 1; s < SECTORS.length; s += 2) {
    const xs: number[] = [], ys: number[] = []
    for (let dr = -6; dr <= 6; dr += 3) for (let d = -6; d <= 6; d += 1.5) {
      const a = rad(18 * s + d), [x, y] = cal.imagePoint([(r0 + dr) * Math.sin(a), -(r0 + dr) * Math.cos(a)])
      xs.push(x - offset[0]); ys.push(y - offset[1])
    }
    at.push([xs.reduce((a, b) => a + b) / xs.length, ys.reduce((a, b) => a + b) / ys.length])
    level.push(Math.max(4, median(sampleGray(grey, Float32Array.from(xs), Float32Array.from(ys), xs.length))))
  }
  const A = Float64Array.from(at.flatMap(([x, y]) => [1, x / 1000, y / 1000]))
  return Array.from(lstsq(A, Float64Array.from(level, Math.log), 3)) as Light
}

export const lightAt = (l: Light, x: number, y: number) => Math.exp(l[0] + (l[1] * x + l[2] * y) / 1000)

/** Versterking per pixel in 1/256, tussen 1 en 4 keer. */
export function gainFor(l: Light, w: number, h: number): Uint16Array {
  const out = new Uint16Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = Math.round(256 * clamp(WHITE / lightAt(l, x, y), 1, MAX_GAIN))
  return out
}

export function brighten(img: Img, gain: Uint16Array): Img {
  const data = new Uint8Array(img.data.length)
  for (let i = 0, j = 0; i < gain.length; i++, j += 3) for (let c = j; c < j + 3; c++) data[c] = Math.min(255, (img.data[c] * gain[i] + 128) >> 8)
  return { ...img, data }
}

/** Van canvas-pixels (RGBA) naar BGR, meteen opgehelderd. */
export function fromRgba(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number, gain: Uint16Array | null): Img {
  const n = w * h, data = new Uint8Array(n * 3)
  for (let i = 0, j = 0, p = 0; i < n; i++, j += 3, p += 4) {
    const g = gain ? gain[i] : 256
    data[j] = Math.min(255, (rgba[p + 2] * g + 128) >> 8)
    data[j + 1] = Math.min(255, (rgba[p + 1] * g + 128) >> 8)
    data[j + 2] = Math.min(255, (rgba[p] * g + 128) >> 8)
  }
  return { w, h, data }
}

export function toRgba(img: Img): Uint8ClampedArray<ArrayBuffer> {
  const n = img.w * img.h, out = new Uint8ClampedArray(n * 4)
  for (let i = 0, j = 0, p = 0; i < n; i++, j += 3, p += 4) {
    out[p] = img.data[j + 2]; out[p + 1] = img.data[j + 1]; out[p + 2] = img.data[j]; out[p + 3] = 255
  }
  return out
}

const CRISP_MM = 1.7 // overgang tussen zwart en wit op een scherpe foto, in mm op het bord

/** Onscherpte als sigma in werkpixels, uit de gemeten breedte van de randen op het bord. Nul als het scherp genoeg is. */
export function blurOf(edgeMm: number): number {
  const s = 0.6 * Math.sqrt(Math.max(0, edgeMm ** 2 - CRISP_MM ** 2))
  return s < 0.7 ? 0 : Math.min(3.5, s)
}

/**
 * Haalt onscherpte terug (Van Cittert): vervaag het beeld nog eens en tel op wat daarbij verloren gaat. In het donker
 * strijkt de telefoon ruis glad, en dan verdwijnen de dunne schacht en punt van een pijl als eerste.
 */
export function sharpen(img: Img, sigma: number, rounds = 2): Img {
  if (!sigma) return img
  const from = new Float32Array(img.data), x = from.slice()
  for (let n = 0; n < rounds; n++) scope((k) => {
    const soft = k(new cv.Mat())
    cv.GaussianBlur(toMat(k, { w: img.w, h: img.h, data: x }, 3), soft, new cv.Size(0, 0), sigma)
    const g = floats(soft)
    for (let i = 0; i < x.length; i++) x[i] = Math.max(0, Math.min(255, x[i] + from[i] - g[i]))
  })
  return { ...img, data: Uint8Array.from(x, Math.round) }
}

/** Vergroot wat er tussen twee beelden veranderde, voor pijlen die nauwelijks afsteken. */
export function amplify(before: Img, after: Img, k: number): Img {
  const a = before.data, b = after.data, data = new Uint8Array(b.length)
  for (let i = 0; i < data.length; i++) data[i] = Math.max(0, Math.min(255, Math.round(a[i] + k * (b[i] - a[i]))))
  return { ...after, data }
}
