import test from 'node:test'
import assert from 'node:assert/strict'
import { adjust, covers, initial, samples } from '../src/coverage.ts'
import { presets } from '../src/model.ts'
import { rangePath, route } from '../src/routes.ts'
import { compileRule } from '../src/query.ts'

const resolve = (path: string) => route(new URL(path, 'https://example.test'))

test('overview sections and unrelated parameters stay outside the workbench', () => {
  for (const path of ['/', '/#coverage', '/?utm_source=referral#interfaces'])
    assert.equal(resolve(path), null)
  for (const path of ['/app', '/app/', '/search', '/search/', '/#/search', '/#/workbench'])
    assert.deepEqual(resolve(path), {})
})

test('direct links accept presets, hash queries and encoded MPNs', () => {
  presets.forEach(({ key, search }) => assert.equal(resolve('/?preset=' + key)?.search, search))
  assert.equal(resolve('/#/workbench?q=MAX4172ESA%2BT')?.search?.query, 'MAX4172ESA+T')
  assert.equal(resolve('/#/search?q=C129949')?.search?.query, 'C129949')
  assert.equal(resolve('/app?q=C129949')?.search?.query, 'C129949')
  assert.equal(resolve('/app?preset=current-sense&lo=10&hi=2')?.search, presets[1].search)
})

test('the sample and the compiled search require both limits, inclusive', () => {
  assert.equal(samples.filter((p) => covers(p, initial)).length, 3)
  assert.ok(covers(samples[0], [-4, 80]))
  assert.ok(!covers(samples[3], initial))
  const search = resolve(rangePath(-3, 48))!.search!
  assert.equal(search.sort, 'price_asc')
  assert.equal(compileRule(search.rules[0]).condition, 'val_min <= -3 AND val_max >= 48')
  assert.equal(compileRule(search.rules[1]).condition, 'val_max >= 400000')
})

test('dragging the window preserves width at the stops and cursors cannot cross', () => {
  assert.deepEqual(adjust(initial, 'both', 100), [67, 80])
  assert.deepEqual(adjust(initial, 'both', -100), [-20, -7])
  assert.deepEqual(adjust(initial, 'low', 100), [11, 12])
  assert.deepEqual(adjust(initial, 'high', -100), [-1, 0])
})
