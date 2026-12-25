// Volgt een beurt beeld voor beeld: nieuwe pijl, pijlen die eruit gaan en leeg bord. Omzetting van
// tracker.py uit dartraknare, Copyright (c) 2026 Lukas Rönnberg, MIT-licentie. Zie THIRD_PARTY_LICENSES.md.
//
// Verschil met Python: die telt beelden bij 30 per seconde. Hier telt de verstreken tijd, omgerekend
// naar zulke beelden, omdat de iPhone er minder of wisselend veel verwerkt.
import type { Calibration } from './calibration.ts'
import { shrink, toGray, type Box, type Field, type Gray, type Img } from './cv.ts'
import { difference, findInCrop, isRemoval, region, strongArea, unexplained, type Dart } from './darts.ts'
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

const count = (m: Uint8Array) => { let n = 0; for (let i = 0; i < m.length; i++) if (m[i]) n++; return n }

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
  private prev: Gray | null = null
  private since = 0 // tijdstip waarop het beeld stil werd
  private still = 0
  /** Milliseconden die de laatste volledige vergelijking kostte. */
  cost = 0

  /** `empty` is de uitsnede `box` van het lege bord. */
  constructor(private cal: Calibration, empty: Img, private nets: Net[], private stillFrames = 6, private perTurn = 3) {
    this.box = region(cal)
    this.offset = [this.box[0], this.box[1]]
    this.empty = this.base = empty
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
    const small = toGray(shrink(img, SMALL)), prev = this.prev
    let moved = Infinity
    if (prev) {
      moved = 0
      for (let i = 0; i < small.data.length; i++) if (Math.abs(small.data[i] - prev.data[i]) > 14) moved++
    }
    this.prev = small
    if (moved > 12) {
      this.still = 0
      this.since = now
      this.status = 'moving'
      return null
    }
    // Reken de verstreken tijd om naar beelden bij 30 per seconde.
    const before = this.still, slot = (n: number) => (n < this.stillFrames ? 0 : 1 + Math.floor(n / 15))
    this.still = Math.max(before + 1, Math.round((now - this.since) / TICK))
    if (slot(this.still) === slot(before)) return null
    const t = performance.now(), event = this.settled(img)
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
    if (this.darts.length >= this.perTurn) {
      this.status = 'full'
      return null
    }
    const before = this.base
    if (!this.trusted && isRemoval(before, img, this.cal, this.offset, this.nets)) {
      // Het bord was niet leeg bij het kalibreren. Nu is het leger, dus ga daarvan uit.
      this.empty = this.base = img
      this.status = 'ready'
      return null
    }
    const dart = findInCrop(before, img, this.cal, this.offset, this.nets)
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
    return { kind: 'dart', dart, before, after: img }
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
    return { kind: 'unknown', before, after: img }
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
