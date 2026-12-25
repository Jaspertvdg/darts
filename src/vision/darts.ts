// Vindt een nieuwe pijl door het beeld voor en na de worp te vergelijken. Omzetting van darts.py uit
// dartraknare, Copyright (c) 2026 Lukas Rönnberg, MIT-licentie. Zie THIRD_PARTY_LICENSES.md.
import type { Calibration } from './calibration.ts'
import { bytes, cv, floats, phaseCorrelate, remap, scope, toMat, type Box, type Field, type Img } from './cv.ts'
import { clamp, deg, median, rad, range, rint, type P2 } from './math.ts'
import { findTip, type Net, type Tip } from './tip-net.ts'

export const STRONG = 24 // verschil in helderheid dat zeker een verandering is
export const SHARP = 9 // verschil in scherpe details: pijl en geen schaduw
const MIN_SURE = 0.05 // liever een onzekere gok die je kunt corrigeren dan geen
const BOARD_MM = 228 // straal van het hele bord, met cijferring
const DART_MM = 130 // zichtbare lengte van een gewone pijl

export interface Dart {
  field: string
  mm: P2 // trefpunt op het bord
  px: P2 // de punt in beeld
  tail: P2 // het andere einde in beeld
  margin: number // mm tot de dichtstbijzijnde vakgrens
  length: number
  spread: number // onzekerheid van het netwerk in pixels
  sure: number // hoe zeker het een punt is, 0-1
  lean: number | null // graden, plus als de flight omhoog wijst
  dir: P2 // richting van punt naar flight
}

/** Zelfde grenzen als de referentie gebruikt om een pijl als twijfelachtig te tonen. */
export const isUnsure = (d: Dart) => d.margin < 1.5 || d.spread > 4 || d.sure < 0.75

/** Deel van het beeld waarin bord en pijlen te zien zijn. */
export function region(cal: Calibration, marginMm = 45, tailMm = 150): Box {
  const r = cal.radii[5] + marginMm, xs: number[] = [], ys: number[] = []
  for (let i = 0; i < 60; i++) {
    const t = (2 * Math.PI * i) / 59, p = cal.imagePoint([r * Math.sin(t), -r * Math.cos(t)]), { dir, perMm } = cal.normalDirection(p)
    xs.push(p[0], p[0] + dir[0] * perMm * tailMm)
    ys.push(p[1], p[1] + dir[1] * perMm * tailMm)
  }
  const [w, h] = cal.size
  return [Math.max(0, Math.floor(Math.min(...xs))), Math.max(0, Math.floor(Math.min(...ys))), Math.min(w, Math.ceil(Math.max(...xs))), Math.min(h, Math.ceil(Math.max(...ys)))]
}

/** Beide beelden licht vervaagd, met dezelfde belichting en witbalans. */
function matched(before: Img, after: Img): [Float32Array, Float32Array] {
  const soft = (i: Img) => scope((k) => {
    const out = k(new cv.Mat())
    cv.GaussianBlur(toMat(k, i, 3), out, new cv.Size(3, 3), 0)
    return new Float32Array(out.data as Uint8Array)
  })
  const a = soft(before), b = soft(after), { w, h } = before
  for (let ch = 0; ch < 3; ch++) {
    const ratios: number[] = []
    for (let y = 0; y < h; y += 6) for (let x = 0; x < w; x += 6) {
      const i = (y * w + x) * 3 + ch, p = a[i], q = b[i]
      if (p > 30 && p < 235 && q > 15 && q < 245) ratios.push(Math.fround(q / p))
    }
    if (ratios.length > 200) {
      const f = Math.fround(clamp(median(ratios), 0.6, 1.6))
      for (let i = ch; i < b.length; i += 3) b[i] /= f
    }
  }
  return [a, b]
}

