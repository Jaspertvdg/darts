// Koppelt beeldpixels aan millimeters op het bord. Omzetting van calibration.py uit dartraknare,
// Copyright (c) 2026 Lukas Rönnberg, MIT-licentie. Zie THIRD_PARTY_LICENSES.md.
import { colourMasks, findBoard, R_DOUBLE_IN, R_DOUBLE_OUT, R_TREBLE_IN, R_TREBLE_OUT, type Board, type Masks } from './board.ts'
import { blurGray, cv, sampleGray, scope, toGray, toMat, type Gray, type Img } from './cv.ts'
import { apply, clamp, cross, deg, dot, inv, lstsq, median, mod, mul, nearestRotation, norm, rad, range, rint, rotation, type M3, type P2, type V3 } from './math.ts'

export const SECTORS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5]
const R_BULL = 6.35, R_OUTER_BULL = 15.9
const RINGS = [R_TREBLE_IN, R_TREBLE_OUT, R_DOUBLE_IN, R_DOUBLE_OUT]
/** Grenzen in mm: bull, 25, tripel in/uit, dubbel in/uit. */
export type Radii = [number, number, number, number, number, number]
export const STANDARD: Radii = [R_BULL, R_OUTER_BULL, R_TREBLE_IN, R_TREBLE_OUT, R_DOUBLE_IN, R_DOUBLE_OUT]

/** Vak bij een punt in mm: x naar rechts, y omlaag, 20 recht boven. Bijvoorbeeld "T20", "S5", "BULL", "25", "MISS". */
export function scoreAt([x, y]: P2, radii: Radii = STANDARD): string {
  const [bull, outer, trebleIn, trebleOut, doubleIn, doubleOut] = radii, r = Math.hypot(x, y)
  if (r <= bull) return 'BULL'
  if (r <= outer) return '25'
  if (r > doubleOut) return 'MISS'
  const n = SECTORS[Math.floor(mod(deg(Math.atan2(x, -y)) + 9, 360) / 18)]
  return `${r >= trebleIn && r <= trebleOut ? 'T' : r >= doubleIn ? 'D' : 'S'}${n}`
}

/** Afstand in mm tot de dichtstbijzijnde grens tussen twee vakken. */
export function marginAt([x, y]: P2, radii: Radii = STANDARD): number {
  const r = Math.hypot(x, y)
  let d = Math.min(...radii.map((k) => Math.abs(r - k)))
  if (r > radii[1] && r < radii[5]) {
    const a = mod(deg(Math.atan2(x, -y)) + 9, 18)
    d = Math.min(d, r * Math.sin(rad(Math.min(a, 18 - a))))
  }
  return d
}

export class Calibration {
  readonly toBoard: M3
  constructor(readonly toImage: M3, readonly errorMm: number, readonly size: P2, readonly radii: Radii = STANDARD) {
    this.toBoard = inv(toImage)
  }
  imagePoint([x, y]: P2): P2 { return apply(this.toImage, x, y) }
  boardPoint([x, y]: P2): P2 { return apply(this.toBoard, x, y) }
  score(mm: P2) { return scoreAt(mm, this.radii) }
  margin(mm: P2) { return marginAt(mm, this.radii) }
  /** Dezelfde kalibratie voor een beeld waarvan de hoek linksboven op (x, y) ligt. */
  movedBy(x: number, y: number, size: P2) { return new Calibration(mul([1, 0, -x, 0, 1, -y, 0, 0, 1], this.toImage), this.errorMm, size, this.radii) }
  /** Grootste verschuiving in mm op het bord ten opzichte van een andere kalibratie. */
  distanceTo(other: Calibration): number {
    let far = 0
    for (const r of [0, 103, 166]) for (let i = 0; i < 12; i++) {
      const mm: P2 = [r * Math.sin(i * rad(30)), -r * Math.cos(i * rad(30))], p = this.boardPoint(other.imagePoint(mm))
      far = Math.max(far, Math.hypot(p[0] - mm[0], p[1] - mm[1]))
    }
    return far
  }
  /** Draai de cijferring `steps` vakken met de klok mee. */
  rotated(steps: number) { return new Calibration(mul(this.toImage, rotation(rad(18 * steps))), this.errorMm, this.size, this.radii) }

