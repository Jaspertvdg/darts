// Vergelijkt elke stap van de herkenning met wat de Python-versie op dezelfde foto's uitrekende.
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { phaseCorrelate, shrink, toGray, type Field, type Gray } from '../../src/vision/cv.ts'
import { difference, findInCrop, isRemoval, locateAxes, region, unexplained } from '../../src/vision/darts.ts'
import { findTip } from '../../src/vision/tip-net.ts'
import { calOf, dist, json, nets, pair, ready, type Meta } from './helpers.ts'

const sum = (f: Field) => f.data.reduce((a, b) => a + b, 0)
export function worpen(from: number) {
const golden = json('tests/golden/worpen.json').slice(from, from + 6), rows: string[] = []
beforeAll(ready)
afterAll(() => console.log(['worp                     python  app     verschil', ...rows.sort()].join('\n')))

describe.each<any>(golden)('worp $id', (g) => {
  const t: Meta = json(`tests/fixtures/kast/${g.id}.json`), cal = calOf(t), off: [number, number] = [t.box[0], t.box[1]]

  test('zelfde vak en punt binnen 1 mm van Python', async () => {
    const [b, a] = await pair(g.id), d = findInCrop(b, a, cal, off, nets), want = g.variants.origineel
    rows.push(`${g.id}  ${want.field.padEnd(6)}  ${(d?.field ?? '-').padEnd(6)}  ${d ? dist(d.mm, want.mm).toFixed(4) : '-'} mm`)
    expect(d?.field).toBe(want.field)
    expect(d?.field).toBe(t.guess)
    expect(dist(d!.mm, want.mm)).toBeLessThan(0.05) // de eis is 1 mm
    expect(d!.sure).toBeCloseTo(want.sure, 2)
    expect(d!.lean).toBeCloseTo(want.lean, 0)
  })

  test('zelfde tussenstappen', async () => {
    const [b, a] = await pair(g.id)
    expect([b, a].map((i) => createHash('sha1').update(i.data).digest('hex'))).toEqual(g.sha)
    expect(region(cal)).toEqual(g.region)
    const { sharp, axes, free } = locateAxes(b, a, cal, off), found = [...axes()]
    free()
    expect(sum(sharp) / g.trace.sharp_sum).toBeCloseTo(1, 4)
    expect(found.length).toBe(g.trace.axes.length)
    found.forEach((c, i) => {
      const w = g.trace.axes[i], tip = findTip(b, a, w.start, w.dir, nets)
      // De eerste kandidaat bepaalt vrijwel altijd de uitslag. Bij de reserves telt soms het laatste afrondingscijfer.
      expect(dist(c.start, w.start)).toBeLessThan(i ? 0.5 : 0.01)
      expect(dist(c.dir, w.dir)).toBeLessThan(0.001)
      // Het netwerk zelf, op precies dezelfde lijn.
      expect(dist(tip.px, w.tip)).toBeLessThan(0.01)
      expect(tip.sure).toBeCloseTo(w.sure, 3)
      expect(tip.spread).toBeCloseTo(w.spread, 2)
    })
    const [sb, sa] = [shrink(b, 3), shrink(a, 3)]
    expect(sum(difference(sb, sa)) / g.difference_sum).toBeCloseTo(1, 4)
    expect(sum(unexplained(sb, sa)) / g.unexplained_sum).toBeCloseTo(1, 3)
    const f = (i: Gray): Field => ({ ...i, data: Float32Array.from(i.data) }), shift = phaseCorrelate(f(toGray(sb)), f(toGray(sa)))
    expect(dist(shift, g.shift)).toBeLessThan(0.005)
  })

  test('weghalen wordt herkend', async () => {
    const [b, a] = await pair(g.id)
    expect(isRemoval(b, a, cal, off, nets)).toBe(g.swap)
    expect(isRemoval(a, b, cal, off, nets)).toBe(g.swapped)
  })
})
}
