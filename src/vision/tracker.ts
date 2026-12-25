// Volgt een beurt beeld voor beeld: nieuwe pijl, pijlen die eruit gaan en leeg bord. Omzetting van
// tracker.py uit dartraknare, Copyright (c) 2026 Lukas Rönnberg, MIT-licentie. Zie THIRD_PARTY_LICENSES.md.
//
// Verschil met Python: die telt beelden bij 30 per seconde. Hier telt de verstreken tijd, omgerekend
// naar zulke beelden, omdat de iPhone er minder of wisselend veel verwerkt.
import type { Calibration } from './calibration.ts'
import { shrink, toGray, type Box, type Field, type Gray, type Img } from './cv.ts'
import { difference, findInCrop, isRemoval, region, strongArea, unexplained, type Dart } from './darts.ts'
import { amplify, sharpen } from './light.ts'
import type { P2 } from './math.ts'
import type { Net } from './tip-net.ts'

const SMALL = 3 // beweging en vergelijkingen gaan op een derde van de resolutie
const LEFT = 500 // zoveel vreemd oppervlak (pixels) betekent dat er nog iets zit
const SURE = 0.6 // zo zeker moet de punt zijn om een misser een plek te geven
const EDGE = 15 // punten zo dicht bij de rand van de uitsnede kunnen afgesneden zijn
const KNOCK = 200 // zoveel van een misser moet echt nieuw zijn
const HAND = 40000 // zo'n grote verandering is geen pijl
const TICK = 1000 / 30

export type Status = 'ready' | 'moving' | 'blocked' | 'removing' | 'full' | 'unsure'
export type TrackerEvent =
  | { kind: 'dart'; dart: Dart; before: Img; after: Img }
  | { kind: 'unknown'; before: Img; after: Img }
  | { kind: 'cleared'; count: number }

export interface Options {
  stillFrames: number // zo lang moet het beeld stilstaan, in beelden van 1/30 s
  average: number // zoveel stilstaande beelden worden gemiddeld, tegen ruis in het donker
  perTurn: number
  blur: number // onscherpte (sigma in pixels) die eerst wordt teruggehaald
  retry: boolean // zoek nog eens met versterkt verschil als er geen duidelijke pijl gevonden is
}

const count = (m: Uint8Array) => { let n = 0; for (let i = 0; i < m.length; i++) if (m[i]) n++; return n }

/** Merkt of het beeld stilstaat en middelt de laatste stilstaande beelden. */
export class Stillness {
  private prev: Gray | null = null
  private since = 0
  private recent: Img[] = []
  still = 0

  constructor(private average: number) {}

  update(img: Img, now: number): boolean {
    const small = toGray(shrink(img, SMALL)), prev = this.prev
    this.prev = small
    if (!prev || changedPixels(prev.data, small.data) > 12) {
      this.still = 0
      this.since = now
      this.recent = []
      return false
    }
    // Reken de verstreken tijd om naar beelden bij 30 per seconde.
    this.still = Math.max(this.still + 1, Math.round((now - this.since) / TICK))
    this.recent.push(img)
    if (this.recent.length > this.average) this.recent.shift()
    return true
  }

  /** Gemiddelde van de laatste stilstaande beelden. */
  image(): Img {
    const list = this.recent, last = list[list.length - 1]
    if (list.length === 1) return last
    const data = new Uint8Array(last.data.length), n = list.length, half = n >> 1
    for (let i = 0; i < data.length; i++) {
      let s = half
      for (let j = 0; j < n; j++) s += list[j].data[i]
      data[i] = (s / n) | 0
    }
    return { ...last, data }
  }
}

/** Aantal pixels dat echt veranderde. In een donker, ruizig beeld ligt de lat hoger dan de 14 van de referentie. */
function changedPixels(a: Uint8Array, b: Uint8Array): number {
  const hist = new Uint32Array(256)
  for (let i = 0; i < a.length; i++) hist[Math.abs(a[i] - b[i])]++
  let noise = 0
  for (let seen = hist[0]; seen < 0.68 * a.length; seen += hist[++noise]);
  let n = 0
  for (let v = Math.max(14, 6 * noise) + 1; v < 256; v++) n += hist[v]
  return n
}

export class Tracker {
  readonly box: Box
  readonly offset: P2
  status: Status = 'ready'
  darts: Dart[] = []
  empty: Img
  private base: Img
  private removing = false
  private held = false // iets onleesbaars, bijvoorbeeld een pijl in de muur, zit er nog
  private trusted = false // wordt waar bij de eerste goede pijl, want toen was het bord leeg
  private motion: Stillness
  /** Milliseconden die de laatste volledige vergelijking kostte. */
  cost = 0

  private options: Options

  /** `empty` is de uitsnede `box` van het lege bord. */
  constructor(private cal: Calibration, empty: Img, private nets: Net[], options: Partial<Options> = {}, box = region(cal)) {
    this.options = { stillFrames: 6, average: 1, perTurn: 3, blur: 0, retry: false, ...options }
    this.box = box
    this.offset = [box[0], box[1]]
    this.empty = this.base = this.prepare(empty)
    this.motion = new Stillness(this.options.average)
  }

  /** Waar als er niets in het bord zit en er niets gebeurt. */
  get idle() { return !this.darts.length && !this.held && !this.removing && this.status === 'ready' && this.motion.still >= this.options.stillFrames }
  get still() { return this.motion.still }
  /** Het laatste stilstaande beeld. */
  image() { return this.motion.image() }
  /** Het beeld waarmee nu vergeleken wordt, zoals de camera het gaf. */
  get reference() { return this.raw(this.base) }

