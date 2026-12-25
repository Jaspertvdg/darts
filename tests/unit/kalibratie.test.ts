import { beforeAll, describe, expect, test } from 'vitest'
import { findBoard, measure } from '../../src/vision/board.ts'
import { calibrate, marginAt, scoreAt, SECTORS } from '../../src/vision/calibration.ts'
import { apply, type P2 } from '../../src/vision/math.ts'
import { canvas, dim, dist, jpeg, json, ready, type Meta } from './helpers.ts'

beforeAll(ready)

test('vakken en afstanden tot de rand', () => {
  const polar = (r: number, d: number): P2 => [r * Math.sin((d * Math.PI) / 180), -r * Math.cos((d * Math.PI) / 180)]
  expect([scoreAt([0, 0]), scoreAt([10, 0]), scoreAt([0, 200]), scoreAt([0, -103]), scoreAt([0, 166]), scoreAt([130, 0])]).toEqual(['BULL', '25', 'MISS', 'T20', 'D3', 'S6'])
  SECTORS.forEach((n, i) => {
    expect(scoreAt(polar(130, 18 * i))).toBe(`S${n}`)
    expect(scoreAt(polar(130, 18 * i + 8.9))).toBe(`S${n}`)
    expect(scoreAt(polar(130, 18 * i - 8.9))).toBe(`S${n}`)
  })
  expect(marginAt([0, -103])).toBeCloseTo(4)
})

describe.each<any>(json('tests/golden/kalibratie.json'))('leeg bord $id', (g) => {
  const load = async () => {
    const t: Meta = json(`tests/fixtures/kast/${g.id}.json`)
    return canvas(await jpeg(`tests/fixtures/kast/${g.id}-before.jpg`), t.size, t.box)
  }
  // Grootste afstand in mm op het bord tussen twee kalibraties.
  const gap = (c: { boardPoint(p: P2): P2 }, toImage: number[][]) => {
    let far = 0
    for (const r of [6, 50, 103, 166]) for (let a = 0; a < 6.28; a += 0.3) {
      const mm: P2 = [r * Math.sin(a), -r * Math.cos(a)]
      far = Math.max(far, dist(c.boardPoint(apply(toImage.flat(), ...mm)), mm))
    }
    return far
  }

  test('zelfde bord, meetwaarden en kalibratie als Python', async () => {
    const img = await load(), b = findBoard(img)!
    ;[b.cx, b.cy, b.major, b.minor, b.angle, b.score].forEach((v, i) => expect(v).toBeCloseTo(g.board[i], 2))
    const q = measure(img, b), w = g.measure
    expect(q.angle).toBeCloseTo(w.angle, 0)
    expect(q.pxPerMm).toBeCloseTo(w.px_per_mm, 1)
    expect(q.edgeMm).toBeCloseTo(w.edge_mm, 1)
    expect(q.evenness).toBeCloseTo(w.evenness, 1)
    expect([Math.round(q.brightness), q.insidePct]).toEqual([w.brightness, w.inside_pct])
    const c = calibrate(img)!, far = gap(c, g.to_image)
    console.log(`${g.id} fout app ${c.errorMm.toFixed(3)} python ${g.error_mm.toFixed(3)} mm, verschil op het bord ${far.toFixed(4)} mm`)
    expect(far).toBeLessThan(0.05)
    expect(c.errorMm).toBeCloseTo(g.error_mm, 2)
    c.radii.forEach((r, i) => expect(r).toBeCloseTo(g.radii[i], 1))
    c.view()!.camera.forEach((v, i) => expect(Math.abs(v - g.camera[i])).toBeLessThan(1))
  })

  test('half licht', async () => {
    const c = calibrate(dim(await load(), 50, 1))
    expect(c === null).toBe(g.dim === null)
    if (c) expect(gap(c, g.dim.to_image)).toBeLessThan(0.1)
  })
})
