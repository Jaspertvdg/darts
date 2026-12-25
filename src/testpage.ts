// Kale testpagina voor fase 1: camera, kalibratielijnen, herkende worpen en een diagnosebestand.
import './testpage.css'
import { Camera, WakeLock, type Size } from './camera.ts'
import type { ThrowInfo } from './protocol.ts'
import { judge, type Quality } from './vision/board.ts'
import { SECTORS } from './vision/calibration.ts'
import { Vision, type FrameInfo, type Setup } from './vision/client.ts'
import { isUnsure, type Dart } from './vision/darts.ts'
import { apply, type P2 } from './vision/math.ts'

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const video = el<HTMLVideoElement>('video'), lines = el<HTMLCanvasElement>('lines'), g = lines.getContext('2d')!
const camera = new Camera(video), vision = new Vision(video, () => camera.live), wake = new WakeLock()
const KEEP = 9 // zoveel worpen met foto's gaan mee in het diagnosebestand

interface Throw { id: number; at: string; turn: number; dart: Dart | null; ms: number; wrong: boolean; missed: boolean; before?: Blob; after?: Blob; cal: unknown }
let throws: Throw[] = [], turn = 1, quality: Quality | null = null, frame: FrameInfo | null = null, setup: Setup | null = null
const tally: Record<string, number> = {}
let count = 0, fps = 0, since = 0, slowest = 0, worst = 0
const born = performance.now(), log: string[] = []
const note = (text: string) => { log.push(`${((performance.now() - born) / 1000).toFixed(1)}s ${text}`); if (log.length > 400) log.shift() }

function say(text: string, bad = false) {
  const s = el('state')
  if (s.textContent !== text) { s.textContent = text; note(text) }
  s.classList.toggle('bad', bad)
}

// --- stem: iOS spreekt pas nadat er vanuit een tik gesproken is
let voice = false
function speak(text: string) {
  if (!voice || !('speechSynthesis' in window)) return
  speechSynthesis.cancel()
  const u = new SpeechSynthesisUtterance(text)
  u.lang = 'en-GB'
  const v = speechSynthesis.getVoices().find((x) => x.lang.replace('_', '-') === 'en-GB')
  if (v) u.voice = v
  speechSynthesis.speak(u)
}
const spoken = (field: string) => field === 'MISS' ? 'no score' : field === 'BULL' ? 'bullseye' : field === '25' ? 'twenty-five' : `${{ S: '', D: 'double ', T: 'treble ' }[field[0]]}${field.slice(1)}`
const shown = (field: string) => ({ MISS: '0', BULL: 'BULL', '25': '25' })[field] ?? (field[0] === 'S' ? field.slice(1) : field)

// --- tekenen: van werkpixels naar het scherm
function draw() {
  const { clientWidth: w, clientHeight: h } = lines, dpr = Math.min(2, devicePixelRatio || 1)
  if (lines.width !== Math.round(w * dpr) || lines.height !== Math.round(h * dpr)) { lines.width = Math.round(w * dpr); lines.height = Math.round(h * dpr) }
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.clearRect(0, 0, lines.width, lines.height)
  const cal = vision.cal
  if (!cal || !video.videoWidth) return
  const k = Math.min(w / video.videoWidth, h / video.videoHeight), left = (w - video.videoWidth * k) / 2, top = (h - video.videoHeight * k) / 2
  const place = ([x, y]: P2): P2 => [(left + (x / vision.scale) * k) * dpr, (top + (y / vision.scale) * k) * dpr]
  const at = (r: number, deg: number): P2 => place(apply(cal.toImage, r * Math.sin((deg * Math.PI) / 180), -r * Math.cos((deg * Math.PI) / 180)))
  const path = (pts: P2[]) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); g.stroke() }
  g.lineWidth = 1.25 * dpr
  g.strokeStyle = '#5CE1FF'
  for (const r of cal.radii) path(Array.from({ length: 121 }, (_, i) => at(r, i * 3)))
  for (let i = 0; i < 20; i++) path([at(cal.radii[1], i * 18 + 9), at(cal.radii[5], i * 18 + 9)])
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  SECTORS.forEach((n, i) => {
    g.font = `900 ${(i ? 13 : 20) * dpr}px system-ui`
    g.lineWidth = 4 * dpr
    g.strokeStyle = '#0E1428'
    g.fillStyle = i ? '#fff' : '#5CE1FF'
    const p = at(cal.radii[5] + 24, i * 18)
    g.strokeText(String(n), ...p)
    g.fillText(String(n), ...p)
  })
  for (const t of throws.filter((t) => t.turn === turn && t.dart)) {
    const tip = place(t.dart!.px), tail = place(t.dart!.tail)
    g.strokeStyle = '#fff'
    g.lineWidth = 2 * dpr
    path([tip, tail])
    g.beginPath(); g.arc(...tip, 7 * dpr, 0, 7); g.stroke()
    g.fillStyle = '#1F4BFF'
    g.beginPath(); g.arc(...tip, 3 * dpr, 0, 7); g.fill()
  }
}

