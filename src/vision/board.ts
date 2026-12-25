// Vindt het dartbord op kleur en meet of het beeld goed genoeg is. Omzetting van board.py uit
// dartraknare, Copyright (c) 2026 Lukas Rönnberg, MIT-licentie. Zie THIRD_PARTY_LICENSES.md.
import { bytes, cv, sampleGray, scope, shrink, toGray, toMat, type Gray, type Img } from './cv.ts'
import { clamp, deg, mod, percentile, median, rad, rint, type P2 } from './math.ts'

// Maten in mm vanaf het midden van de bull.
export const R_DOUBLE_OUT = 170, R_DOUBLE_IN = 162, R_TREBLE_OUT = 107, R_TREBLE_IN = 99
const DETECT_SIZE = 1000 // langste zijde bij het zoeken

/** De buitenrand van de dubbelring als ellips, in beeldpixels. */
export interface Board { cx: number; cy: number; major: number; minor: number; angle: number; score: number }

export const viewAngle = (b: Board) => deg(Math.acos(clamp(b.minor / b.major, 0, 1)))
export const pxPerMm = (b: Board) => b.minor / R_DOUBLE_OUT

export function boardPoints(b: Board, radius: number, n = 360): P2[] {
  const k = radius / R_DOUBLE_OUT, a = rad(b.angle), c = Math.cos(a), s = Math.sin(a)
  return Array.from({ length: n }, (_, i) => {
    const t = (2 * Math.PI * i) / n, x = b.major * k * Math.cos(t), y = b.minor * k * Math.sin(t)
    return [b.cx + x * c - y * s, b.cy + x * s + y * c]
  })
}

export interface Masks { red: Gray; green: Gray; both: Gray }

export function colourMasks(img: Img): Masks {
  const hsv = scope((k) => {
    const out = k(new cv.Mat())
    cv.cvtColor(toMat(k, img, 3), out, cv.COLOR_BGR2HSV)
    return bytes(out)
  })
  const n = img.w * img.h, red = new Uint8Array(n), green = new Uint8Array(n), both = new Uint8Array(n)
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const h = hsv[j], s = hsv[j + 1], v = hsv[j + 2]
    if (s >= 90 && v >= 45 && (h <= 12 || (h >= 165 && h <= 180))) red[i] = both[i] = 255
    else if (s >= 55 && v >= 30 && h >= 38 && h <= 95) green[i] = both[i] = 255
  }
  const make = (data: Uint8Array): Gray => ({ w: img.w, h: img.h, data })
  return { red: make(red), green: make(green), both: make(both) }
}

function sample(mask: Gray, pts: P2[], dx = 0, dy = 0): boolean[] {
  return pts.map(([px, py]) => {
    const x = rint(px + dx), y = rint(py + dy)
    return x >= 0 && y >= 0 && x < mask.w && y < mask.h && mask.data[y * mask.w + x] > 0
  })
}
const share = (v: boolean[]) => v.reduce((n, b) => n + (b ? 1 : 0), 0) / v.length

/** Aandeel van de dubbel- en tripelring dat rood of groen is, met de eis dat beide kleuren voorkomen. */
function ringScore(b: Board, { red, green, both }: Masks): number {
  const ring = (pts: P2[], dx = 0, dy = 0) => {
    const r = share(sample(red, pts, dx, dy)), g = share(sample(green, pts, dx, dy))
    return share(sample(both, pts, dx, dy)) * Math.min(1, Math.min(r, g) / 0.25)
  }
  // Perspectief verschuift de binnenste ringen een beetje, dus zoek rond het midden van de ellips.
  const offsets = [-0.09, -0.06, -0.03, 0, 0.03, 0.06, 0.09].map((o) => o * b.major)
  const inner = boardPoints(b, (R_TREBLE_IN + R_TREBLE_OUT) / 2)
  let treble = -1, dx = 0, dy = 0
  for (const x of offsets) for (const y of offsets) {
    const s = ring(inner, x, y)
    if (s > treble || (s === treble && (x > dx || (x === dx && y > dy)))) { treble = s; dx = x; dy = y }
  }
  // Tussen de ringen hoort zwart en wit te zitten, anders is het gewoon een gekleurd vlak.
  const between = share(sample(both, boardPoints(b, 135), dx / 2, dy / 2))
  return ((ring(boardPoints(b, (R_DOUBLE_IN + R_DOUBLE_OUT) / 2)) + treble) / 2) * (1 - between)
}

