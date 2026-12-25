// Dezelfde worpen, maar donkerder, met minder pixels of gespiegeld. Verdeeld over een paar
// testbestanden zodat ze naast elkaar draaien.
import { beforeAll, expect, test } from 'vitest'
import { findInCrop } from '../../src/vision/darts.ts'
import { calOf, dist, json, mirrored, nets, pair, ready, VARIANTS, type Meta } from './helpers.ts'

export function compare(name: string) {
  const golden = json('tests/golden/worpen.json')
  beforeAll(ready)
  test(`bewerkte foto's: ${name} niet slechter dan Python`, async () => {
  let python = 0, app = 0, same = 0, far = 0
  for (const g of golden) {
    const t: Meta = json(`tests/fixtures/kast/${g.id}.json`), [b, a] = await pair(g.id), want = g.variants[name], base = calOf(t)
    const { cal, offset } = name === 'spiegel' ? mirrored(t, b.w) : { cal: base, offset: [t.box[0], t.box[1]] as [number, number] }
    const truth = name === 'spiegel' ? cal.score([-t.mm[0], t.mm[1]]) : t.guess
    const d = findInCrop(VARIANTS[name](b, 1), VARIANTS[name](a, 2), cal, offset, nets)
    if (want?.field === truth) python++
    if (d?.field === truth) app++
    if ((d?.field ?? null) === (want?.field ?? null)) same++
    if (d && want) far = Math.max(far, dist(d.mm, want.mm))
  }
  console.log(`${name}: python ${python}/24, app ${app}/24, zelfde uitkomst ${same}/24, grootste verschil ${far.toFixed(2)} mm`)
  expect(app).toBeGreaterThanOrEqual(python)
}, 60000)

}