function numbers() {
  const s = camera.settings, up = Math.floor((performance.now() - born) / 1000)
  const rows: [string, string][] = [
    ['Camerabeeld', video.videoWidth ? `${video.videoWidth}x${video.videoHeight}` : '-'],
    ['Lens', camera.track?.label || '-'],
    ['Detail', quality ? `${quality.pxPerMm.toFixed(2)} px/mm` : '-'],
    ['Fout van de kalibratie', vision.cal ? `${vision.cal.errorMm.toFixed(2)} mm` : '-'],
    ['Camera staat', vision.cal?.camera ? `${Math.abs(vision.cal.camera[0] / 10).toFixed(0)} cm ${vision.cal.camera[0] > 0 ? 'rechts' : 'links'}, ${Math.abs(vision.cal.camera[2] / 10).toFixed(0)} cm ervoor` : '-'],
    ['Ophelderen', frame ? `${frame.gain.toFixed(1)}x` : '-'],
    ['Verscherpen', frame ? (frame.blur ? `ja, ${frame.blur.toFixed(1)} px` : 'niet nodig') : '-'],
    ['Verschuiving', frame?.shiftMm != null ? `${frame.shiftMm.toFixed(1)} mm` : '-'],
    ['Beelden per seconde', fps ? fps.toFixed(1) : '-'],
    ['Rekentijd per beeld', frame ? `${frame.ms.toFixed(0)} ms (hoogste ${worst.toFixed(0)})` : '-'],
    ['Traagste worp', slowest ? `${(slowest / 1000).toFixed(2)} s` : '-'],
    ['Geheugen herkenning', frame ? `${(frame.heap / 1e6).toFixed(0)} MB` : '-'],
    ['Scherm blijft aan', wake.on ? 'ja' : `nee${wake.problem ? `: ${wake.problem}` : ''}`],
    ['Geopend als app', matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone ? 'ja' : 'nee, in de browser'],
    ['Loopt al', `${Math.floor(up / 60)}:${String(up % 60).padStart(2, '0')}`],
    ['Versie', __VERSION__],
    ['Worpen', `${throws.filter((t) => !t.missed).length}, ${throws.filter((t) => t.wrong).length} fout, ${throws.filter((t) => t.missed).length} gemist`],
  ]
  if (s?.frameRate) rows.splice(1, 0, ['Camera levert', `${Math.round(s.frameRate)} beelden/s`])
  el('numbers').replaceChildren(...rows.flatMap(([k, v]) => { const a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = k; b.textContent = v; return [a, b] }))
}

function checks(q: Quality | null) {
  el('checks').replaceChildren(...(q ? judge(q) : []).map((v) => {
    const li = document.createElement('li'), name = document.createElement('span')
    li.className = v.level
    name.textContent = `${v.name}: ${v.value.toFixed(v.value < 10 ? 2 : 0)} ${v.unit}`
    li.append(name)
    if (v.tip) { const tip = document.createElement('small'); tip.textContent = v.tip; li.append(tip) }
    return li
  }))
}