export function findBoard(img: Img, minScore = 0.45): Board | null {
  const scale = Math.min(1, DETECT_SIZE / Math.max(img.w, img.h))
  const small = scale < 1 ? shrink(img, 1 / scale) : img
  const masks = colourMasks(small)
  let best: Board | null = null
  scope((k) => {
    const mask = toMat(k, masks.both, 1)
    for (const size of [3, 7, 11]) {
      const closed = k(new cv.Mat()), kernel = k(cv.Mat.ones(size, size, cv.CV_8U))
      const contours = k(new cv.MatVector()), order = k(new cv.Mat())
      cv.morphologyEx(mask, closed, cv.MORPH_CLOSE, kernel)
      cv.findContours(closed, contours, order, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE)
      for (let i = 0; i < contours.size(); i++) scope((kk) => {
        const c = kk(contours.get(i))
        if (c.rows < 100) return
        const hull = kk(new cv.Mat())
        cv.convexHull(c, hull, false, true)
        const rect = cv.boundingRect(c)
        if (hull.rows < 5 || Math.min(rect.width, rect.height) < 80) return
        const e = cv.fitEllipse(hull)
        let d1 = e.size.width, d2 = e.size.height, angle = e.angle
        if (!(Math.min(d1, d2) > 0) || ![e.center.x, e.center.y, d1, d2, angle].every(Number.isFinite)) return
        if (d1 < d2) { [d1, d2] = [d2, d1]; angle += 90 }
        if (d2 / d1 < 0.4) return
        const b: Board = { cx: e.center.x, cy: e.center.y, major: d1 / 2, minor: d2 / 2, angle: mod(angle, 180), score: 0 }
        b.score = ringScore(b, masks)
        if (!best || b.score > best.score) best = b
      })
    }
  })
  const b = best as Board | null
  if (!b || b.score < minScore) return null
  return { cx: b.cx / scale, cy: b.cy / scale, major: b.major / scale, minor: b.minor / scale, angle: b.angle, score: b.score }
}

export interface Quality {
  score: number; angle: number; pxPerMm: number; edgeMm: number
  brightness: number; clippedPct: number; evenness: number; insidePct: number
}

/** Meetwaarden voor een beeld waarin het bord gevonden is. */
export function measure(img: Img, b: Board): Quality {
  const grey = toGray(img)
  const inside = scope((k) => {
    const mask = k(cv.Mat.zeros(img.h, img.w, cv.CV_8U)), pts = k(new cv.MatVector())
    const poly = k(cv.matFromArray(360, 1, cv.CV_32SC2, boardPoints(b, R_DOUBLE_OUT).flatMap(([x, y]) => [rint(x), rint(y)])))
    pts.push_back(poly)
    cv.fillPoly(mask, pts, new cv.Scalar(255))
    return bytes(mask)
  })
  // Percentielen uit een histogram: het gaat om hele grijswaarden.
  const hist = new Float64Array(256)
  let total = 0
  for (let i = 0; i < inside.length; i++) if (inside[i]) { hist[grey.data[i]]++; total++ }
  const at = (rank: number) => { let v = 0, seen = hist[0]; while (seen <= rank && v < 255) seen += hist[++v]; return v }
  const pos = ((total - 1) * 80) / 100, lo = at(Math.floor(pos)), hi = at(Math.min(total - 1, Math.floor(pos) + 1))
  let clipped = 0
  for (let v = 250; v < 256; v++) clipped += hist[v]

  // Licht: elk stuk van 36 graden heeft evenveel licht als donker vak.
  const parts: number[][] = Array.from({ length: 10 }, () => [])
  for (let r = 116; r < 156; r += 4) {
    const pts = boardPoints(b, r, 720)
    const line = sampleGray(grey, Float32Array.from(pts, (p) => p[0]), Float32Array.from(pts, (p) => p[1]), 720)
    line.forEach((v, i) => parts[Math.floor(i / 72)].push(v))
  }
  const sectors = parts.map((p) => percentile(p, 80))
  const rim = boardPoints(b, R_DOUBLE_OUT * 1.02)
  return {
    score: b.score, angle: viewAngle(b), pxPerMm: pxPerMm(b), edgeMm: edgeWidth(grey, b) / pxPerMm(b),
    brightness: lo + (hi - lo) * (pos - Math.floor(pos)), clippedPct: (clipped / Math.max(1, total)) * 100,
    evenness: Math.min(...sectors) / Math.max(Math.max(...sectors), 1),
    insidePct: 100 * share(rim.map(([x, y]) => x >= 0 && y >= 0 && x < img.w && y < img.h)),
  }
}