/** Verschil per pixel, ongevoelig voor wisselende belichting of witbalans van de camera. */
export function difference(before: Img, after: Img): Field {
  const [a, b] = matched(before, after), data = new Float32Array(before.w * before.h)
  for (let i = 0, j = 0; i < data.length; i++, j += 3) data[i] = Math.max(Math.abs(a[j] - b[j]), Math.abs(a[j + 1] - b[j + 1]), Math.abs(a[j + 2] - b[j + 2]))
  return { w: before.w, h: before.h, data }
}

/** 1 waar de waarde boven de grens ligt, anders 0. */
function above(data: Float32Array, limit: number): Uint8Array {
  const out = new Uint8Array(data.length)
  for (let i = 0; i < out.length; i++) if (data[i] > limit) out[i] = 1
  return out
}

const greyOf = (d: Float32Array, w: number, h: number): Field => scope((k) => {
  const out = k(new cv.Mat())
  cv.cvtColor(toMat(k, { w, h, data: d }, 3), out, cv.COLOR_BGR2GRAY)
  return { w, h, data: floats(out) }
})

/** Verschil dat niet verdwijnt als iets `slack` pixels verschoven mag zijn: een scheve cijferring valt weg, een pijl blijft. */
export function unexplained(before: Img, after: Img, slack = 2): Field {
  const [a, b] = matched(before, after), { w, h } = before
  const [dx, dy] = phaseCorrelate(greyOf(a, w, h), greyOf(b, w, h)), moves = [a], far = Math.hypot(dx, dy)
  // Is het hele beeld bewogen, bijvoorbeeld de camera, dan mag het ook met delen van een pixel verschuiven.
  if (far > 0.2 && far < 4) moves.push(scope((k) => {
    const m = k(cv.matFromArray(2, 3, cv.CV_32FC1, [1, 0, dx, 0, 1, dy])), out = k(new cv.Mat())
    cv.warpAffine(toMat(k, { w, h, data: a }, 3), out, m, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar())
    return floats(out)
  }))
  const data = new Float32Array(w * h)
  for (let y = slack; y < h - slack; y++) for (let x = slack; x < w - slack; x++) {
    const here = (y * w + x) * 3
    let best = Infinity
    for (const m of moves) {
      let near = Infinity, back = Infinity
      for (let i = -slack; i <= slack; i++) for (let j = -slack; j <= slack; j++) {
        const there = here + (i * w + j) * 3
        near = Math.min(near, Math.max(Math.abs(m[there] - b[here]), Math.abs(m[there + 1] - b[here + 1]), Math.abs(m[there + 2] - b[here + 2])))
        back = Math.min(back, Math.max(Math.abs(b[there] - m[here]), Math.abs(b[there + 1] - m[here + 1]), Math.abs(b[there + 2] - m[here + 2])))
      }
      best = Math.min(best, Math.max(near, back)) // beide kanten op: wat erbij kwam en wat verdween
    }
    data[y * w + x] = best
  }
  return { w, h, data }
}

/** Hoeveel scherpe details er veranderd zijn. Een pijl heeft scherpe randen, zijn schaduw is vaag. */
function sharpness(before: Img, after: Img): Float32Array {
  return scope((k) => {
    const detail = (img: Img) => {
      const f = new Float32Array(img.data), out = k(new cv.Mat())
      cv.GaussianBlur(toMat(k, { w: img.w, h: img.h, data: f }, 3), out, new cv.Size(0, 0), 2)
      const soft = out.data32F as Float32Array
      for (let i = 0; i < f.length; i++) f[i] -= soft[i]
      return f
    }
    const fresh = detail(after), old = detail(before), top = new Float32Array(before.w * before.h)
    for (let i = 0, j = 0; i < top.length; i++, j += 3) {
      let m = 0
      for (let c = j; c < j + 3; c++) m = Math.max(m, Math.min(Math.abs(fresh[c] - old[c]), Math.abs(fresh[c])))
      top[i] = m
    }
    const out = k(new cv.Mat())
    cv.blur(toMat(k, { w: before.w, h: before.h, data: top }, 1), out, new cv.Size(5, 5))
    return floats(out)
  })
}

