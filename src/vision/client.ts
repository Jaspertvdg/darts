// De kant van het scherm: haalt beelden uit de video, stuurt ze naar de worker en vertaalt de antwoorden.
import type { CalInfo, FromWorker, ThrowInfo, ToWorker } from '../protocol.ts'
import type { Quality } from './board.ts'
import type { P2 } from './math.ts'

const LOOK = 1280 // langste zijde bij het zoeken naar het bord
const WORK_MAJOR = 367 // gelijk aan engine.ts; hier los zodat het scherm geen herkenning hoeft te laden
const PAUSE = 70 // ms tussen beelden: ongeveer 12 per seconde, zuinig genoeg voor een hele avond

export interface Setup { cal: CalInfo; quality: Quality; scale: number }
export type FrameInfo = Extract<FromWorker, { type: 'frame' }>

export class Vision {
  /** Werkpixels per videopixel. */
  scale = 1
  cal: CalInfo | null = null
  /** Draaiing van de cijferring in vakken. */
  turn = 0
  mode: 'off' | 'setup' | 'count' = 'off'
  onSetup: (s: Setup | null, quality: Quality | null) => void = () => {}
  onFrame: (f: FrameInfo) => void = () => {}
  onThrow: (t: ThrowInfo, ms: number) => void = () => {}
  onError: (message: string) => void = () => {}
  loadMs = 0
  private worker: Worker
  private canvas = document.createElement('canvas')
  private g = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false })!
  private waiting: ((m: FromWorker) => void) | null = null
  private ready: Promise<void>
  private running = false

  /** `live` zegt of de camera echt beeld geeft; anders gaat er niets naar de herkenning. */
  constructor(private video: HTMLVideoElement, private live: () => boolean) {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    this.ready = new Promise((ok) => {
      this.worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (data.type === 'ready') { this.loadMs = data.ms; ok() }
        else if (data.type === 'throw') this.onThrow(data.info, data.ms)
        else {
          if (data.type === 'error') this.onError(data.message)
          const next = this.waiting
          this.waiting = null
          next?.(data)
        }
      }
    })
    this.worker.onerror = (e) => this.onError(e.message || 'De herkenning is gestopt.')
    this.send({ type: 'init', base: new URL('./', document.baseURI).href })
  }

  private send(m: ToWorker, move: Transferable[] = []) { this.worker.postMessage(m, move) }
  private ask(m: ToWorker, move: Transferable[]): Promise<FromWorker> {
    return new Promise((ok) => { this.waiting = ok; this.send(m, move) })
  }

  /** Knipt een stuk uit de video (in videopixels) en schaalt het naar w x h. */
  private grab(sx: number, sy: number, sw: number, sh: number, w: number, h: number) {
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h }
    this.g.imageSmoothingQuality = 'high'
    this.g.drawImage(this.video, sx, sy, sw, sh, 0, 0, w, h)
    const { buffer } = this.g.getImageData(0, 0, w, h).data
    return { buf: buffer as ArrayBuffer, w, h }
  }

  setup() { this.mode = 'setup'; this.cal = null; void this.loop() }
  count() { this.mode = 'count'; this.send({ type: 'start' }) }
  wake() { this.send({ type: 'wake' }) }
  /** Laat de worker bewaren wat hij nu ziet, voor het diagnosebestand. */
  missed() { this.send({ type: 'missed' }) }
  stop() { this.mode = 'off' }

  private async loop() {
    if (this.running) return
    this.running = true
    try {
      await this.ready
      while (this.mode !== 'off') {
        const from = performance.now()
        if (this.live() && this.video.readyState >= 2 && !document.hidden) {
          if (this.mode === 'setup') await this.look()
          else await this.track()
        }
        const rest = (this.mode === 'setup' ? 400 : PAUSE) - (performance.now() - from)
        await new Promise((ok) => setTimeout(ok, Math.max(8, rest)))
      }
    } catch (e) {
      this.onError(e instanceof Error ? e.message : String(e))
    } finally {
      this.running = false
    }
  }

  private async look() {
    const { videoWidth: vw, videoHeight: vh } = this.video, k = Math.min(1, LOOK / Math.max(vw, vh))
    const small = this.grab(0, 0, vw, vh, Math.round(vw * k), Math.round(vh * k))
    const seen = await this.ask({ type: 'look', ...small }, [small.buf])
    if (this.mode !== 'setup' || seen.type !== 'looked') return
    if (!seen.board) return this.onSetup(null, null)
    const b = seen.board, scale = Math.min(2, WORK_MAJOR / (b.major / k)), size: P2 = [Math.round(vw * scale), Math.round(vh * scale)]
    // Alleen het stuk rond het bord op volle werkmaat.
    const cx = (b.cx / k) * scale, cy = (b.cy / k) * scale, r = (b.major / k) * scale * 1.6
    const x0 = Math.max(0, Math.floor(cx - r)), y0 = Math.max(0, Math.floor(cy - r)), x1 = Math.min(size[0], Math.ceil(cx + r)), y1 = Math.min(size[1], Math.ceil(cy + r))
    const part = this.grab(x0 / scale, y0 / scale, (x1 - x0) / scale, (y1 - y0) / scale, x1 - x0, y1 - y0)
    const done = await this.ask({ type: 'calibrate', turn: this.turn, at: [x0, y0], size, ...part }, [part.buf])
    if (this.mode !== 'setup' || done.type !== 'calibrated') return
    const quality = done.quality && { ...done.quality, insidePct: seen.quality!.insidePct, pxPerMm: done.quality.pxPerMm / scale }
    this.scale = scale
    this.cal = done.cal
    this.onSetup(done.cal && quality && { cal: done.cal, quality, scale }, quality)
  }

  private async track() {
    if (!this.cal) return
    const [x0, y0, x1, y1] = this.cal.box, s = this.scale
    const part = this.grab(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s, x1 - x0, y1 - y0)
    const r = await this.ask({ type: 'frame', now: performance.now(), ...part }, [part.buf])
    if (this.mode !== 'count' || r.type !== 'frame') return
    if (r.cal) this.cal = r.cal
    this.onFrame(r)
  }

  /** Het volledige camerabeeld, voor het diagnosebestand. */
  snapshot(): Promise<Blob | null> {
    const c = document.createElement('canvas')
    c.width = this.video.videoWidth
    c.height = this.video.videoHeight
    c.getContext('2d')!.drawImage(this.video, 0, 0)
    return new Promise((ok) => c.toBlob((b) => { c.width = c.height = 0; ok(b) }, 'image/jpeg', 0.9))
  }
}
