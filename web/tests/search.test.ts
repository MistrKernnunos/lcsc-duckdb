import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSiValue, formatSiValue } from '../src/units.ts'
import { buildSearch, compileRule, readonlyQuery } from '../src/query.ts'
import { blank, defaultOpForSpec, isRangeSpec, presets, type Manifest, type Spec } from '../src/model.ts'

test('SI inputs use base units and case-sensitive prefixes', () => {
  const examples: Record<string, number> = {
    '10kΩ': 1e4,
    '100nF': 1e-7,
    '-1V': -1,
    '12V': 12,
    '500mA': 0.5,
    '1.0mm': 0.001,
    '400kHz': 4e5,
    '-40C': -40,
    '1/16W': 0.0625,
    '1 mil': 0.0000254,
    '1V/µs': 1e6,
    '2.5MHz @5V': 25e5,
    '1m': 1,
    '2.4e-2': 0.024,
    '2MΩ': 2e6,
    '2mΩ': 0.002,
  }
  for (const [text, value] of Object.entries(examples))
    assert.ok(Math.abs(parseSiValue(text)! / value - 1) < 1e-12, text)
  assert.equal(parseSiValue('10k', 'resistance'), 1e4)
  assert.equal(parseSiValue('10m', 'current'), 0.01)
  assert.equal(parseSiValue('1m', 'length'), 1)
  assert.equal(formatSiValue(0.0000001, 'capacitance'), '100 nF')
  assert.equal(formatSiValue(-40, 'temperature'), '-40 °C')
  for (const text of ['1/0W', '1e999', '4kX', '12V~15V', 'N/A', '1A'])
    assert.equal(parseSiValue(text, 'voltage'), null)
})

test('Range endpoints, exact tolerance and categorical comparisons', () => {
  const attr = 'voltage'
  assert.equal(
    compileRule({ attr, op: 'covers', values: ['12V', '-1V'] }).condition,
    'val_min <= -1 AND val_max >= 12',
  )
  assert.equal(
    compileRule({ attr, op: 'within', values: ['10V', '5V'] }).condition,
    'val_min >= 5 AND val_max <= 10',
  )
  assert.throws(() => compileRule({ attr, op: 'covers', values: ['5V'] }))
  assert.throws(() => compileRule({ attr, op: 'within', values: ['5V'] }))
  assert.equal(compileRule({ attr, op: 'min', values: ['1V'] }).condition, 'val_max >= 1')
  assert.equal(compileRule({ attr, op: 'max', values: ['1V'] }).condition, 'val_min <= 1')
  assert.equal(
    compileRule({ attr, op: 'eq', values: ['10V'] }).condition,
    'val_min <= 10.0001 AND val_max >= 9.9999',
  )
  assert.match(compileRule({ attr, op: 'in', values: ["A'B", 'X7R'] }).condition, /'a''b', 'x7r'/)

  const scalarVoltage: Spec = {
    attr_slug: 'supply_voltage',
    attr_name: 'Supply Voltage',
    unit_type: 'voltage',
    numeric_count: 10565,
    part_count: 10565,
    min_val: 1.5,
    max_val: 60,
    sample_values_json: '["5.5V","6V","30V","20V","40V","15V"]',
  }
  const rangeVcm: Spec = {
    attr_slug: 'vcm_common_mode_voltage',
    attr_name: 'Vcm - Common Mode Voltage',
    unit_type: 'voltage',
    numeric_count: 1514,
    part_count: 1514,
    min_val: -22,
    max_val: 1200,
    sample_values_json: '["-300mV~26V","-4V~80V","0V~36V","-2V~70V"]',
  }
  const categorical: Spec = {
    attr_slug: 'output_type',
    attr_name: 'Output Type',
    unit_type: 'identifier',
    numeric_count: 0,
    part_count: 41228,
    min_val: null,
    max_val: null,
    sample_values_json: '["Fixed","Adjustable"]',
  }
  assert.equal(isRangeSpec(scalarVoltage), false)
  assert.equal(defaultOpForSpec(scalarVoltage), 'within')
  assert.equal(isRangeSpec(rangeVcm), true)
  assert.equal(defaultOpForSpec(rangeVcm), 'covers')
  assert.equal(defaultOpForSpec(categorical), 'in')
})

const m = {
  index: { lookup_in_stock: 'v/test/global.parquet' },
  categories: presets.map((p) => ({
    category: p.search.category,
    in_stock: { components: 'v/test/parts.parquet', attrs: 'v/test/attrs.parquet' },
  })),
} as Manifest
const base = 'https://example.test/data/'
test('Projected search avoids JSON and exports equivalent SI filters', () => {
  for (const { search } of presets) {
    const plan = buildSearch(base, m, search, [], 0)
    assert.doesNotMatch(plan.sql, /price_json|attrs_json|select \*/i)
    assert.ok(plan.sql.includes(base + 'v/test/parts.parquet'))
    assert.equal(JSON.parse(plan.json).filters.length, search.rules.length)
    assert.equal(readonlyQuery(plan.sql), plan.sql)
  }
  const amp = buildSearch(base, m, presets[1].search, [], 0)
  assert.match(amp.cli, /vcm_common_mode_voltage:covers:-1\.\.12/)
  assert.match(amp.cli, /bandwidth:min:400000/)
})
test('Global search uses versioned lookup and escapes input', () => {
  const plan = buildSearch(base, m, { ...blank, query: "A'b", qty: 1000, price: '1.2' }, [], 1)
  assert.match(plan.sql, /mfr_part_upper, 'A''B'/)
  assert.match(plan.sql, /global.parquet/)
  assert.match(plan.sql, /price_1000 <= 1.2/)
  assert.match(plan.sql, /OFFSET 50/)
  assert.match(
    buildSearch(base, m, { ...blank, query: 'c9900027061' }, [], 0).sql,
    /lcsc = 'C9900027061'/,
  )
  assert.throws(() => readonlyQuery('SELECT 1; DELETE FROM t'))
  assert.throws(() => readonlyQuery('UPDATE t SET x=5'))

  // Multi-package filter + clickable column sort keys
  const multiPkg = buildSearch(
    base,
    m,
    { ...presets[0].search, pkg: 'SOT-23-5, SOT-89-3', sort: 'pkg_desc' },
    [],
    0,
  )
  assert.match(multiPkg.sql, /lower\(c\.package\) IN \('sot-23-5', 'sot-89-3'\)/)
  assert.match(multiPkg.sql, /ORDER BY lower\(c\.package\) DESC/)

  const rangeSorted = buildSearch(
    base,
    m,
    { ...presets[1].search, sort: 'range_0_desc' },
    [],
    0,
  )
  assert.match(rangeSorted.sql, /ORDER BY hi0 DESC, lo0 DESC/)
})
