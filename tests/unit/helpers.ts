import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { Calibration, type Radii } from '../../src/vision/calibration.ts'
import { cv, loadCv, resizeTo, type Box, type Img } from '../../src/vision/cv.ts'
import { mul, rint, type P2 } from '../../src/vision/math.ts'
import { readNets } from '../../src/vision/tip-net.ts'

const root = new URL('../../', import.meta.url)
export const file = (p: string) => readFileSync(new URL(p, root))
export const json = (p: string) => JSON.parse(file(p).toString())
export const ready = () => loadCv(file('public/opencv/opencv.js').toString(), file('public/opencv/opencv.wasm'))
const bin = file('public/tip-net.bin')
export const nets = readNets(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length) as ArrayBuffer)

export async function jpeg(path: string): Promise<Img> {
  const { data, info } = await sharp(file(path)).raw().toBuffer({ resolveWithObject: true })
  const out = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i += 3) { out[i] = data[i + 2]; out[i + 1] = data[i + 1]; out[i + 2] = data[i] }
  return { w: info.width, h: info.height, data: out }
}

/** Zet een uitsnede terug in een grijs beeld van volledige grootte. */
export function canvas(img: Img, [w, h]: P2, [x0, y0]: Box): Img {
  const data = new Uint8Array(w * h * 3).fill(120)
  for (let y = 0; y < img.h; y++) data.set(img.data.subarray(y * img.w * 3, (y + 1) * img.w * 3), ((y0 + y) * w + x0) * 3)
  return { w, h, data }
}

/** Dezelfde ruis als noise() in reference/golden.py. */
export function noise(n: number, seed: number): Int8Array {
  const out = new Int8Array(n)
  for (let i = 0; i < n; i++) {
    let h = Math.imul(i + seed * 7919, 2654435761 | 0) >>> 0
    h = (h ^ (h >>> 15)) >>> 0
    h = Math.imul(h, 2246822519 | 0) >>> 0
    h = (h ^ (h >>> 13)) >>> 0
    out[i] = (h & 7) + ((h >>> 8) & 7) + ((h >>> 16) & 3) - 8
  }
  return out
}
export function dim(img: Img, percent: number, seed: number, shade = false): Img {
  const r = noise(img.data.length, seed)
  return { ...img, data: Uint8Array.from(img.data, (v, i) => {
    const x = Math.floor(i / 3) % img.w, p = v * percent
    const base = shade ? Math.floor((p * (350 + Math.floor((650 * x) / (img.w - 1)))) / 100000) : Math.floor(p / 100)
    return Math.min(255, Math.max(0, base + Math.floor(r[i] / 2)))
  }) }
}
export const low = (img: Img, s: number) => resizeTo(resizeTo(img, rint(img.w * s), rint(img.h * s), cv.INTER_AREA), img.w, img.h, cv.INTER_CUBIC)
export function flip(img: Img): Img {
  const data = new Uint8Array(img.data.length)
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let c = 0; c < 3; c++) data[(y * img.w + x) * 3 + c] = img.data[(y * img.w + img.w - 1 - x) * 3 + c]
  return { ...img, data }
}

export const VARIANTS: Record<string, (i: Img, seed: number) => Img> = {
  origineel: (i) => i, half: (i, s) => dim(i, 50, s), verloop: (i, s) => dim(i, 80, s, true), derde: (i, s) => dim(i, 30, s),
  px75: (i) => low(i, 0.75), px60: (i) => low(i, 0.6), px50: (i) => low(i, 0.5), spiegel: flip,
}

export interface Meta { id: string; guess: string; size: P2; box: Box; to_image: number[][]; radii: Radii; mm: P2 }
export const calOf = (t: Meta) => new Calibration(t.to_image.flat(), 0, t.size, t.radii)
/** Kalibratie en hoekpunt voor een gespiegeld beeld. */
export function mirrored(t: Meta, width: number): { cal: Calibration; offset: P2 } {
  const w = t.size[0], m = mul(mul([-1, 0, w - 1, 0, 1, 0, 0, 0, 1], t.to_image.flat()), [-1, 0, 0, 0, 1, 0, 0, 0, 1])
  return { cal: new Calibration(m, 0, t.size, t.radii), offset: [w - t.box[0] - width, t.box[1]] }
}
export const pair = async (id: string): Promise<[Img, Img]> => [await jpeg(`tests/fixtures/kast/${id}-before.jpg`), await jpeg(`tests/fixtures/kast/${id}-after.jpg`)]
export const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.hypot(a[0] - b[0], a[1] - b[1])
