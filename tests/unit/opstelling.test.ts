// Merkt de app dat de telefoon verschuift, dat iemand voor het bord staat en dat het licht verandert?
import { beforeAll, expect, test } from 'vitest'
import { cv, scope, toMat, type Img } from '../../src/vision/cv.ts'
import { Engine } from '../../src/vision/engine.ts'
import { FIRSTS, Player, turnFrames } from './engine.ts'
import { nets, ready } from './helpers.ts'

beforeAll(ready)
const LIGHT = { percent: 100, noise: 1 }

function slide(img: Img, dx: number, dy: number): Img {
  return scope((k) => {
    const out = k(new cv.Mat()), m = k(cv.matFromArray(2, 3, cv.CV_64FC1, [1, 0, dx, 0, 1, dy]))
    cv.warpAffine(toMat(k, img, 3), out, m, new cv.Size(img.w, img.h), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar())
    return { ...img, data: new Uint8Array(out.data) }
  })
}
async function begin() {
  const { frames, metas } = await turnFrames(FIRSTS[4]), e = new Engine(nets), p = new Player(e, LIGHT)
  e.calibrate(frames[0])
  e.start()
  p.show(frames[0], 10)
  expect(e.state).toBe('running')
  return { frames, metas, e, p }
}

test.each([[0, 0, 'running'], [1, 0.5, 'running'], [5, 3, 'shifted'], [14, -8, 'shifted'], [60, 40, 'shifted']])('beeld schuift %d,%d pixels: %s', async (dx, dy, state) => {
  const { frames, e, p } = await begin()
  p.show(slide(frames[0], dx, dy), 160)
  expect(e.state).toBe(state)
}, 60000)

test('iemand voor het bord is geen worp en geen verschuiving', async () => {
  const { frames, metas, e, p } = await begin(), hidden: Img = { ...frames[0], data: frames[0].data.slice() }
  for (let y = 100; y < 1080; y++) hidden.data.fill(70, (y * 1920 + 500) * 3, (y * 1920 + 1200) * 3)
  expect(p.show(hidden, 120)).toEqual([])
  expect(e.state).toBe('hidden')
  p.show(frames[0], 12)
  expect(e.state).toBe('running')
  expect(p.show(frames[1], 9).map((v) => v.kind === 'dart' && v.dart.field)).toEqual([metas[0].guess])
}, 60000)

test('licht zakt tot de helft terwijl het bord leeg is', async () => {
  const { frames, metas, e, p } = await begin(), dark = new Player(e, { percent: 45, noise: 1 })
  dark.now = p.now
  dark.show(frames[0], 160)
  expect(e.state).toBe('running')
  const seen = [1, 2, 3].map((i) => dark.show(frames[i], 9).map((v) => v.kind === 'dart' && v.dart.field))
  expect(seen).toEqual(metas.map((m) => [m.guess]))
}, 60000)