  private columns(): [V3, V3, V3] {
    const [w, h] = this.size, m = mul([1, 0, -w / 2, 0, 1, -h / 2, 0, 0, 1], this.toImage)
    return [[m[0], m[3], m[6]], [m[1], m[4], m[7]], [m[2], m[5], m[8]]]
  }

  /** Plek van de camera in mm op het bord (x rechts, y omlaag, z de muur in) en de kijklijn door een pixel. */
  view(): { camera: V3; ray: (p: P2) => V3 } | null {
    const [w, h] = this.size
    let [a, b, t] = this.columns()
    const d2 = b[2] ** 2 - a[2] ** 2
    const f2 = Math.abs(d2) > 1e-12 ? (a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2) / d2 : 0
    if (!(f2 > (0.5 * w) ** 2 && f2 < (4 * w) ** 2)) return null
    const k = 1 / Math.sqrt(f2), lens = (v: V3): V3 => [v[0] * k, v[1] * k, v[2]]
    a = lens(a); b = lens(b); t = lens(t)
    const s = ((norm(a) + norm(b)) / 2) * (t[2] > 0 ? 1 : -1), by = (v: V3): V3 => [v[0] / s, v[1] / s, v[2] / s]
    a = by(a); b = by(b); t = by(t)
    const c = cross(a, b), r = nearestRotation([a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]])
    // `turn` is de getransponeerde van r.
    const turn = (v: V3): V3 => [0, 1, 2].map((i) => r[i] * v[0] + r[3 + i] * v[1] + r[6 + i] * v[2]) as V3
    const cam = turn(t)
    return { camera: [-cam[0], -cam[1], -cam[2]], ray: (p) => turn([(p[0] - w / 2) * k, (p[1] - h / 2) * k, 1]) }
  }

  /** Helling van de pijl in graden, plus als de flight omhoog wijst. */
  lean(tip: P2, along: P2): number | null {
    const v = this.view()
    if (!v) return null
    const n = cross(v.ray(tip), v.ray(along))
    if (Math.abs(n[1]) < 0.35 * norm(n)) return null
    return Math.round(deg(Math.atan(-n[2] / n[1])) * 10) / 10
  }

  /** Richting in beeld waarin een pijl uit het bord steekt (van punt naar flight), en pixels per mm daarlangs. */
  normalDirection(px: P2): { dir: P2; perMm: number } {
    const [w, h] = this.size, [a, b, t0] = this.columns()
    const denom = a[2] * b[2], f2 = Math.abs(denom) > 1e-12 ? -(a[0] * b[0] + a[1] * b[1]) / denom : 0
    const d2 = b[2] ** 2 - a[2] ** 2, g2 = Math.abs(d2) > 1e-12 ? (a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2) / d2 : 0
    const good = [g2, f2].find((v) => v > (0.5 * w) ** 2 && v < (4 * w) ** 2)
    const f = good ? Math.sqrt(good) : 1.1 * w
    const lens = (v: V3): V3 => [v[0] / f, v[1] / f, v[2]]
    const r1 = lens(a), r2 = lens(b), s = (norm(r1) + norm(r2)) / 2
    let n = cross(r1.map((v) => v / s) as V3, r2.map((v) => v / s) as V3), t = lens(t0).map((v) => v / s) as V3
    const flip = (v: V3): V3 => [-v[0], -v[1], -v[2]]
    if (t[2] < 0) { t = flip(t); n = flip(n) }
    if (dot(n, t) > 0) n = flip(n) // moet naar de camera wijzen
    const p: V3 = [((px[0] - w / 2) / f) * t[2], ((px[1] - h / 2) / f) * t[2], t[2]]
    const q = p.map((v, i) => v + n[i] * 100)
    const d: P2 = [(q[0] / q[2] - p[0] / p[2]) * f, (q[1] / q[2] - p[1] / p[2]) * f], len = Math.hypot(...d)
    return { dir: [d[0] / Math.max(len, 1e-9), d[1] / Math.max(len, 1e-9)], perMm: len / 100 }
  }
}