function list() {
  const mine = throws.filter((t) => t.turn === turn), last = mine.filter((t) => !t.missed).at(-1)
  el('score').hidden = !last
  if (last) {
    el('field').textContent = last.dart ? shown(last.dart.field) : '0'
    el('detail').textContent = last.dart
      ? `zekerheid ${Math.round(last.dart.sure * 100)}%, ${last.dart.margin.toFixed(1)} mm van de rand, ${(last.ms / 1000).toFixed(2)} s`
      : `iets veranderd, maar geen pijl gevonden (${(last.ms / 1000).toFixed(2)} s)`
  }
  el('throws').replaceChildren(...mine.map((t) => {
    const li = document.createElement('li'), b = document.createElement('b'), info = document.createElement('small'), wrong = document.createElement('button')
    b.textContent = t.dart ? shown(t.dart.field) : '0'
    info.textContent = t.missed ? 'gemist, beeld bewaard' : !t.dart ? 'geen pijl gevonden' : isUnsure(t.dart) ? 'onzeker' : 'zeker'
    li.className = `${!t.dart || isUnsure(t.dart) ? 'unsure' : ''} ${t.wrong ? 'wrong' : ''}`
    wrong.textContent = t.wrong ? 'Toch goed' : 'Klopt niet'
    wrong.onclick = () => { t.wrong = !t.wrong; note(`worp ${t.id} ${t.wrong ? 'fout' : 'goed'}`); list(); numbers() }
    li.append(b, info)
    if (!t.missed) li.append(wrong)
    return li
  }))
}

vision.onError = (m) => say(m, true)
vision.onSetup = (s, q) => {
  setup = s
  quality = q
  checks(q)
  el<HTMLButtonElement>('start').disabled = !s
  if (s) say('Bord gevonden. Liggen de lijnen op de draden en staat de 20 goed?')
  else say(q ? 'Ik zie een bord, maar de lijnen passen niet. Haal de pijlen eruit en check scherpte en licht.' : 'Bord zoeken. Zorg dat het hele, lege bord in beeld is.', true)
  draw()
  numbers()
}
vision.onFrame = (f) => {
  frame = f
  count++
  const kind = f.state === 'running' ? f.status : f.state
  tally[kind] = (tally[kind] ?? 0) + 1
  worst = Math.max(worst, f.ms)
  const now = performance.now()
  if (now - since > 2000) { fps = (count * 1000) / (now - since); count = 0; since = now; numbers() }
  if (f.cleared !== null) { note(`bord leeg na ${f.cleared} pijlen`); turn++; list() }
  if (f.state === 'arming') say('Even stil. Haal alle pijlen eruit en raak de telefoon niet aan.')
  else if (f.state === 'lost') say('Bord kwijt. Kalibreer opnieuw.', true)
  else if (f.state === 'shifted') say(`Telefoon of bord is verschoven (${f.shiftMm?.toFixed(1)} mm). Kalibreer opnieuw.`, true)
  else if (f.state === 'hidden') say('Er staat iets voor het bord.', true)
  else if (f.status === 'ready' && throws.filter((t) => t.turn === turn && t.dart).length >= 3) say('Drie pijlen. Haal ze eruit.')
  else say({ ready: 'Gooi maar', moving: 'Beweging', blocked: 'Er staat iets voor het bord', removing: 'Haal de pijlen eruit', full: 'Drie pijlen. Haal ze eruit.', unsure: 'Ik kijk nog even' }[f.status])
  if (f.cal || f.cleared !== null) draw()
}
vision.onThrow = ({ dart, missed, before, after }: ThrowInfo, ms) => {
  slowest = Math.max(slowest, ms)
  throws.push({ id: throws.length + 1, at: new Date().toISOString(), turn, dart, ms, wrong: false, missed, before, after, cal: vision.cal })
  // Bewaar alleen van de laatste worpen de foto's; van foute worpen blijven ze langer staan.
  const full = throws.filter((t) => t.before)
  if (full.length > KEEP) { const old = full.find((t) => !t.wrong && !t.missed) ?? full[0]; old.before = old.after = undefined }
  note(missed ? 'gemiste pijl gemeld' : `worp ${dart ? dart.field : 'onbekend'} ${ms.toFixed(0)} ms`)
  if (!missed) speak(dart ? spoken(dart.field) : 'no score')
  list()
  draw()
  numbers()
}

