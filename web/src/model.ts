export type Counts = { category: string; in_stock_parts: number; basic_parts: number }
export type Category = Counts & {
  slug: string
  in_stock: { components: string; attrs: string } | null
}
export type Subcategory = Counts & { subcategory: string }
export type Manifest = {
  generated_at: string
  catalog_built_at: string | null
  source: string
  totals: { components: number; in_stock: number; basic_in_stock: number }
  meta: { category_stats: string; category_attr_stats: string }
  index: { lookup_in_stock: string }
  categories: Category[]
}
export type Spec = {
  attr_slug: string
  attr_name: string
  unit_type: string
  numeric_count: number
  part_count: number
  min_val: number | null
  max_val: number | null
  sample_values_json: string
}
export type Attribute = {
  attr_slug: string
  attr_name: string
  unit_type: string
  val_min: number | null
  val_max: number | null
  raw_value: string
}
export type Part = {
  lcsc: string
  mfr_part: string
  manufacturer: string
  package: string
  category: string
  subcategory: string
  library_type: string
  stock: number
  unit_price: number | null
  description: string
  [key: `lo${number}` | `hi${number}`]: number
}
export type Detail = Part & {
  joints: number
  datasheet: string
  price_json: string
  attrs_json: string
}
export const operators = {
  within: 'Between (min..max)',
  covers: 'Covers range [lo..hi]',
  min: 'At least ≥',
  max: 'At most ≤',
  eq: 'Exact =',
  in: 'One of',
}
export type Rule = { attr: string; op: keyof typeof operators; values: string[] }

const RANGE_SAMPLE_RE = /[~±]|\.\.|\+\/-/
export function isRangeSpec(spec?: Spec): boolean {
  if (!spec || !spec.numeric_count) return false
  try {
    const samples: unknown = JSON.parse(spec.sample_values_json)
    if (!Array.isArray(samples) || !samples.length) return false
    const rangeHits = samples.filter((s) => typeof s === 'string' && RANGE_SAMPLE_RE.test(s)).length
    return rangeHits / samples.length >= 0.25
  } catch {
    return false
  }
}
export function defaultOpForSpec(spec?: Spec): Rule['op'] {
  if (!spec || !spec.numeric_count) return 'in'
  return isRangeSpec(spec) ? 'covers' : 'within'
}
export const libraries = {
  all: 'All',
  basic: 'Basic',
  basic_or_preferred: 'Basic + Preferred',
  extended: 'Extended',
}
export const sorts = {
  stock_desc: 'Stock (high → low)',
  stock_asc: 'Stock (low → high)',
  price_asc: 'Price (low → high)',
  price_desc: 'Price (high → low)',
  basic_first: 'Basic first',
  basic_last: 'Extended first',
  part_asc: 'Part (A → Z)',
  part_desc: 'Part (Z → A)',
  pkg_asc: 'Package (A → Z)',
  pkg_desc: 'Package (Z → A)',
}
export type SortKey = keyof typeof sorts | `range_${number}_asc` | `range_${number}_desc`
export type Search = {
  category: string
  sub: string
  query: string
  rules: Rule[]
  library: keyof typeof libraries
  pkg: string
  stock: string
  qty: 1 | 10 | 100 | 1000
  price: string
  sort: SortKey
}
export function parsePackages(raw: string): string[] {
  return [...new Set(raw.split(',').map((p) => p.trim()).filter(Boolean))]
}
export const blank: Search = {
  category: '',
  sub: '',
  query: '',
  rules: [],
  library: 'all',
  pkg: '',
  stock: '',
  qty: 1,
  price: '',
  sort: 'stock_desc',
}
export const presets: {
  key: string
  label: string
  summary: string
  path: string
  search: Search
}[] = [
  {
    key: 'ldo',
    label: 'Linear regulator',
    summary: '3.3 V ≥500 mA LDO (5–9 V in)',
    path: 'M0 16h7m18 0h7M7 8h18v16H7zM16 24v6m-4 0h8M11 16h10',
    search: {
      ...blank,
      category: 'Power Management',
      sub: 'Voltage Regulators - Linear, Low Drop Out (LDO) Regulators',
      rules: [
        { attr: 'output_voltage', op: 'eq', values: ['3.3V'] },
        { attr: 'output_current', op: 'min', values: ['500mA'] },
        { attr: 'supply_voltage', op: 'min', values: ['9V'] },
      ],
    },
  },
  {
    key: 'current-sense',
    label: 'Inline current-sense amp',
    summary: '−1 V..12 V Vcm, ≥400 kHz',
    path: 'M7 4v24l20-12zM0 10h7M0 22h7m20-6h5M10 12h5m-2.5-2.5v5M10 20h5',
    search: {
      ...blank,
      category: 'Amplifiers and Comparators',
      sub: 'Current Sense Amplifiers',
      rules: [
        { attr: 'vcm_common_mode_voltage', op: 'covers', values: ['-1V', '12V'] },
        { attr: 'bandwidth', op: 'min', values: ['400kHz'] },
      ],
    },
  },
  {
    key: 'resistor',
    label: 'Basic resistor',
    summary: '0402, 10 kΩ',
    path: 'M0 16h5l3-7 5 14 6-14 5 14 3-7h5',
    search: {
      ...blank,
      category: 'Resistors',
      pkg: '0402',
      library: 'basic',
      rules: [{ attr: 'resistance', op: 'eq', values: ['10kΩ'] }],
    },
  },
]
export const number = (n: number) => n.toLocaleString('en-US')
export const money = (n: number | null) =>
  n == null
    ? '—'
    : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 8 })