function excess(data: Float32Array): Float32Array {
  const out = new Float32Array(data.length)
  for (let i = 0; i < out.length; i++) if (data[i] > SHARP) out[i] = Math.min(20, data[i] - SHARP)
  return out
}

interface Axis { a: number; p: P2 }

/** Rechte strepen van een pijllengte met de meeste scherpte, beste eerst. */
function bestAxes(sharp: Field, direction: P2, length: number, count = 4): Axis[] {
  const small = scope((k) => {
    const out = k(new cv.Mat()), src = { w: sharp.w, h: sharp.h, data: excess(sharp.data) }
    cv.resize(toMat(k, src, 1), out, new cv.Size(0, 0), 1 / 3, 1 / 3, cv.INTER_AREA)
    return { w: out.cols as number, data: floats(out) }
  })
  const xs: number[] = [], ys: number[] = [], ws: number[] = []
  small.data.forEach((v, i) => { if (v > 1) { xs.push(i % small.w); ys.push(Math.floor(i / small.w)); ws.push(v) } })
  if (!xs.length) return []
  const cx = xs.reduce((a, b) => a + b) / xs.length, cy = ys.reduce((a, b) => a + b) / ys.length
  const base = deg(Math.atan2(direction[1], direction[0])), span = Math.max(10, Math.trunc(length / 3))
  const found: { score: number; a: number; p: P2 }[] = [], n = xs.length, ui = new Int32Array(n), vi = new Int32Array(n), us = new Float64Array(n), vs = new Float64Array(n)
  for (const angle of range(base - 70, base + 110, 2)) {
    const a = rad(angle), dx = Math.cos(a), dy = Math.sin(a)
    let u0 = Infinity, v0 = Infinity, uMax = 0, vMax = 0
    for (let i = 0; i < n; i++) {
      const x = xs[i] - cx, y = ys[i] - cy
      us[i] = x * dx + y * dy; vs[i] = -x * dy + y * dx
      if (us[i] < u0) u0 = us[i]
      if (vs[i] < v0) v0 = vs[i]
    }
    for (let i = 0; i < n; i++) {
      ui[i] = rint(us[i] - u0); vi[i] = rint(vs[i] - v0)
      if (ui[i] > uMax) uMax = ui[i]
      if (vi[i] > vMax) vMax = vi[i]
    }
    const rows = vMax + 1, cols = uMax + 1 + span, grid = new Float64Array(rows * cols)
    for (let i = 0; i < n; i++) grid[vi[i] * cols + ui[i]] += ws[i]
    // De schacht is een paar rijen breed. Begrens elk vakje, zodat een lichte vlek niet wint.
    for (let i = 0; i < grid.length; i++) if (grid[i] > 20) grid[i] = 20
    let score = -Infinity, row = 0, col = 0
    const c = new Float64Array(cols)
    for (let r = 0; r < rows; r++) {
      const inner = r > 0 && r < rows - 1
      let sum = 0
      for (let i = 0; i < cols; i++) {
        const at = r * cols + i
        sum += grid[at] + (inner ? 0.7 * (grid[at - cols] + grid[at + cols]) : 0)
        c[i] = sum
        if (i >= span && c[i] - c[i - span] > score) { score = c[i] - c[i - span]; row = r; col = i - span }
      }
    }
    const u = u0 + col + span / 2, v = v0 + row
    found.push({ score, a, p: [(cx + dx * u - dy * v + 0.5) * 3 - 0.5, (cy + dy * u + dx * v + 0.5) * 3 - 0.5] })
  }
  found.sort((x, y) => y.score - x.score)
  const axes: Axis[] = []
  for (const { score, a, p } of found) {
    if (axes.length === count || score < 0.35 * found[0].score) break
    if (axes.every((o) => Math.abs(a - o.a) > rad(12))) axes.push({ a, p })
  }
  return axes
}

