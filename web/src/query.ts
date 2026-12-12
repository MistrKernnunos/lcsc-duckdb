import { parseSiValue } from './units.ts'
import { parsePackages, type Manifest, type Rule, type Search, type Spec } from './model.ts'

export const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'"
export const parquet = (base: string, path: string) =>
  `read_parquet(${quote(new URL(path, base).href)})`
export const pageSize = 50

export function compileRule(rule: Rule, spec?: Spec) {
  const { values, op, attr } = rule
  if (op === 'in') {
    if (!values.length) throw Error('Select or enter a value.')
    const list = values.map((v) => quote(v.toLowerCase())).join(', ')
    return { condition: `(lower(raw_value) IN (${list}) OR lower(val_text) IN (${list}))`, values }
  }
  if ((op === 'covers' || op === 'within') && values.length < 2) {
    throw Error('Enter both minimum and maximum values.')
  }
  const numeric = values
    .map((v) => {
      const n = parseSiValue(v, spec?.unit_type)
      if (n === null)
        throw Error(
          `Enter a valid ${spec?.unit_type || 'SI'} value for ${spec?.attr_name ?? attr}.`,
        )
      return n
    })
    .sort((a, b) => a - b)
  const [lo, hi] = numeric
  const delta = lo === 0 ? 1e-12 : Math.abs(lo) * 1e-5
  const condition = {
    within: `val_min >= ${lo} AND val_max <= ${hi}`,
    covers: `val_min <= ${lo} AND val_max >= ${hi}`,
    min: `val_max >= ${lo}`,
    max: `val_min <= ${lo}`,
    eq: `val_min <= ${lo + delta} AND val_max >= ${lo - delta}`,
  }[op]
  return { condition, values: numeric }
}
function positive(raw: string, integer = false) {
  if (!raw.trim()) return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0 || (integer && !Number.isSafeInteger(n)))
    throw Error(
      integer
        ? 'Enter a whole stock quantity of zero or more.'
        : 'Enter a unit price of zero or more.',
    )
  return n
}

