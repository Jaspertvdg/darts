// Verbindt de onderdelen van de herkenning: bord zoeken, kalibreren, wachten tot alles stilstaat,
// pijlen volgen, en tussendoor controleren of licht en opstelling nog kloppen.
import { findBoard, measure, type Board, type Quality } from './board.ts'
import { calibrate, recalibrate, type Calibration } from './calibration.ts'
import { phaseCorrelate, shrink, toGray, type Box, type Field, type Img } from './cv.ts'
import { region } from './darts.ts'
import { blurOf, brighten, fromRgba, gainFor, lightAt, measureLight, type Light } from './light.ts'
import type { P2 } from './math.ts'
import type { Net } from './tip-net.ts'
import { Stillness, Tracker, type Options, type Status, type TrackerEvent } from './tracker.ts'

/** Halve lange as van de dubbelring in werkpixels. Op deze maat zijn netwerk en drempels afgesteld. */
export const WORK_MAJOR = 367
/** Vanaf deze verschuiving op het bord vraagt de app om opnieuw te kalibreren. */
export const SHIFT_MM = 1.5
const CHECK_EVERY = 10_000 // ms tussen controles van licht en opstelling
const BLOCKED_FOR = 180 // zo lang (1/30 s) moet iets stil voor het bord staan voordat we de opstelling controleren

export interface Found { board: Board; quality: Quality }

export type State =
  | 'setup' // nog niet gestart
  | 'arming' // gestart, wacht tot het beeld stilstaat
  | 'running'
  | 'lost' // bord niet terug te vinden
  | 'shifted' // telefoon of bord is verschoven
  | 'hidden' // er staat iets voor het bord

export interface Report {
  state: State
  status: Status
  event: TrackerEvent | null
  shiftMm: number | null // laatst gemeten verschuiving
  gain: number // versterking in het midden van het beeld
  blur: number // teruggehaalde onscherpte, sigma in werkpixels
  calibration: Calibration | null
}

export class Engine {
  state: State = 'setup'
  cal: Calibration | null = null
  box: Box = [0, 0, 0, 0]
  private light: Light | null = null
  private gain: Uint16Array | null = null
  private still: Stillness
  private tracker: Tracker | null = null
  private shift: number | null = null
  private checked = 0
  private options: Partial<Options>
  private blur = 0
  private last: Img | null = null

  constructor(private nets: Net[], options: Partial<Options> = {}) {
    this.options = { stillFrames: 8, average: 4, retry: true, ...options }
    this.still = new Stillness(4)
  }

  /** Zoekt het bord in een willekeurig beeld. Voor een donker beeld wordt het opnieuw geprobeerd met meer licht. */
  look(img: Img): Found | null {
    for (const gain of [1, 2, 3.5]) {
      const board = findBoard(gain === 1 ? img : flat(img, gain))
      if (board) return { board, quality: measure(img, board) }
    }
    return null
  }

  /**
   * Kalibreert op een beeld in werkpixels. `turn` draait de cijfers, in vakken. Is `img` een uitsnede, dan
   * geven `at` en `size` de plek en de maat van het volledige beeld.
   */
  calibrate(img: Img, turn = 0, at: P2 = [0, 0], size: P2 = [img.w, img.h]): Calibration | null {
    let cal: Calibration | null = null
    for (const gain of [1, 2, 3.5]) if ((cal = calibrate(gain === 1 ? img : flat(img, gain)))) break
    this.state = 'setup'
    this.tracker = null
    this.cal = cal && (turn ? cal.rotated(turn) : cal).movedBy(-at[0], -at[1], size)
    if (this.cal) this.box = region(this.cal)
    return this.cal
  }

  /** Begin met tellen. Het bord moet leeg zijn; de eerste stilstaande beelden worden de vergelijking. */
  start() {
    this.state = 'arming'
    this.tracker = null
    this.gain = this.light = null
    this.shift = null
    this.still = new Stillness(4)
  }

  /** Na een onderbreking, zoals een vergrendelde telefoon: controleer de opstelling zodra het kan. */
  wake() { this.checked = -Infinity }

  /** Eén beeld: de uitsnede `box` in werkpixels. */
  frame(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number, now: number): Report {
    const img = fromRgba(rgba, w, h, this.gain)
    let event: TrackerEvent | null = null
    this.last = img
    if (this.state === 'arming') this.arm(img, now)
    else if (this.tracker) {
      const t = this.tracker
      event = t.update(img, now)
      if (event && event.kind !== 'cleared') this.bumped(event.before, event.after)
      if (now - this.checked > CHECK_EVERY || event?.kind === 'cleared') {
        if (t.idle) this.maintain(t.image(), now)
        else if (t.status === 'blocked' && t.still > BLOCKED_FOR) this.recheck(t.image(), now, 'hidden')
      }
      // Wat ervoor stond is weer weg.
      if (this.state === 'hidden' && t.status !== 'blocked' && t.status !== 'moving') this.state = 'running'
    }
    return {
      state: this.state, status: this.tracker?.status ?? 'moving', event, shiftMm: this.shift,
      gain: this.gain ? this.gain[(h >> 1) * w + (w >> 1)] / 256 : 1, calibration: this.cal, blur: this.blur,
    }
  }

