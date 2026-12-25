// Klein neuraal netwerk dat aanwijst waar langs de pijl de punt het bord in gaat. Omzetting van
// tip_net.py uit dartraknare, Copyright (c) 2026 Lukas Rönnberg, MIT-licentie. Zie THIRD_PARTY_LICENSES.md.
import { remap, scope, toMat, type Img } from './cv.ts'
import { type P2 } from './math.ts'

const U0 = -44, WIDTH = 224, HEIGHT = 32, DILATIONS = [1, 2, 4, 8]

interface Tensor { shape: number[]; data: Float32Array }
export type Net = Record<string, Tensor>

/** Leest public/tip-net.bin, gemaakt door reference/net.py. */
export function readNets(file: ArrayBuffer): Net[] {
  const size = new DataView(file).getUint32(0, true)
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, size))) as Record<string, { shape: number[]; at: number }>
  const all = new Float32Array(file, 4 + size), nets: Record<string, Net> = {}
  for (const [key, { shape, at }] of Object.entries(head)) {
    const [i, name] = key.split('_')
    ;(nets[i] ??= {})[name] = { shape, data: all.subarray(at, at + shape.reduce((a, b) => a * b, 1)) }
  }
  return Object.values(nets)
}

/** Vijf kanalen langs de pijl die weinig last hebben van de kleur van het bord. */
function features(before: Img, after: Img, point: P2, d: P2): Float32Array {
  const n = WIDTH * HEIGHT, xs = new Float32Array(n), ys = new Float32Array(n)
  for (let r = 0; r < HEIGHT; r++) for (let c = 0; c < WIDTH; c++) {
    const u = c + U0, v = r - (HEIGHT - 1) / 2
    xs[r * WIDTH + c] = point[0] + u * d[0] - v * d[1]
    ys[r * WIDTH + c] = point[1] + u * d[1] + v * d[0]
  }
  return scope((k) => {
    const b = remap(k, toMat(k, before, 3), xs, ys, WIDTH, true).out.data as Uint8Array
    const bb = new Uint8Array(b)
    const a = remap(k, toMat(k, after, 3), xs, ys, WIDTH, true).out.data as Uint8Array
    const x = new Float32Array(5 * n)
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      const a0 = a[j] / 255, a1 = a[j + 1] / 255, a2 = a[j + 2] / 255, b0 = bb[j] / 255, b1 = bb[j + 1] / 255, b2 = bb[j + 2] / 255
      const ga = (a0 + a1 + a2) / 3, gb = (b0 + b1 + b2) / 3
      x[i] = ga * 2 - 1
      x[n + i] = gb * 2 - 1
      x[2 * n + i] = Math.min(1.5, Math.max(-1.5, Math.log((ga + 0.06) / (gb + 0.06))))
      x[3 * n + i] = Math.max(a0, a1, a2) - Math.min(a0, a1, a2) - (Math.max(b0, b1, b2) - Math.min(b0, b1, b2))
      x[4 * n + i] = Math.max(Math.abs(a0 - b0), Math.abs(a1 - b1), Math.abs(a2 - b2)) * 2 - 0.5
    }
    return x
  })
}

/** Kopie met een rand van nullen, zodat de binnenste lussen geen grenzen hoeven te controleren. */
function padded(x: Float32Array, planes: number, h: number, top: number, side: number): Float32Array {
  const W = WIDTH + 2 * side, H = h + 2 * top, out = new Float32Array(planes * H * W)
  for (let i = 0; i < planes; i++) for (let y = 0; y < h; y++) out.set(x.subarray((i * h + y) * WIDTH, (i * h + y + 1) * WIDTH), (i * H + y + top) * W + side)
  return out
}

