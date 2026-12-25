// Eén tussenlaag voor alle OpenCV-aanroepen. Beelden zijn gewone arrays; Mats bestaan alleen
// binnen `scope` en worden daarna altijd vrijgegeven, zodat het wasm-geheugen niet volloopt.

// OpenCV.js heeft geen bruikbare types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Mat = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export let cv: any = null

/** Kleurbeeld, 8 bits, volgorde blauw-groen-rood zoals in OpenCV. */
export interface Img { w: number; h: number; data: Uint8Array }
/** Beeld met één kanaal. */
export interface Gray { w: number; h: number; data: Uint8Array }
export interface Field { w: number; h: number; data: Float32Array }

/** `source` is public/opencv/opencv.js, gemaakt door scripts/opencv.mjs. */
export async function loadCv(source: string, wasmBinary: Uint8Array): Promise<void> {
  if (cv) return
  const module = { exports: {} as Record<string, unknown> }
  // Het script is geen ES-module en draait niet in strict mode, dus geen gewone import.
  const run = new Function('module', 'exports', 'cvOptions', 'process', 'require', source)
  await new Promise<void>((resolve, reject) => {
    const options = { wasmBinary, onRuntimeInitialized: () => resolve(), onAbort: (e: unknown) => reject(new Error(`OpenCV: ${e}`)) }
    run.call(globalThis, module, module.exports, options, undefined, undefined)
  })
  // Niet teruggeven: het object heeft zelf een `then` en zou `await` eindeloos laten wachten.
  cv = module.exports
}

export function heapBytes(): number {
  return cv ? cv.HEAPU8.length : 0
}

type Keep = <M extends { delete(): void }>(m: M) => M

export function scope<T>(fn: (keep: Keep) => T): T {
  const all: { delete(): void }[] = []
  try {
    return fn((m) => (all.push(m), m))
  } finally {
    for (const m of all) m.delete()
  }
}

export function toMat(keep: Keep, img: { w: number; h: number; data: Uint8Array | Float32Array }, channels: 1 | 3): Mat {
  const float = img.data instanceof Float32Array
  const type = float ? (channels === 3 ? cv.CV_32FC3 : cv.CV_32FC1) : channels === 3 ? cv.CV_8UC3 : cv.CV_8UC1
  const m = keep(new cv.Mat(img.h, img.w, type))
  ;(float ? m.data32F : m.data).set(img.data)
  return m
}

/** Kopie buiten het wasm-geheugen. */
export const bytes = (m: Mat): Uint8Array => new Uint8Array(m.data)
export const floats = (m: Mat): Float32Array => new Float32Array(m.data32F)

export function crop(img: Img, [x0, y0, x1, y1]: Box): Img {
  const w = x1 - x0, h = y1 - y0
  const data = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) {
    const from = ((y0 + y) * img.w + x0) * 3
    data.set(img.data.subarray(from, from + w * 3), y * w * 3)
  }
  return { w, h, data }
}
export type Box = [number, number, number, number]

export function toGray(img: Img): Gray {
  return scope((k) => {
    const out = k(new cv.Mat())
    cv.cvtColor(toMat(k, img, 3), out, cv.COLOR_BGR2GRAY)
    return { w: img.w, h: img.h, data: bytes(out) }
  })
}

export function shrink(img: Img, factor: number): Img {
  return scope((k) => {
    const out = k(new cv.Mat())
    cv.resize(toMat(k, img, 3), out, new cv.Size(0, 0), 1 / factor, 1 / factor, cv.INTER_AREA)
    return { w: out.cols, h: out.rows, data: bytes(out) }
  })
}

export function resizeTo(img: Img, w: number, h: number, how: number): Img {
  return scope((k) => {
    const out = k(new cv.Mat())
    cv.resize(toMat(k, img, 3), out, new cv.Size(w, h), 0, 0, how)
    return { w, h, data: bytes(out) }
  })
}