async function openCamera() {
  say('Camera starten')
  try {
    await camera.open()
  } catch (e) {
    const name = e instanceof DOMException ? e.name : ''
    say(name === 'NotAllowedError' ? 'Geen toegang tot de camera. Sluit de app, open hem opnieuw en kies Sta toe.' : `Camera lukt niet: ${e instanceof Error ? e.message : e}`, true)
    el('open').hidden = false
    return
  }
  note(`camera ${camera.track?.label} ${JSON.stringify(camera.settings)}`)
  void wake.hold()
  el('intro').hidden = el('open').hidden = true
  for (const id of ['start', 'turn', 'voice', 'share', 'options']) el(id).hidden = false
  const lens = el<HTMLSelectElement>('lens'), all = await camera.lenses()
  lens.replaceChildren(...all.map((l) => new Option(l.label, l.id, false, l.id === camera.settings?.deviceId)))
  el('torch').hidden = !camera.hasTorch
  const z = (camera.capabilities as { zoom?: { min: number; max: number } } | null)?.zoom
  el('zoomRow').hidden = !z
  if (z) {
    const input = el<HTMLInputElement>('zoom')
    input.min = String(z.min); input.max = String(Math.min(4, z.max)); input.value = String((camera.settings as { zoom?: number }).zoom ?? 1)
    el('zoomValue').textContent = `${input.value}x`
  }
  calibrating()
}

function calibrating() {
  el('start').hidden = el('turn').hidden = el('options').hidden = false
  el('again').hidden = el('missed').hidden = true
  el('torch').hidden = !camera.hasTorch
  el('checks').hidden = false
  setup = null
  frame = null
  el<HTMLButtonElement>('start').disabled = true
  say('Bord zoeken. Zorg dat het hele, lege bord in beeld is.')
  vision.setup()
}

el('open').onclick = () => void openCamera()
el('start').onclick = () => {
  if (!setup) return
  turn = (throws.at(-1)?.turn ?? 0) + 1
  el('start').hidden = el('turn').hidden = el('options').hidden = el('checks').hidden = true
  el('again').hidden = el('missed').hidden = false
  el('torch').hidden = true
  since = performance.now()
  count = worst = 0
  note(`start ${JSON.stringify(quality)}`)
  vision.count()
  list()
  void wake.hold()
}
el('again').onclick = calibrating
el('missed').onclick = () => vision.missed()
let torch = false
el('torch').onclick = () => {
  camera.torch(!torch).then(() => {
    torch = !torch
    el('torch').textContent = torch ? 'Lamp uit' : 'Lamp aan'
    el('torch').setAttribute('aria-pressed', String(torch))
    note(`lamp ${torch ? 'aan' : 'uit'}`)
  }).catch((e) => say(`Lamp lukt niet: ${e.message}`, true))
}
// Twee vakken tegelijk, want de kleuren bepalen al welke vakken rood of groen zijn.
el('turn').onclick = () => { vision.turn = (vision.turn + 2) % 20; note(`cijfers ${vision.turn} vakken gedraaid`) }
el('voice').onclick = () => {
  voice = !voice
  el('voice').setAttribute('aria-pressed', String(voice))
  el('voice').textContent = voice ? 'Stem uit' : 'Stem aan'
  speak('One hundred and eighty')
}
const reopen = async () => { vision.stop(); await openCamera() }
el<HTMLSelectElement>('size').onchange = (e) => { camera.size = (e.target as HTMLSelectElement).value as Size; void reopen() }
el<HTMLSelectElement>('lens').onchange = (e) => { const s = e.target as HTMLSelectElement; camera.lens = { id: s.value, label: s.selectedOptions[0].text }; void reopen() }
el<HTMLInputElement>('zoom').onchange = (e) => {
  const v = Number((e.target as HTMLInputElement).value)
  el('zoomValue').textContent = `${v}x`
  camera.zoom(v).catch((x) => say(`Zoom lukt niet: ${x.message}`, true))
}