  private originals = new WeakMap<Img, Img>()
  private prepare(img: Img): Img {
    const out = sharpen(img, this.options.blur)
    this.originals.set(out, img)
    return out
  }
  private raw(img: Img) { return this.originals.get(img) ?? img }

  /** Zoekt de nieuwe pijl. Lukt dat niet goed, dan nog eens met een versterkt verschil. */
  private find(before: Img, after: Img): Dart | null {
    let best = findInCrop(before, after, this.cal, this.offset, this.nets)
    if (this.options.retry) for (const k of [1.6, 2.4]) {
      if (best && best.sure > 0.6) break
      const d = findInCrop(before, amplify(before, after, k), this.cal, this.offset, this.nets)
      if (d && d.sure > Math.max(0.5, (best?.sure ?? 0) + 0.15)) best = d
    }
    return best
  }

  private changed(a: Img, b: Img, measure: (a: Img, b: Img) => Field = difference): Uint8Array {
    return strongArea(measure(shrink(a, SMALL), shrink(b, SMALL)))
  }
  /** Wat niet bij het lege bord hoort, ook als dat een beetje verschoven is. */
  private foreign(img: Img) { return this.changed(this.empty, img, unexplained) }

  private clear(img: Img, had: boolean): TrackerEvent | null {
    const n = this.darts.length
    this.empty = this.base = img // volgt langzame veranderingen in het licht
    this.darts = []
    this.removing = this.held = false
    this.status = 'ready'
    return had ? { kind: 'cleared', count: n } : null
  }

  /** `img` is de uitsnede `box`; `now` het tijdstip in ms. */
  update(img: Img, now: number): TrackerEvent | null {
    const before = this.motion.still
    if (!this.motion.update(img, now)) {
      this.status = 'moving'
      return null
    }
    const slot = (n: number) => (n < this.options.stillFrames ? 0 : 1 + Math.floor(n / 15))
    if (slot(this.still) === slot(before)) return null
    const t = performance.now(), event = this.settled(this.prepare(this.motion.image()))
    this.cost = performance.now() - t
    return event
  }

  private settled(img: Img): TrackerEvent | null {
    const area = SMALL * SMALL, versusEmpty = count(this.changed(this.empty, img)) * area, occupied = this.darts.length > 0 || this.held
    if (versusEmpty < 400) return this.clear(img, occupied)
    const mask = this.changed(this.base, img), changed = count(mask) * area
    if (changed > 0.25 * img.w * img.h) {
      this.status = 'blocked' // iemand staat voor de camera
      return null
    }
    const seen = occupied && changed >= 400 ? this.foreign(img) : null
    if (seen && count(seen) * area < LEFT) {
      // Alles is eruit, maar het bord ziet er iets anders uit, bijvoorbeeld door een scheve cijferring. Wacht even en ga dan daarvan uit.
      this.status = 'removing'
      return this.still >= 45 ? this.clear(img, true) : null
    }
    if (this.removing || changed < 400) {
      this.status = this.removing ? 'removing' : 'ready'
      return null
    }
    if (seen && this.isRemoval(img, mask, seen)) {
      this.removing = true
      this.status = 'removing'
      return null
    }
    if (this.darts.length >= this.options.perTurn) {
      this.status = 'full'
      return null
    }
    const before = this.base, dart = this.find(before, img)
    if (!this.trusted && isRemoval(before, img, this.cal, this.offset, this.nets, dart)) {
      // Het bord was niet leeg bij het kalibreren. Nu is het leger, dus ga daarvan uit.
      this.empty = this.base = img
      this.status = 'ready'
      return null
    }
    // Een onzekere misser is meestal een schaduw, een verschoven cijferring of een pijl die uit beeld steekt: tel hem, maar verzin geen plek.
    if (dart && dart.field === 'MISS' && !this.placed(dart, before, img)) return this.unknown(before, img, changed)
    if (!dart) {
      // Wacht: een hand kan even stilhouden. Geef pas op na ongeveer twee seconden.
      this.status = 'unsure'
      return this.still < 60 ? null : this.unknown(before, img, changed)
    }
    this.base = img
    this.trusted = true
    this.darts.push(dart)
    this.status = 'ready'
    return { kind: 'dart', dart, before: this.raw(before), after: this.raw(img) }
  }

  private placed(dart: Dart, before: Img, img: Img): boolean {
    const [x0, y0, x1, y1] = this.box, [x, y] = dart.px
    if (dart.sure < SURE || Math.min(x - x0, x1 - x, y - y0, y1 - y) < EDGE) return false
    return count(this.changed(before, img, unexplained)) * SMALL * SMALL >= KNOCK
  }

  private unknown(before: Img, img: Img, changed: number): TrackerEvent {
    this.base = img
    // Een verschoven cijferring of een hand telt niet als iets dat eruit gehaald moet worden.
    this.held ||= changed < HAND && count(this.foreign(img)) * SMALL * SMALL >= LEFT
    this.status = 'ready'
    return { kind: 'unknown', before: this.raw(before), after: this.raw(img) }
  }

  /** Waar het beeld veranderde, lijkt het nu meer op het lege bord dan daarvoor. */
  private isRemoval(img: Img, mask: Uint8Array, seen: Uint8Array): boolean {
    const old = this.foreign(this.base), empty = shrink(this.empty, SMALL)
    const now = difference(empty, shrink(img, SMALL)).data, was = difference(empty, shrink(this.base, SMALL)).data
    let all = 0, less = 0
    for (let i = 0; i < mask.length; i++) if (mask[i] && (old[i] || seen[i])) { all++; if (now[i] < was[i]) less++ }
    return all > 0 && less > 0.7 * all
  }
}