/** Breedte van de overgang tussen zwart en wit, in pixels: een maat voor scherpte. */
function edgeWidth(grey: Gray, b: Board): number {
  const widths: number[] = []
  for (const radius of [60, 75, 130, 145]) {
    const around = (2 * Math.PI * radius * b.major) / R_DOUBLE_OUT, n = Math.max(360, Math.trunc(around * 2))
    const pts = boardPoints(b, radius, n)
    const line = sampleGray(grey, Float32Array.from(pts, (p) => p[0]), Float32Array.from(pts, (p) => p[1]), n)
    const step = around / n
    const grad = line.map((_, i) => Math.abs(line[(i + 2) % n] - line[(i - 2 + n) % n]) / (4 * step))
    const contrast = percentile(line, 85) - percentile(line, 15), seg = Math.floor(n / 20)
    const steepest = median(Array.from({ length: 20 }, (_, i) => Math.max(...grad.subarray(i * seg, (i + 1) * seg))))
    if (steepest > 0) widths.push(contrast / steepest)
  }
  return widths.length ? median(widths) : 99
}

export type Level = 'goed' | 'matig' | 'slecht'
// sleutel, naam, eenheid, goed, matig, hoger is beter, advies
const RULES: [keyof Quality, string, string, number, number, boolean, string][] = [
  ['insidePct', 'Bord in beeld', '%', 100, 100, true, 'Het hele bord moet zichtbaar zijn. Zet de telefoon verder weg of richt hem bij.'],
  ['pxPerMm', 'Detail', 'px/mm', 1.8, 1.3, true, 'Het bord is te klein in beeld. Zet de telefoon dichterbij.'],
  ['angle', 'Kijkhoek', '°', 45, 55, false, 'De telefoon staat erg schuin. Zet hem meer voor het bord.'],
  ['edgeMm', 'Scherpte', 'mm', 2, 3, false, 'Het beeld is onscherp. Veeg de lens schoon en zorg dat het statief stilstaat.'],
  ['brightness', 'Licht', '', 90, 55, true, 'Te donker. Richt een lamp op het bord.'],
  ['clippedPct', 'Overbelicht', '%', 2, 8, false, 'Te fel licht of schittering. Verplaats de lamp.'],
  ['evenness', 'Gelijkmatig licht', '', 0.55, 0.35, true, 'Eén kant is veel donkerder. Zet de lamp rechter voor het bord.'],
]

export interface Verdict { key: string; name: string; value: number; unit: string; level: Level; tip: string }

export function judge(q: Quality): Verdict[] {
  return RULES.map(([key, name, unit, good, ok, higher, tip]) => {
    const v = q[key], pass = (limit: number) => (higher ? v >= limit : v <= limit)
    const level: Level = pass(good) ? 'goed' : pass(ok) ? 'matig' : 'slecht'
    return { key, name, value: v, unit, level, tip: level === 'goed' ? '' : tip }
  })
}