export function buildSearch(base: string, m: Manifest, s: Search, specs: Spec[], page: number) {
  const files = m.categories.find((c) => c.category === s.category)?.in_stock
  if (s.category && !files) throw Error('No in-stock partition. Select another category.')
  const cols = [
    'c.lcsc',
    'c.mfr_part',
    'c.manufacturer',
    'c.category',
    'c.subcategory',
    'c.package',
    'c.library_type',
    'c.stock',
    `c.price_${s.qty} AS unit_price`,
    'c.description',
  ]
  const where: string[] = []
  const joins: string[] = []
  const ranges: { id: number; lo: number; hi: number; name: string; unit: string }[] = []
  const price = positive(s.price),
    stock = Math.max(1, positive(s.stock, true) ?? 1)
  where.push(`c.stock >= ${stock}`)
  if (price != null) where.push(`c.price_${s.qty} <= ${price}`)
  if (s.sub) where.push(`c.subcategory = ${quote(s.sub)}`)
  const pkgs = parsePackages(s.pkg)
  if (pkgs.length === 1) where.push(`lower(c.package) = lower(${quote(pkgs[0])})`)
  else if (pkgs.length > 1)
    where.push(`lower(c.package) IN (${pkgs.map((p) => quote(p.toLowerCase())).join(', ')})`)
  const tier = {
    all: '',
    basic: 'c.is_basic',
    basic_or_preferred: '(c.is_basic OR c.is_preferred)',
    extended: "c.library_type = 'Extended'",
  }[s.library]
  if (tier) where.push(tier)
  const q = s.query.trim()
  if (/^C\d+$/i.test(q)) where.push(`c.lcsc = ${quote(q.toUpperCase())}`)
  else if (q) {
    for (const token of q.toUpperCase().split(/\s+/)) {
      const key = quote(token)
      const mpn = files ? 'upper(c.mfr_part)' : 'c.mfr_part_upper'
      where.push(
        `(starts_with(${mpn}, ${key}) OR contains(${mpn}, ${key}) OR contains(upper(c.description), ${key}) OR contains(upper(c.manufacturer), ${key}) OR contains(upper(c.package), ${key}))`,
      )
    }
  }
  const filters = s.rules.map((rule, i) => {
    if (!files) throw Error('Pick a category first.')
    const spec = specs.find((a) => a.attr_slug === rule.attr)
    const { condition, values } = compileRule(rule, spec)
    const range = rule.op === 'covers' || rule.op === 'within'
    if (range) {
      cols.push(`a${i}.val_min AS lo${i}`, `a${i}.val_max AS hi${i}`)
      ranges.push({
        id: i,
        lo: Number(values[0]),
        hi: Number(values[1]),
        unit: spec?.unit_type ?? '',
        name: spec?.attr_name ?? rule.attr,
      })
    }
    // Choose one real interval per part, never merge unrelated attribute rows.
    joins.push(`JOIN (
  SELECT ${range ? 'lcsc, val_min, val_max' : 'DISTINCT lcsc'}
  FROM ${parquet(base, files.attrs)}
  WHERE attr_slug = ${quote(rule.attr)} AND ${condition}${range ? '\n  QUALIFY row_number() OVER (PARTITION BY lcsc ORDER BY val_max-val_min DESC, val_min) = 1' : ''}
) a${i} ON a${i}.lcsc = c.lcsc`)
    return { attr: rule.attr, [rule.op]: range || rule.op === 'in' ? values : values[0] }
  })
  const rangeSort = /^range_(\d+)_(asc|desc)$/.exec(s.sort)
  const sortMap: Record<string, string> = {
    stock_desc: 'c.stock DESC, c.is_basic DESC, unit_price ASC NULLS LAST',
    stock_asc: 'c.stock ASC, c.is_basic DESC, unit_price ASC NULLS LAST',
    price_asc: 'unit_price ASC NULLS LAST, c.stock DESC',
    price_desc: 'unit_price DESC NULLS LAST, c.stock DESC',
    basic_first: 'c.is_basic DESC, c.is_preferred DESC, unit_price ASC NULLS LAST, c.stock DESC',
    basic_last: 'c.is_basic ASC, c.is_preferred ASC, c.stock DESC',
    part_asc: 'upper(c.mfr_part) ASC, c.stock DESC',
    part_desc: 'upper(c.mfr_part) DESC, c.stock DESC',
    pkg_asc: 'lower(c.package) ASC, c.stock DESC',
    pkg_desc: 'lower(c.package) DESC, c.stock DESC',
  }
  const sort =
    rangeSort && ranges.some((r) => r.id === Number(rangeSort[1]))
      ? `hi${rangeSort[1]} ${rangeSort[2].toUpperCase()}, lo${rangeSort[1]} ${rangeSort[2].toUpperCase()}, c.stock DESC`
      : (sortMap[s.sort] ?? sortMap.stock_desc)
  const offset = page * pageSize
  const sql = [
    `SELECT ${cols.join(', ')}, count(*) OVER () AS matches`,
    `FROM ${parquet(base, files?.components ?? m.index.lookup_in_stock)} c`,
    ...joins,
    'WHERE ' + where.join('\n  AND '),
    'ORDER BY ' + sort + ', c.lcsc',
    `LIMIT ${pageSize} OFFSET ${offset}`,
  ].join('\n')
  const obj = {
    query: q || undefined,
    category: s.category || undefined,
    subcategory: s.sub || undefined,
    package: s.pkg.trim() || undefined,
    library_type: s.library,
    min_stock: stock,
    max_price: price,
    price_qty: s.qty,
    filters,
    sort_by: s.sort,
    limit: pageSize,
    offset,
  }
  const args = [
    'lcsc-db search',
    q && quote(q),
    s.category && '-c ' + quote(s.category),
    s.sub && '-s ' + quote(s.sub),
    obj.package && '-p ' + quote(obj.package),
    '--library ' + s.library,
    '--min-stock ' + stock,
    price != null && '--max-price ' + price,
    '--qty ' + s.qty,
    ...s.rules.map(({ attr, op }, i) => {
      const v = filters[i][op]
      return (
        '-f ' + quote(`${attr}:${op}:${Array.isArray(v) ? v.join(op === 'in' ? ',' : '..') : v}`)
      )
    }),
    '--sort ' + s.sort,
    '--limit ' + pageSize,
    '--offset ' + offset,
    '--json',
  ]
  return { sql, ranges, cli: args.filter(Boolean).join(' '), json: JSON.stringify(obj, null, 2) }
}
export type Plan = ReturnType<typeof buildSearch>
export function readonlyQuery(input: string) {
  const sql = input.trim().replace(/;$/, '')
  // The console also executes on a separate connection in a read-only transaction.
  if (
    sql.includes(';') ||
    !/^(select|with|from|values|show|describe|desc|explain|summarize|pivot|unpivot)\b/i.test(
      sql.trimStart().replace(/^(?:--[^\n]*\n\s*)+/, ''),
    )
  )
    throw Error('Run one read-only query at a time.')
  return sql
}