  /** Waarmee de herkenning nu vergelijkt en wat hij nu ziet. Voor een gemiste pijl in het diagnosebestand. */
  pair(): { before: Img; after: Img } | null {
    const before = this.tracker?.reference
    if (!before || !this.last) return null
    return { before, after: this.tracker!.still ? this.tracker!.image() : this.last }
  }

  private follow(empty: Img) { this.tracker = new Tracker(this.cal!, empty, this.nets, { ...this.options, blur: this.blur }, this.box) }

  private blurIn(img: Img): number {
    const b = findBoard(img)
    return b ? blurOf(measure(img, b).edgeMm) : this.blur
  }

  private local(): Calibration {
    const [x0, y0, x1, y1] = this.box
    return this.cal!.movedBy(x0, y0, [x1 - x0, y1 - y0])
  }

  /** Na de tik op Start: wacht tot de telefoon uitgetrild is en stel de kalibratie dan nog eens bij. */
  private arm(img: Img, now: number) {
    if (!this.still.update(img, now) || this.still.still < 15) return
    const raw = this.still.image(), local = this.local(), size = this.cal!.size
    const bright = brighten(raw, gainFor(measureLight(raw, local, [0, 0]), raw.w, raw.h)), better = recalibrate(bright, local)
    this.checked = now
    if (!better) { this.state = 'lost'; return }
    const [x0, y0] = this.box
    this.cal = better.movedBy(-x0, -y0, size)
    this.light = measureLight(raw, better, [0, 0])
    this.gain = gainFor(this.light, raw.w, raw.h)
    const empty = brighten(raw, this.gain)
    this.blur = this.blurIn(empty)
    this.follow(empty)
    this.state = 'running'
    this.shift = 0
  }

  /** Bij een leeg, stil bord: is het licht veranderd, of is er iets verschoven? */
  private maintain(img: Img, now: number) {
    this.recheck(img, now, 'lost')
    if (this.state !== 'running') return
    const l = measureLight(img, this.local(), [0, 0]), mid = lightAt(l, img.w / 2, img.h / 2), old = this.gain![(img.h >> 1) * img.w + (img.w >> 1)] / 256
    const want = Math.min(4, Math.max(1, (old * 205) / mid))
    if (want / old > 0.87 && want / old < 1.15) {
      // Scherptestelling en ruisonderdrukking van de telefoon veranderen ook.
      const blur = this.blurIn(img)
      if (Math.abs(blur - this.blur) > 0.5) { this.blur = blur; this.follow(img) }
      return
    }
    // Het beeld was al opgehelderd: tel de oude versterking bij de nieuwe op.
    this.light = [this.light![0] + l[0] - Math.log(205), this.light![1] + l[1], this.light![2] + l[2]]
    const next = gainFor(this.light, img.w, img.h), step = next.map((g, i) => Math.min(65535, Math.round((g * 256) / this.gain![i])))
    this.gain = next
    const empty = brighten(img, step)
    this.blur = this.blurIn(empty)
    this.follow(empty)
  }

  private recheck(img: Img, now: number, otherwise: State) {
    this.checked = now
    const local = this.local(), seen = recalibrate(img, local) ?? calibrate(img)
    if (!seen) { this.state = otherwise; return }
    this.shift = local.distanceTo(seen)
    this.state = this.shift > SHIFT_MM ? 'shifted' : 'running'
  }

  /** Schoof het hele beeld op tijdens deze worp, dan is de telefoon of het bord geraakt. */
  private bumped(before: Img, after: Img) {
    const f = (i: Img): Field => { const g = toGray(shrink(i, 3)); return { ...g, data: Float32Array.from(g.data) } }
    const [dx, dy] = phaseCorrelate(f(before), f(after)), local = this.local()
    const mid: P2 = local.imagePoint([0, 0]), p = local.boardPoint([mid[0] + 3 * dx, mid[1] + 3 * dy]), mm = Math.hypot(...p)
    if (mm > SHIFT_MM && mm < 60) { this.shift = mm; this.state = 'shifted' }
  }
}

function flat(img: Img, gain: number): Img {
  return brighten(img, new Uint16Array(img.w * img.h).fill(256 * gain))
}