interface Strip { data: Float32Array; vs: Float64Array; cols: number }
type Reader = (origin: P2, a: number, us: Float64Array, half: number) => Strip

/** Leest het scherptebeeld langs een as: een rij per zijwaartse stap, een kolom per stap vooruit. */
function stripReader(sharp: Field): { read: Reader; free: () => void } {
  const src = new cv.Mat(sharp.h, sharp.w, cv.CV_32FC1)
  src.data32F.set(sharp.data)
  const read: Reader = (origin, a, us, half) => {
    const vs = range(-half, half + 0.1, 0.5), cols = us.length, dx = Math.cos(a), dy = Math.sin(a)
    if (!cols) return { data: new Float32Array(), vs, cols }
    const xs = new Float32Array(vs.length * cols), ys = new Float32Array(vs.length * cols)
    vs.forEach((v, r) => us.forEach((u, c) => { xs[r * cols + c] = origin[0] + u * dx - v * dy; ys[r * cols + c] = origin[1] + u * dy + v * dx }))
    return { data: scope((k) => floats(remap(k, src, xs, ys, cols, false).out)), vs, cols }
  }
  return { read, free: () => src.delete() }
}

/** Langste aaneengesloten deel boven het niveau, met kleine gaten toegestaan. */
function segment(profile: Float64Array, us: Float64Array, gap: number): P2 | null {
  let best: P2 | null = null, start = -1, last = -1
  const close = () => { if (start >= 0 && (!best || last - start > best[1] - best[0])) best = [start, last] }
  profile.forEach((v, i) => {
    if (!(v > SHARP)) return
    if (start < 0 || i - last > gap) { close(); start = i }
    last = i
  })
  close()
  const b = best as P2 | null
  return b && [us[b[0]], us[b[1]]]
}

function dartSegment(profile: Float64Array, us: Float64Array, expected: number): P2 | null {
  const seg = segment(profile, us, 14)
  // De schacht kan deels achter een andere pijl zitten of dezelfde kleur hebben als de achtergrond.
  return seg && seg[1] - seg[0] >= 0.8 * expected ? seg : segment(profile, us, 0.3 * expected)
}

/** Scherpte aan de zwakste kant van de as. Een schaduw wijkt naar één kant af en telt zo niet mee. */
function bodyProfile(read: Reader, origin: P2, a: number, us: Float64Array): { profile: Float64Array; strip: Strip } {
  const strip = read(origin, a, us, 9), n = us.length
  const side = (lo: number, hi: number) => {
    const out = new Float64Array(n)
    let rows = 0
    strip.vs.forEach((v, r) => { if (v >= lo && v <= hi) { rows++; for (let c = 0; c < n; c++) out[c] += strip.data[r * n + c] } })
    return out.map((v) => v / rows)
  }
  const left = side(-6, -1), low = side(1, 6).map((v, i) => Math.min(v, left[i]))
  return { profile: low.map((v, i) => (v + (low[i - 1] ?? 0) + (low[i + 1] ?? 0)) / 3), strip }
}

/** Middellijn (helling, zijwaartse plek) van wat scherp is in de strook. */
function midline({ data, vs, cols }: Strip, us: Float64Array, body: (u: number) => boolean): { k: number; m: number } | null {
  let ub: number[] = [], mid: number[] = []
  for (let c = 0; c < cols; c++) {
    if (!body(us[c])) continue
    let total = 0, sum = 0
    for (let r = 0; r < vs.length; r++) { const w = clamp(data[r * cols + c] - 0.6 * SHARP, 0, 25); total += w; sum += w * vs[r] }
    if (total > 40) { ub.push(us[c]); mid.push(sum / total) }
  }
  if (ub.length < 15) return null
  let k = 0, m = 0
  for (let round = 0; round < 3; round++) {
    const mu = ub.reduce((a, b) => a + b) / ub.length, mv = mid.reduce((a, b) => a + b) / ub.length
    let sxx = 0, sxy = 0
    ub.forEach((u, i) => { sxx += (u - mu) ** 2; sxy += (u - mu) * (mid[i] - mv) })
    k = sxy / sxx; m = mv - k * mu
    const res = ub.map((u, i) => Math.abs(mid[i] - (k * u + m))), limit = Math.max(0.8, 2 * median(res)), good = res.map((r) => r < limit)
    const kept = good.filter(Boolean).length
    if (kept === ub.length || kept < 12) break
    ub = ub.filter((_, i) => good[i]); mid = mid.filter((_, i) => good[i])
  }
  return { k, m }
}