/** 3x3-convolutie, ReLU en halveren in de hoogte door het maximum van twee rijen. */
function conv2d(input: Float32Array, h: number, w: Tensor, b: Tensor): Float32Array {
  const [outs, ins] = w.shape, W = WIDTH, P = W + 2, H = h + 2, x = padded(input, ins, h, 1, 1), k = w.data
  const out = new Float32Array(outs * (h / 2) * W), sum = new Float32Array(h * W)
  for (let o = 0; o < outs; o++) {
    sum.fill(b.data[o])
    for (let i = 0; i < ins; i++) {
      const at = (o * ins + i) * 9
      const k0 = k[at], k1 = k[at + 1], k2 = k[at + 2], k3 = k[at + 3], k4 = k[at + 4], k5 = k[at + 5], k6 = k[at + 6], k7 = k[at + 7], k8 = k[at + 8]
      for (let y = 0; y < h; y++) {
        let p = (i * H + y) * P, q = p + P, r = q + P
        for (let c = y * W, end = c + W; c < end; c++, p++, q++, r++) {
          sum[c] += k0 * x[p] + k1 * x[p + 1] + k2 * x[p + 2] + k3 * x[q] + k4 * x[q + 1] + k5 * x[q + 2] + k6 * x[r] + k7 * x[r + 1] + k8 * x[r + 2]
        }
      }
    }
    for (let y = 0; y < h / 2; y++) for (let c = 0; c < W; c++) out[(o * (h / 2) + y) * W + c] = Math.max(0, sum[2 * y * W + c], sum[(2 * y + 1) * W + c])
  }
  return out
}

function conv1d(input: Float32Array, w: Tensor, b: Tensor, d: number): Float32Array {
  const [outs, ins, size] = w.shape, W = WIDTH, reach = 2 * d, P = W + 2 * reach, x = padded(input, ins, 1, 0, reach), k = w.data
  if (size !== 5) throw new Error('onverwacht netwerk')
  const out = new Float32Array(outs * W)
  for (let o = 0; o < outs; o++) {
    const row = out.subarray(o * W, (o + 1) * W)
    row.fill(b.data[o])
    for (let i = 0; i < ins; i++) {
      const at = (o * ins + i) * 5, k0 = k[at], k1 = k[at + 1], k2 = k[at + 2], k3 = k[at + 3], k4 = k[at + 4]
      for (let c = 0, p = i * P; c < W; c++, p++) row[c] += k0 * x[p] + k1 * x[p + d] + k2 * x[p + 2 * d] + k3 * x[p + 3 * d] + k4 * x[p + 4 * d]
    }
    for (let c = 0; c < W; c++) if (row[c] < 0) row[c] = 0
  }
  return out
}

function logits(x: Float32Array, net: Net): Float64Array {
  let h = HEIGHT
  for (let i = 0; i < 3; i++, h /= 2) x = conv2d(x, h, net[`c${i}w`], net[`c${i}b`])
  DILATIONS.forEach((d, i) => { x = conv1d(x, net[`d${i}w`], net[`d${i}b`], d) })
  const w = net.ow.data, out = new Float64Array(WIDTH).fill(net.ob.data[0])
  for (let i = 0; i < w.length; i++) for (let c = 0; c < WIDTH; c++) out[c] += w[i] * x[i * WIDTH + c]
  return out
}

export interface Tip { px: P2; spread: number; sure: number }

/** Zoekt vanaf `point` langs de pijl naar de flight. Geeft de punt, de onzekerheid in pixels en de zekerheid (0-1). */
export function findTip(before: Img, after: Img, point: P2, d: P2, nets: Net[]): Tip {
  const x = features(before, after, point, d), p = new Float64Array(WIDTH)
  for (const net of nets) {
    const q = logits(x, net), top = Math.max(0, ...q) // de extra 0 betekent "geen punt"
    let sum = Math.exp(-top)
    for (const v of q) sum += Math.exp(v - top)
    for (let c = 0; c < WIDTH; c++) p[c] += Math.exp(q[c] - top) / sum / nets.length
  }
  const sure = p.reduce((a, b) => a + b, 0)
  let peak = 0
  for (let c = 0; c < WIDTH; c++) { p[c] /= Math.max(sure, 1e-9); if (p[c] > p[peak]) peak = c }
  let near = 0, u = 0
  for (let c = Math.max(0, peak - 4); c <= Math.min(WIDTH - 1, peak + 4); c++) { near += p[c]; u += (c + U0) * p[c] }
  u /= near
  let spread = 0
  for (let c = 0; c < WIDTH; c++) spread += p[c] * (c + U0 - u) ** 2
  // Meerdere mogelijke punten op dezelfde lijn maken het antwoord onzeker.
  return { px: [point[0] + d[0] * u, point[1] + d[1] * u], spread: Math.sqrt(spread), sure: sure * near }
}