/** Gaussisch vervagen; `size` 0 betekent: maat volgt uit sigma. */
export function blurGray(img: Gray, sigma: number): Gray {
  return scope((k) => {
    const out = k(new cv.Mat())
    cv.GaussianBlur(toMat(k, img, 1), out, new cv.Size(0, 0), sigma)
    return { w: img.w, h: img.h, data: bytes(out) }
  })
}

/** Leest het beeld op losse punten (x en y per punt), lineair en met zwart buiten beeld. */
export function sampleGray(img: Gray, xs: Float32Array, ys: Float32Array, cols: number): Float64Array {
  return scope((k) => {
    const { out } = remap(k, toMat(k, img, 1), xs, ys, cols, false)
    return Float64Array.from(out.data as Uint8Array)
  })
}

export function remap(k: Keep, src: Mat, xs: Float32Array, ys: Float32Array, cols: number, replicate: boolean): { out: Mat } {
  const rows = xs.length / cols
  const mx = k(new cv.Mat(rows, cols, cv.CV_32FC1)), my = k(new cv.Mat(rows, cols, cv.CV_32FC1)), out = k(new cv.Mat())
  mx.data32F.set(xs)
  my.data32F.set(ys)
  cv.remap(src, out, mx, my, cv.INTER_LINEAR, replicate ? cv.BORDER_REPLICATE : cv.BORDER_CONSTANT, new cv.Scalar())
  return { out }
}

/**
 * Verschuiving tussen twee grijsbeelden in delen van een pixel. Ontbreekt in OpenCV.js en is
 * daarom hier nagemaakt naar cv::phaseCorrelate zonder venster.
 */
export function phaseCorrelate(a: Field, b: Field): [number, number] {
  return scope((k) => {
    const M = cv.getOptimalDFTSize(a.h), N = cv.getOptimalDFTSize(a.w)
    const spectrum = (f: Field) => {
      const pad = k(new cv.Mat()), out = k(new cv.Mat())
      cv.copyMakeBorder(toMat(k, f, 1), pad, 0, M - a.h, 0, N - a.w, cv.BORDER_CONSTANT, new cv.Scalar())
      cv.dft(pad, out, cv.DFT_COMPLEX_OUTPUT, 0)
      return out
    }
    const fa = spectrum(a), fb = spectrum(b)
    const p = fa.data32F as Float32Array, q = fb.data32F as Float32Array
    for (let i = 0; i < p.length; i += 2) {
      const re = p[i] * q[i] + p[i + 1] * q[i + 1], im = p[i + 1] * q[i] - p[i] * q[i + 1]
      const mag = Math.hypot(re, im)
      p[i] = mag > 1e-12 ? re / mag : 0
      p[i + 1] = mag > 1e-12 ? im / mag : 0
    }
    const c = k(new cv.Mat())
    cv.dft(fa, c, cv.DFT_INVERSE | cv.DFT_COMPLEX_OUTPUT, 0)
    const d = c.data32F as Float32Array
    // fftShift: het midden komt op (N/2, M/2).
    const at = (x: number, y: number) => d[(((y + M - (M >> 1)) % M) * N + ((x + N - (N >> 1)) % N)) * 2]
    let best = -Infinity, px = 0, py = 0
    for (let y = 0; y < M; y++) for (let x = 0; x < N; x++) {
      const v = at(x, y)
      if (v > best) { best = v; px = x; py = y }
    }
    let sum = 0, sx = 0, sy = 0
    for (let y = Math.max(0, py - 2); y <= Math.min(M - 1, py + 2); y++) for (let x = Math.max(0, px - 2); x <= Math.min(N - 1, px + 2); x++) {
      const v = at(x, y)
      sum += v; sx += x * v; sy += y * v
    }
    sum += 1.1920928955078125e-7
    return [N / 2 - sx / sum, M / 2 - sy / sum]
  })
}
