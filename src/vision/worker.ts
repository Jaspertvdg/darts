/// <reference lib="webworker" />
import type { CalInfo, FromWorker, ToWorker } from '../protocol.ts'
import type { Calibration } from './calibration.ts'
import { heapBytes, loadCv, type Img } from './cv.ts'
import { Engine } from './engine.ts'
import { fromRgba, toRgba } from './light.ts'
import { readNets } from './tip-net.ts'

const scopeSelf = self as unknown as DedicatedWorkerGlobalScope
const post = (m: FromWorker, move: Transferable[] = []) => scopeSelf.postMessage(m, move)
let engine: Engine | null = null
let sent: Calibration | null = null

async function get(url: string): Promise<Response> {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`Laden mislukt (${r.status}): ${url}`)
  return r
}

function info(e: Engine): CalInfo | null {
  const c = e.cal
  return c && { toImage: c.toImage, radii: c.radii, size: c.size, errorMm: c.errorMm, box: e.box, camera: c.view()?.camera ?? null }
}

async function jpeg(img: Img): Promise<Blob> {
  const canvas = new OffscreenCanvas(img.w, img.h)
  canvas.getContext('2d')!.putImageData(new ImageData(toRgba(img), img.w, img.h), 0, 0)
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
  canvas.width = canvas.height = 0 // Safari geeft canvasgeheugen anders pas laat vrij
  return blob
}

async function handle(m: ToWorker) {
  const t = performance.now()
  if (m.type === 'init') {
    const [js, wasm, net] = await Promise.all([
      get(`${m.base}opencv/opencv.js`).then((r) => r.text()),
      get(`${m.base}opencv/opencv.wasm`).then((r) => r.arrayBuffer()),
      get(`${m.base}tip-net.bin`).then((r) => r.arrayBuffer()),
    ])
    await loadCv(js, new Uint8Array(wasm))
    engine = new Engine(readNets(net))
    return post({ type: 'ready', ms: performance.now() - t })
  }
  const e = engine
  if (!e) throw new Error('De herkenning is nog niet geladen')
  if (m.type === 'start') return e.start()
  if (m.type === 'wake') return e.wake()
  if (m.type === 'missed') {
    const p = e.pair()
    if (p) post({ type: 'throw', info: { dart: null, missed: true, before: await jpeg(p.before), after: await jpeg(p.after) }, ms: 0 })
    return
  }
  const rgba = new Uint8ClampedArray(m.buf, 0, m.w * m.h * 4)
  if (m.type === 'look') {
    const found = e.look(fromRgba(rgba, m.w, m.h, null))
    return post({ type: 'looked', buf: m.buf, board: found?.board ?? null, quality: found?.quality ?? null }, [m.buf])
  }
  if (m.type === 'calibrate') {
    const img = fromRgba(rgba, m.w, m.h, null), quality = e.look(img)?.quality ?? null
    const cal = quality && e.calibrate(img, m.turn, m.at, m.size)
    return post({ type: 'calibrated', buf: m.buf, cal: cal && info(e), quality, ms: performance.now() - t }, [m.buf])
  }
  const r = e.frame(rgba, m.w, m.h, m.now), ms = performance.now() - t
  const fresh = r.calibration !== sent
  sent = r.calibration
  post({
    type: 'frame', buf: m.buf, state: r.state, status: r.status, shiftMm: r.shiftMm, gain: r.gain, blur: r.blur, ms, heap: heapBytes(),
    cal: fresh ? info(e) : null, cleared: r.event?.kind === 'cleared' ? r.event.count : null,
  }, [m.buf])
  if (r.event && r.event.kind !== 'cleared') {
    const [before, after] = [await jpeg(r.event.before), await jpeg(r.event.after)]
    post({ type: 'throw', info: { dart: r.event.kind === 'dart' ? r.event.dart : null, missed: false, before, after }, ms })
  }
}

// Eén bericht tegelijk, op volgorde.
let queue = Promise.resolve()
scopeSelf.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  queue = queue.then(() => handle(data)).catch((e) => post({ type: 'error', message: e instanceof Error ? `${e.message}` : String(e) }))
}