// --- terug na vergrendelen of een andere app
let reviving = false
async function revive(why: string) {
  if (reviving || document.hidden || !camera.stream) return
  reviving = true
  say('Camera herstellen', true)
  note(`camera herstellen: ${why}`)
  try {
    const size = [video.videoWidth, video.videoHeight].join()
    await camera.open()
    if (torch) await camera.torch(true).catch(() => {})
    say('Camera is terug')
    if ([video.videoWidth, video.videoHeight].join() !== size) calibrating()
    else vision.wake()
  } catch (e) {
    say(`Camera komt niet terug: ${e instanceof Error ? e.message : e}`, true)
    el('open').hidden = false
  } finally {
    reviving = false
  }
}
camera.onLost = (why) => void revive(why)
document.addEventListener('visibilitychange', () => {
  note(document.hidden ? 'app naar achtergrond' : 'app terug')
  if (document.hidden || !camera.stream) return
  void wake.hold()
  void video.play().catch(() => {})
  // iOS geeft de camera soms vanzelf terug; wacht daar kort op.
  setTimeout(() => (camera.live ? vision.wake() : void revive('geen beeld na terugkeer')), 1200)
})
// Vangnet: is de camera gestopt of staat het beeld stil zonder melding, start hem dan opnieuw. De klok van de video
// alleen zegt te weinig, want die loopt soms door op zwart beeld.
let lastTime = -1, stuck = 0
setInterval(() => {
  if (document.hidden || !camera.stream) return
  stuck = !camera.live || video.currentTime === lastTime ? stuck + 1 : 0
  lastTime = video.currentTime
  if (stuck >= 2) { stuck = 0; void revive(camera.live ? 'beeld staat stil' : 'camera geeft geen beeld') }
  numbers()
}, 2000)
addEventListener('resize', draw)
let shape = ''
video.addEventListener('resize', () => {
  if (!video.videoWidth) return
  const size = `${video.videoWidth}x${video.videoHeight}`, same = size === shape
  shape = size
  if (same || vision.mode === 'off' || !vision.cal) return
  // Gekanteld of ander formaat: de oude kalibratie geldt niet meer.
  calibrating()
})

// --- diagnosebestand
const text = (b: Blob) => new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.readAsDataURL(b) })
async function diagnosis(): Promise<File> {
  const shot = video.videoWidth ? await vision.snapshot() : null
  const data = {
    version: __VERSION__, made: new Date().toISOString(), agent: navigator.userAgent, screen: [innerWidth, innerHeight, devicePixelRatio],
    camera: { label: camera.track?.label, settings: camera.settings, capabilities: camera.capabilities, lenses: (await camera.lenses()).map((l) => l.label), wanted: camera.size },
    scale: vision.scale, turn: vision.turn, cal: vision.cal, quality, frame, tally, torch, fps, worst, slowest, loadMs: vision.loadMs, wake: wake.on || wake.problem, log,
    throws: await Promise.all(throws.map(async (t) => ({ ...t, before: t.before && (await text(t.before)), after: t.after && (await text(t.after)) }))),
    view: shot && (await text(shot)),
  }
  return new File([JSON.stringify(data)], `darts-diagnose-${data.made.slice(0, 16).replace(/[:T]/g, '-')}.json`, { type: 'application/json' })
}
let ready: File | null = null
el('share').onclick = async () => {
  const b = el('share')
  if (!ready) {
    b.textContent = 'Bestand maken'
    ready = await diagnosis()
    b.textContent = `Delen (${(ready.size / 1e6).toFixed(1)} MB)`
    // iOS staat delen alleen toe vlak na een tik, en het maken duurt soms te lang. Vraag dan om nog een tik.
    if (navigator.userActivation && !navigator.userActivation.isActive) return
  }
  const file = ready
  ready = null
  b.textContent = 'Diagnosebestand delen'
  try {
    if (!navigator.canShare?.({ files: [file] })) throw new Error('delen kan niet')
    await navigator.share({ files: [file] })
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(file)
    a.download = file.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
  }
}

numbers()