/** Plek van de sterkste overgang in elke rij, nauwkeuriger dan één stap. */
function crossings(profile: Float64Array, cols: number, offs: Float64Array): { pos: Float64Array; strength: Float64Array } {
  const rows = profile.length / cols, pos = new Float64Array(rows), strength = new Float64Array(rows), step = offs[1] - offs[0]
  const g = new Float64Array(cols - 1)
  for (let r = 0; r < rows; r++) {
    let i = 0
    for (let c = 0; c < cols - 1; c++) {
      g[c] = Math.abs(profile[r * cols + c + 1] - profile[r * cols + c])
      if (g[c] > g[i]) i = c
    }
    const a = g[Math.max(0, i - 1)], b = g[i], c = g[Math.min(cols - 2, i + 1)], den = a - 2 * b + c
    const off = Math.abs(den) > 1e-6 ? (0.5 * (a - c)) / den : 0
    pos[r] = offs[0] + (i + 0.5 + clamp(off, -1, 1)) * step
    strength[r] = b
  }
  return { pos, strength }
}

/** Leest `img` op bordpunten in mm; per rij evenveel punten als `cols`. */
function read(img: Gray, m: M3, mm: P2[], cols: number): Float64Array {
  const xs = new Float32Array(mm.length), ys = new Float32Array(mm.length)
  mm.forEach(([x, y], i) => { [xs[i], ys[i]] = apply(m, x, y) })
  return sampleGray(img, xs, ys, cols)
}

interface Seen { x: number; y: number; ring: boolean; target: number }

/** Meet waar ringen en sectorgrenzen liggen. */
function observe(colour: Gray, grey: Gray, m: M3, span: number): Seen[] {
  const offs = range(-span, span + 0.01, 0.25), n = offs.length, seen: Seen[] = []
  // Ringen: de kleur verandert bij de rand van de ring. Blijf weg van de draden tussen de sectoren.
  const angles = Array.from({ length: 20 }, (_, s) => [-6, -4, -2, 0, 2, 4, 6].map((d) => rad(18 * s + d))).flat()
  for (const r of RINGS) {
    const mm = angles.flatMap((a) => Array.from(offs, (o): P2 => [(r + o) * Math.sin(a), -(r + o) * Math.cos(a)]))
    const { pos, strength } = crossings(read(colour, m, mm, n), n, offs), floor = 0.4 * median(strength)
    angles.forEach((a, i) => {
      if (!(strength[i] > floor)) return
      const [x, y] = apply(m, (r + pos[i]) * Math.sin(a), -(r + pos[i]) * Math.cos(a))
      seen.push({ x, y, ring: true, target: r })
    })
  }
  // Sectorgrenzen: zwart tegen wit.
  const base = Array.from({ length: 20 }, (_, i) => rad(i * 18 + 9))
  for (const r of [50, 65, 80, 92, 114, 128, 142, 155]) {
    const mm = base.flatMap((b) => Array.from(offs, (o): P2 => [r * Math.sin(b + o / r), -r * Math.cos(b + o / r)]))
    const raw = read(grey, m, mm, n)
    const smooth = scope((k) => {
      const src = k(new cv.Mat(20, n, cv.CV_64FC1)), out = k(new cv.Mat())
      src.data64F.set(raw)
      cv.GaussianBlur(src, out, new cv.Size(9, 1), 0)
      return new Float64Array(out.data64F)
    })
    const { pos, strength } = crossings(smooth, n, offs), floor = 0.4 * median(strength)
    base.forEach((b, i) => {
      if (!(strength[i] > floor)) return
      const a = b + pos[i] / r, [x, y] = apply(m, r * Math.sin(a), -r * Math.cos(a))
      seen.push({ x, y, ring: false, target: b })
    })
  }
  return seen
}

function residuals(h: M3, seen: Seen[], goal: Float64Array): Float64Array {
  return Float64Array.from(seen, (s, i) => {
    const [x, y] = apply(h, s.x, s.y)
    return s.ring ? Math.hypot(x, y) - goal[i] : x * Math.cos(goal[i]) + y * Math.sin(goal[i])
  })
}

