// Speelt alle 8 voorbeeldbeurten door de volledige herkenning van de app: kalibreren, starten, tellen en leeghalen,
// met ongeveer 12 beelden per seconde zoals op een telefoon.
import { beforeAll, expect, test } from 'vitest'
import { crop, cv, scope, toMat, type Img } from '../../src/vision/cv.ts'
import { Engine } from '../../src/vision/engine.ts'
import { toRgba } from '../../src/vision/light.ts'
import { canvas, dist, jpeg, json, nets, ready, type Meta } from './helpers.ts'

export type Light = { percent: number; shade?: boolean; noise: number; blur?: number; contrast?: number }

/** Echte sensorruis is bij elk beeld anders; een vaste reeks houdt de test herhaalbaar. */
export function shoot(img: Img, { percent, shade, noise }: Light, seed: number): Img {
  let s = (seed * 2654435761) >>> 0
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 24) / 256
  const data = new Uint8Array(img.data.length), bell = Array.from({ length: 4096 }, () => (next() + next() + next() + next() + next() + next() - 3) * 1.414)
  for (let i = 0; i < data.length; i++) {
    const x = ((i / 3) | 0) % img.w, f = (percent / 100) * (shade ? 0.35 + (0.65 * x) / img.w : 1)
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    data[i] = Math.min(255, Math.max(0, Math.round(img.data[i] * f + noise * bell[s >>> 20])))
  }
  return { ...img, data }
}

/** Zachter beeld, zoals een telefoon in het donker maakt, en pijlen die minder afsteken. */
function soften(frames: Img[], { blur, contrast }: Light): Img[] {
  if (contrast) frames = frames.map((f) => ({ ...f, data: f.data.map((v, i) => Math.round(frames[0].data[i] + contrast * (v - frames[0].data[i]))) }))
  if (blur) frames = frames.map((f) => scope((k) => { const out = k(new cv.Mat()); cv.GaussianBlur(toMat(k, f, 3), out, new cv.Size(0, 0), blur); return { ...f, data: new Uint8Array(out.data) } }))
  return frames
}

export async function turnFrames(first: string): Promise<{ metas: Meta[]; frames: Img[] }> {
  const ids = json('tests/golden/worpen.json').map((g: any) => g.id) as string[], at = ids.indexOf(first)
  const metas = ids.slice(at, at + 3).map((id) => json(`tests/fixtures/kast/${id}.json`) as Meta)
  const load = async (id: string, k: string) => canvas(await jpeg(`tests/fixtures/kast/${id}-${k}.jpg`), metas[0].size, metas[0].box)
  return { metas, frames: [await load(metas[0].id, 'before'), ...(await Promise.all(metas.map((m) => load(m.id, 'after'))))] }
}
export const FIRSTS = (json('tests/golden/worpen.json').map((g: any) => g.id) as string[]).filter((_, i) => i % 3 === 0)

export class Player {
  now = 0
  seed = 1
  constructor(readonly engine: Engine, readonly light: Light) {}
  show(img: Img, n: number) {
    const [x0, y0, x1, y1] = this.engine.box, part = crop(img, [x0, y0, x1, y1]), seen = []
    // Vier ruisbeelden om de beurt, dat scheelt rekentijd in de test.
    const shots = [0, 1, 2, 3].map(() => toRgba(shoot(part, this.light, this.seed++)))
    for (let i = 0; i < n; i++) {
      this.now += i % 3 ? 80 : 95
      const r = this.engine.frame(shots[i % 4], part.w, part.h, this.now)
      if (r.event) seen.push(r.event)
    }
    return seen
  }
}

/** `mm`: zover mag de punt van de voorbeeldfoto afliggen. In zacht beeld is de punt zelf vager; daar telt vooral het vak. */
export function engine(name: string, light: Light, half: 0 | 1, atLeast: number, mm = 1.5) {
  beforeAll(ready)
  test(`hele app, ${name}, deel ${half + 1}`, async () => {
    let good = 0
    const wrong: string[] = []
    for (const first of FIRSTS.filter((_, i) => i % 2 === half)) {
      const { metas, frames: sharp } = await turnFrames(first), frames = soften(sharp, light), e = new Engine(nets), p = new Player(e, light)
      expect(e.calibrate(shoot(frames[0], light, 99)), first).not.toBeNull()
      e.start()
      p.show(frames[0], 10)
      expect(e.state, first).toBe('running')
      for (let i = 0; i < 3; i++) {
        const events = p.show(frames[i + 1], 9), hit = events.find((v) => v.kind === 'dart')
        if (events.length === 1 && hit?.kind === 'dart' && hit.dart.field === metas[i].guess && dist(hit.dart.mm, metas[i].mm) < mm) good++
        else wrong.push(`${metas[i].id} ${metas[i].guess}: ${events.map((v) => (v.kind === 'dart' ? `${v.dart.field} ${dist(v.dart.mm, metas[i].mm).toFixed(1)} mm` : v.kind)).join(',') || 'niets'}`)
      }
      const done = p.show(frames[0], 25)
      if (!done.some((v) => v.kind === 'cleared')) wrong.push(`${first} niet leeg`)
    }
    console.log(`${name} deel ${half + 1}: ${good}/12 worpen goed ${wrong.join('; ')}`)
    expect(good).toBeGreaterThanOrEqual(atLeast)
    expect(wrong.filter((w) => w.endsWith('leeg'))).toEqual([])
  }, 240000)
}