export interface Candidate { start: P2; dir: P2; tail: P2 }

/** Legt de lijn precies midden op de schacht. */
function refine(read: Reader, { a, p }: Axis, expected: number): Candidate | null {
  const us = range(-450, 450, 1)
  let origin = p, seg: P2 | null = null
  for (let step = 0; step < 6; step++) {
    const { profile, strip } = bodyProfile(read, origin, a, us)
    seg = dartSegment(profile, us, expected)
    if (!seg || seg[1] - seg[0] < 0.35 * expected) return null
    // Gebruik de schacht, die recht en smal is, en niet de flight.
    const [from, to] = seg, line = midline(strip, us, (u) => u > from + 3 && u < from + 0.5 * (to - from))
    if (!line) break
    origin = [origin[0] - Math.sin(a) * line.m, origin[1] + Math.cos(a) * line.m]
    a += Math.atan(line.k)
  }
  // Een pijl is smal. Schaduwen en handen vullen ook het gebied aan beide kanten van de as.
  const [from, to] = seg!, wide = read(origin, a, us.filter((u) => u > from + 10 && u < from + 0.4 * (to - from)), 20)
  const filled = (side: (v: number) => boolean) => {
    let on = 0, all = 0
    wide.vs.forEach((v, r) => { if (side(v)) for (let c = 0; c < wide.cols; c++) { all++; if (wide.data[r * wide.cols + c] > SHARP) on++ } })
    return on / all
  }
  if (Math.min(filled((v) => v < -14), filled((v) => v > 14)) > 0.5) return null
  const d: P2 = [Math.cos(a), Math.sin(a)], last = dartSegment(bodyProfile(read, origin, a, us).profile, us, expected)
  if (!last) return null
  return { start: [origin[0] + d[0] * last[0], origin[1] + d[1] * last[0]], dir: d, tail: [origin[0] + d[0] * last[1], origin[1] + d[1] * last[1]] }
}

/** Legt de lijn opnieuw, op alleen de schacht, nu de punt bekend is en de schaduw buiten beschouwing kan. */
function realign(read: Reader, tip: P2, d: P2): { point: P2; dir: P2 } {
  const us = range(0, 75, 1)
  let a = Math.atan2(d[1], d[0]), point = tip
  for (let i = 0; i < 3; i++) {
    const line = midline(read(point, a, us, 9), us, (u) => u > 8)
    if (!line || Math.abs(line.m) > 8 || Math.abs(line.k) > 0.25) return { point: tip, dir: d }
    point = [point[0] - Math.sin(a) * line.m, point[1] + Math.cos(a) * line.m]
    a += Math.atan(line.k)
  }
  return { point, dir: [Math.cos(a), Math.sin(a)] }
}