function fit(start: M3, seen: Seen[], goal: Float64Array): { h: M3; res: Float64Array } {
  // Reken in genormaliseerde pixels voor een stabiele oplossing.
  const n = seen.length, mx = seen.reduce((s, p) => s + p.x, 0) / n, my = seen.reduce((s, p) => s + p.y, 0) / n
  const mean = (mx + my) / 2, sc = Math.sqrt(seen.reduce((s, p) => s + (p.x - mean) ** 2 + (p.y - mean) ** 2, 0) / (2 * n))
  const scale: M3 = [1 / sc, 0, -mx / sc, 0, 1 / sc, -my / sc, 0, 0, 1]
  const q = seen.map((s) => ({ ...s, x: (s.x - mx) / sc, y: (s.y - my) / sc }))
  let h = mul(start, inv(scale))
  h = h.map((v) => v / h[8])
  for (let round = 0; round < 12; round++) {
    const res = residuals(h, q, goal), spread = 1.4826 * median(res.map(Math.abs)) + 0.05
    const sw = res.map((r) => (Math.abs(r) > 5 * spread ? 0 : Math.sqrt(Math.min(1, (1.5 * spread) / Math.max(Math.abs(r), 1e-9)))))
    const jac = new Float64Array(n * 8)
    for (let i = 0; i < 8; i++) {
      const e = 1e-5 * Math.max(1, Math.abs(h[i])), hh = h.slice()
      hh[i] += e
      residuals(hh, q, goal).forEach((r, j) => { jac[j * 8 + i] = ((r - res[j]) / e) * sw[j] })
    }
    const step = lstsq(jac, res.map((r, j) => -r * sw[j]), 8)
    step.forEach((s, i) => { h[i] += s })
    if (step.every((s) => Math.abs(s) < 1e-7)) break
  }
  return { h: mul(h, scale), res: residuals(h, q, goal) }
}

/** Vindt het bord en past het op de ringen en draden. Null als dat niet lukt. Het bord moet leeg zijn. */
export function calibrate(img: Img, maxError = 1.5): Calibration | null {
  const board = findBoard(img)
  if (!board) return null
  const a = rad(board.angle), k = 1 / R_DOUBLE_OUT, c = Math.cos(a), s = Math.sin(a), p = board.major * k, q = board.minor * k
  let m: M3 = [c * c * p + s * s * q, c * s * (p - q), board.cx, c * s * (p - q), s * s * p + c * c * q, board.cy, 0, 0, 1]
  const masks = colourMasks(img), colour = blurGray(masks.both, 1)
  // Vind het midden via de bull: de grootste gekleurde vlek bij het midden van de ellips.
  m = alignRotation(alignCentre(m, colour, board), masks)
  return settle(img, m, RINGS.slice(), [7, 5, 3.5, 3, 3], masks, colour, maxError)
}

/** Stelt een bestaande kalibratie bij op een nieuw beeld. Null als de draden niet meer in de buurt liggen. */
export function recalibrate(img: Img, cal: Calibration, maxError = 1.5): Calibration | null {
  const masks = colourMasks(img)
  return settle(img, cal.toImage, cal.radii.slice(2), [7, 5, 3, 3], masks, blurGray(masks.both, 1), maxError)
}

function settle(img: Img, m: M3, rings: number[], spans: number[], masks: Masks, colour: Gray, maxError: number): Calibration | null {
  const grey = blurGray(toGray(img), 0.8)
  let res = new Float64Array()
  for (const span of spans) {
    const seen = observe(colour, grey, m, span)
    if (seen.length < 100) return null
    for (let i = 0; i < 3; i++) {
      const goal = Float64Array.from(seen, (v) => (v.ring ? rings[RINGS.indexOf(v.target)] : v.target))
      const f = fit(inv(m), seen, goal)
      res = f.res as Float64Array<ArrayBuffer>
      m = inv(f.h)
      // De breedte van de ringen verschilt per bord, dus meet die. Het gemiddelde ligt vast zodat de schaal niet wegloopt.
      const found = RINGS.map((r, j) => rings[j] + median(res.filter((_, n) => seen[n].ring && seen[n].target === r)))
      const drift = found.reduce((t, v, j) => t + v - RINGS[j], 0) / RINGS.length
      rings = found.map((v, j) => clamp(v - drift, RINGS[j] - 3, RINGS[j] + 3))
    }
  }
  m = m.map((v) => v / m[8])
  const error = Math.sqrt(res.reduce((t, r) => t + Math.min(Math.abs(r), 4) ** 2, 0) / res.length)
  if (!Number.isFinite(error) || error > maxError) return null
  return new Calibration(m, error, [img.w, img.h], [...bullRadii(m, masks.red, colour), ...rings] as Radii)
}

