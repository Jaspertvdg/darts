// De kleine stukjes numpy die de herkenning nodig heeft.

export type M3 = number[] // 3x3, rij voor rij
export type P2 = [number, number]

// Zelfde rekenvolgorde als numpy, zodat grensgevallen gelijk uitvallen.
export const rad = (d: number) => d * (Math.PI / 180)
export const deg = (r: number) => r * (180 / Math.PI)
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export const mod = (a: number, n: number) => ((a % n) + n) % n

/** Afronden zoals numpy: precies halverwege gaat naar het even getal. */
export function rint(v: number): number {
  const f = Math.floor(v), d = v - f
  return d < 0.5 ? f : d > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1
}

export function range(from: number, to: number, step: number): Float64Array {
  const delta = from + step - from // zoals np.arange
  return Float64Array.from({ length: Math.max(0, Math.ceil((to - from) / step)) }, (_, i) => from + i * delta)
}

export function median(v: ArrayLike<number>): number {
  if (!v.length) return NaN
  const s = Float64Array.from(v).sort(), m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export function percentile(v: ArrayLike<number>, p: number): number {
  const s = Float64Array.from(v).sort(), i = ((s.length - 1) * p) / 100, f = Math.floor(i)
  return f + 1 < s.length ? s[f] + (s[f + 1] - s[f]) * (i - f) : s[f]
}

export function mul(a: M3, b: M3): M3 {
  const o = new Array<number>(9)
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]
  return o
}

export function inv(m: M3): M3 {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det)
}

export function apply(m: M3, x: number, y: number): P2 {
  const w = m[6] * x + m[7] * y + m[8]
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w]
}

export const rotation = (a: number): M3 => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1]

export type V3 = [number, number, number]
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const norm = (a: V3) => Math.hypot(a[0], a[1], a[2])

/** Dichtstbijzijnde draaiing bij een bijna-draaiing (de U·V uit een singuliere-waardenontbinding). */
export function nearestRotation(m: M3): M3 {
  let r = m
  for (let i = 0; i < 30; i++) {
    const t = inv(r), next = r.map((v, j) => (v + t[(j % 3) * 3 + Math.floor(j / 3)]) / 2)
    const step = Math.max(...next.map((v, j) => Math.abs(v - r[j])))
    r = next
    if (step < 1e-14) break
  }
  return r
}

/** Kleinste kwadraten min |A x - b| met Householder. A is rij voor rij en wordt overschreven. */
export function lstsq(A: Float64Array, b: Float64Array, cols: number): Float64Array {
  const rows = b.length
  for (let c = 0; c < cols; c++) {
    let s = 0
    for (let r = c; r < rows; r++) s += A[r * cols + c] ** 2
    const alpha = A[c * cols + c] > 0 ? -Math.sqrt(s) : Math.sqrt(s)
    if (alpha === 0) continue
    const v0 = A[c * cols + c] - alpha, beta = -1 / (alpha * v0)
    for (let j = c + 1; j <= cols; j++) {
      const get = (r: number) => (j === cols ? b[r] : A[r * cols + j])
      let d = v0 * get(c)
      for (let r = c + 1; r < rows; r++) d += A[r * cols + c] * get(r)
      d *= beta
      if (j === cols) {
        b[c] -= d * v0
        for (let r = c + 1; r < rows; r++) b[r] -= d * A[r * cols + c]
      } else {
        A[c * cols + j] -= d * v0
        for (let r = c + 1; r < rows; r++) A[r * cols + j] -= d * A[r * cols + c]
      }
    }
    A[c * cols + c] = alpha
  }
  const x = new Float64Array(cols)
  for (let c = cols - 1; c >= 0; c--) {
    let s = b[c]
    for (let j = c + 1; j < cols; j++) s -= A[c * cols + j] * x[j]
    x[c] = A[c * cols + c] ? s / A[c * cols + c] : 0
  }
  return x
}