/** Het scherptebeeld en de mogelijke pijlen daarin. */
export function locateAxes(before: Img, after: Img, cal: Calibration, offset: P2 = [0, 0]): { sharp: Field; axes: () => Generator<Candidate>; read: Reader; free: () => void } {
  const { w, h } = before, data = sharpness(before, after)
  // Houd alleen grote samenhangende delen, zodat draden en ruis verdwijnen.
  scope((k) => {
    const wide = k(new cv.Mat()), labels = k(new cv.Mat()), stats = k(new cv.Mat()), cents = k(new cv.Mat()), kernel = k(cv.Mat.ones(7, 7, cv.CV_8U))
    cv.dilate(toMat(k, { w, h, data: above(data, SHARP) }, 1), wide, kernel)
    const n = cv.connectedComponentsWithStats(wide, labels, stats, cents), keep = new Uint8Array(n), id = labels.data32S as Int32Array
    for (let i = 1; i < n; i++) keep[i] = stats.data32S[i * 5 + 4] > 700 ? 1 : 0
    for (let i = 0; i < data.length; i++) if (!keep[id[i]]) data[i] = 0
  })
  const sharp = { w, h, data }, strips = stripReader(sharp), xs: number[] = [], ys: number[] = []
  for (let i = 0; i < data.length; i++) if (data[i] > SHARP) { xs.push(i % w); ys.push((i / w) | 0) }
  function* axes(): Generator<Candidate> {
    if (xs.length < 300) return
    const { dir, perMm } = cal.normalDirection([median(xs) + offset[0], median(ys) + offset[1]]), expected = Math.max(60, perMm * DART_MM)
    for (const axis of bestAxes(sharp, dir, expected)) {
      const c = refine(strips.read, axis, expected)
      if (c) yield c
    }
  }
  return { sharp, axes, ...strips }
}

export function findInCrop(before: Img, after: Img, cal: Calibration, offset: P2, nets: Net[]): Dart | null {
  const { axes, read, free } = locateAxes(before, after, cal, offset)
  try {
    let best: (Candidate & { tip: Tip }) | null = null
    for (const c of axes()) {
      const tip = findTip(before, after, c.start, c.dir, nets)
      // De eerste lijn is bijna altijd goed, dus een andere moet duidelijk zekerder zijn.
      if (!best || tip.sure > best.tip.sure + 0.35) best = { ...c, tip }
      if (best.tip.sure > 0.65) break
    }
    if (!best || best.tip.sure < MIN_SURE) return null
    let { tip, dir } = best
    const { point, dir: d2 } = realign(read, tip.px, dir), again = findTip(before, after, point, d2, nets)
    if (again.sure > tip.sure - 0.2 && Math.hypot(again.px[0] - tip.px[0], again.px[1] - tip.px[1]) < 40) { tip = again; dir = d2 }
    const length = (best.tail[0] - tip.px[0]) * dir[0] + (best.tail[1] - tip.px[1]) * dir[1]
    const px: P2 = [tip.px[0] + offset[0], tip.px[1] + offset[1]], mm = cal.boardPoint(px)
    if (Math.hypot(...mm) > BOARD_MM) return null // zit in de muur of is iets anders
    return {
      field: cal.score(mm), mm, px, tail: [best.tail[0] + offset[0], best.tail[1] + offset[1]], margin: cal.margin(mm), length,
      spread: tip.spread, sure: tip.sure, lean: cal.lean(px, [px[0] + 60 * dir[0], px[1] + 60 * dir[1]]), dir,
    }
  } finally {
    free()
  }
}

/** Waar als er een pijl is weggehaald: die is dan duidelijker te zien als de beelden van plaats wisselen. */
export function isRemoval(before: Img, after: Img, cal: Calibration, offset: P2, nets: Net[], came = findInCrop(before, after, cal, offset, nets)): boolean {
  const went = findInCrop(after, before, cal, offset, nets)
  return went !== null && (came === null || went.sure > came.sure + 0.1)
}

/** Verschil groter dan `STRONG`, zonder ruis en dunne randen. */
export function strongArea(f: Field): Uint8Array {
  return scope((k) => {
    const out = k(new cv.Mat()), kernel = k(cv.Mat.ones(2, 2, cv.CV_8U))
    cv.morphologyEx(toMat(k, { w: f.w, h: f.h, data: above(f.data, STRONG) }, 1), out, cv.MORPH_OPEN, kernel)
    return bytes(out)
  })
}