function bullRadii(m: M3, redMask: Gray, colour: Gray): number[] {
  const angles = Array.from({ length: 72 }, (_, i) => rad(i * 5)), red = blurGray(redMask, 1)
  return ([[red, R_BULL, 2.5], [colour, R_OUTER_BULL, 3.5]] as [Gray, number, number][]).map(([img, r, span]) => {
    const offs = range(-span, span + 0.01, 0.1)
    const mm = angles.flatMap((a) => Array.from(offs, (o): P2 => [(r + o) * Math.sin(a), -(r + o) * Math.cos(a)]))
    const { pos, strength } = crossings(read(img, m, mm, offs.length), offs.length, offs), ok = pos.filter((_, i) => strength[i] > 0)
    return ok.length > 36 ? r + median(ok) : r
  })
}

/** Voeg perspectief toe zodat de bull goed ligt, terwijl de dubbelring blijft waar hij is. */
function alignCentre(m: M3, colour: Gray, board: Board): M3 {
  const expected = (Math.PI * R_OUTER_BULL ** 2 * board.major * board.minor) / R_DOUBLE_OUT ** 2, back = inv(m)
  const best = scope((k) => {
    const labels = k(new cv.Mat()), stats = k(new cv.Mat()), cents = k(new cv.Mat())
    const on = { w: colour.w, h: colour.h, data: colour.data.map((v) => (v > 127 ? 1 : 0)) }
    const n = cv.connectedComponentsWithStats(toMat(k, on, 1), labels, stats, cents)
    let found: { d: number; p: P2 } | null = null
    for (let i = 1; i < n; i++) {
      const p = apply(back, cents.data64F[i * 2], cents.data64F[i * 2 + 1]), d = Math.hypot(...p), area = stats.data32S[i * 5 + 4]
      if (d < 25 && area > 0.35 * expected && area < 1.8 * expected && (!found || d < found.d)) found = { d, p }
    }
    return found
  }) as { d: number; p: P2 } | null
  if (!best) return m
  // Projectieve afbeelding die de eenheidscirkel bewaart en de oorsprong naar u verplaatst.
  const u: P2 = [best.p[0] / R_DOUBLE_OUT, best.p[1] / R_DOUBLE_OUT], b = Math.hypot(...u)
  if (b < 1e-6) return m
  const g = 1 / Math.sqrt(1 - b * b), e: P2 = [u[0] / b, u[1] / b], R = R_DOUBLE_OUT
  const boost: M3 = [1 + (g - 1) * e[0] * e[0], (g - 1) * e[0] * e[1], g * u[0], (g - 1) * e[0] * e[1], 1 + (g - 1) * e[1] * e[1], g * u[1], g * u[0], g * u[1], g]
  return mul(mul(mul(m, [R, 0, 0, 0, R, 0, 0, 0, 1]), boost), [1 / R, 0, 0, 0, 1 / R, 0, 0, 0, 1])
}

/** Draai zo dat de rode vakken op 20, 18 enzovoort komen. De camera mag hooguit 18 graden scheef staan. */
function alignRotation(m: M3, { red, green }: Masks): M3 {
  const val = new Float64Array(360)
  for (const r of [103, 166]) for (let i = 0; i < 360; i++) {
    const [px, py] = apply(m, r * Math.sin(rad(i)), -r * Math.cos(rad(i)))
    const at = clamp(rint(py), 0, red.h - 1) * red.w + clamp(rint(px), 0, red.w - 1)
    val[i] += (red.data[at] > 0 ? 1 : 0) - (green.data[at] > 0 ? 1 : 0)
  }
  let best = -17, top = -Infinity
  for (let s = -17; s < 19; s++) {
    let v = -0.01 * Math.abs(s)
    for (let i = 0; i < 360; i++) v += val[i] * (Math.floor((mod(i - s, 360) + 9) / 18) % 2 === 0 ? 1 : -1)
    if (v > top) { top = v; best = s }
  }
  return mul(m, rotation(rad(best)))
}
