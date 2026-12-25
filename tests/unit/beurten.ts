// Speelt hele beurten beeld voor beeld af en vergelijkt elke gebeurtenis met de Python-versie.
import { beforeAll, expect, test } from 'vitest'
import { calibrate } from '../../src/vision/calibration.ts'
import { crop, type Img } from '../../src/vision/cv.ts'
import { Tracker } from '../../src/vision/tracker.ts'
import { canvas, dist, jpeg, json, nets, noise, ready } from './helpers.ts'

/** `retry` test de tweede poging van de app: die mag uit handen, muur en schaduwen geen pijlen verzinnen. */
export function play(retry: boolean, ...names: string[]) {
  beforeAll(ready)
  const meta = json('tests/fixtures/beurten/154516.json')
  const scene = async (n: string) => canvas(await jpeg(/^\d$/.test(n) ? `tests/fixtures/beurten/154516-${n}.jpg` : `tests/golden/scenes/${n}.jpg`), meta.size, meta.box)

  test.each<any>(json('tests/golden/beurten.json').filter((g: any) => names.includes(g.name)))(`$name${retry ? ', tweede poging aan' : ''}`, async (g) => {
    const cal = calibrate(await scene('0'))!, first = await scene(g.steps[0].scene), t = new Tracker(cal, crop(first, g.box), nets, { retry })
    expect(t.box).toEqual(g.box)
    const size = t.empty.data.length, pats = [0, 1, 2, 3].map((s) => noise(size, s).map((v) => Math.floor(v / 3)))
    let n = 0
    for (const step of g.steps) {
      const base = crop(await scene(step.scene), g.box)
      const frames = pats.map((p): Img => ({ ...base, data: base.data.map((v, i) => Math.min(255, Math.max(0, v + p[i]))) }))
      const seen: unknown[] = []
      for (let i = 0; i < step.count; i++) {
        const e = t.update(frames[n % 4], (n * 1000) / 30)
        n++
        if (!e) continue
        const want = step.events[seen.length]
        seen.push([n, e.kind, e.kind === 'dart' ? e.dart.field : e.kind === 'cleared' ? e.count : null])
        if (e.kind === 'dart' && want?.[3]) expect(dist(e.dart.mm, want[3])).toBeLessThan(0.15) // Python rondt af op 0,1 mm
      }
      if (retry) {
        const darts = (list: any[]) => list.filter((e) => e[1] === 'dart').map((e) => e[2])
        expect(darts(seen), step.scene).toEqual(darts(step.events))
        continue
      }
      if (g.name === 'stuiter') {
        // Een met opzet verschoven cijferring is een grensgeval: of de tweede verschuiving als stuiter telt, hangt af van
        // het laatste afrondingscijfer, ook in Python zelf. Eis dus alleen dat pijl en leeg bord daarna kloppen.
        const kinds = (list: any[]) => list.map((e) => e.slice(1, 3)).filter((e) => e[0] !== 'unknown')
        expect(kinds(seen)).toEqual(kinds(step.events))
        continue
      }
      expect({ scene: step.scene, events: seen, status: t.status }).toEqual({ scene: step.scene, events: step.events.map((e: unknown[]) => e.slice(0, 3)), status: step.status })
    }
  }, 60000)
}
