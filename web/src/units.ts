const prefixes: Record<string, number> = {
  f: 1e-15,
  p: 1e-12,
  n: 1e-9,
  u: 1e-6,
  µ: 1e-6,
  μ: 1e-6,
  m: 1e-3,
  c: 1e-2,
  k: 1e3,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
}
const symbols: Record<string, string> = {
  voltage: 'V',
  current: 'A',
  resistance: 'Ω',
  capacitance: 'F',
  inductance: 'H',
  frequency: 'Hz',
  power: 'W',
  time: 's',
  length: 'm',
  data_rate: 'bps',
  temperature: '°C',
  percentage: '%',
  ppm: 'ppm',
  decibel: 'dB',
  decibel_milliwatt: 'dBm',
  angle: '°',
  ratio: 'V/V',
  magnetic_flux_density: 'T',
  force: 'N',
  slew_rate: 'V/s',
}
const suffixes = new Map(Object.entries(symbols).map(([name, suffix]) => [suffix, name]))
const aliases: Record<string, string> = {
  ohm: 'Ω',
  Ohm: 'Ω',
  OHM: 'Ω',
  Ω: 'Ω',
  R: 'Ω',
  hz: 'Hz',
  HZ: 'Hz',
  db: 'dB',
  dbm: 'dBm',
  deg: '°',
  '℃': '°C',
  C: '°C',
}
const special: Record<string, [number, string]> = {
  mil: [25.4e-6, 'length'],
  in: [0.0254, 'length'],
  'V/ms': [1e3, 'slew_rate'],
  'V/ns': [1e9, 'slew_rate'],
  'V/us': [1e6, 'slew_rate'],
  'V/µs': [1e6, 'slew_rate'],
  'V/μs': [1e6, 'slew_rate'],
}
const scalable = new Set(['V', 'A', 'Ω', 'F', 'H', 'Hz', 'W', 's', 'm', 'bps', 'T', 'N'])
export function parseSiValue(input: string, expected = ''): number | null {
  const raw = input.trim().replace(/^−/, '-')
  const fraction = raw.match(/^(\d+)\s*\/\s*(\d+)\s*W$/i)
  const match = (fraction ? '0' : raw)
    .split(/[@(]/)[0]
    .trim()
    .match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(\S*)$/)
  if (!match) return null
  const [, digits, s] = match
  let value = Number(digits)
  let type: string | undefined
  if (fraction) {
    value = Number(fraction[1]) / Number(fraction[2])
    type = 'power'
  } else if (!s || (expected && expected !== 'length' && /^[fpnuµμmkKMGT]$/.test(s))) {
    value *= s ? prefixes[s] : 1
    type = expected
  } else if (Object.hasOwn(special, s)) {
    value *= special[s][0]
    type = special[s][1]
  } else {
    type = suffixes.get(aliases[s] ?? s)
    if (!type) {
      const rest = aliases[s.slice(1)] ?? s.slice(1)
      if (!prefixes[s[0]] || !scalable.has(rest) || (s[0] === 'c' && rest !== 'm')) return null
      value *= prefixes[s[0]]
      type = suffixes.get(rest)
    }
  }
  // Stats use ANY_VALUE(unit_type), so allow explicit units for unknown types.
  return (Object.hasOwn(symbols, expected) && expected !== type) || !Number.isFinite(value)
    ? null
    : value
}
export function formatSiValue(value: number | null, unit: string) {
  if (value == null || !Number.isFinite(value)) return '—'
  let suffix = symbols[unit] ?? ''
  const exp =
    scalable.has(suffix) && value !== 0
      ? Math.max(-5, Math.min(4, Math.floor(Math.log10(Math.abs(value)) / 3)))
      : 0
  if (unit === 'slew_rate') {
    value /= 1e6
    suffix = 'V/µs'
  }
  const prefix = ['f', 'p', 'n', 'µ', 'm', '', 'k', 'M', 'G', 'T'][exp + 5]
  return `${Number((value / 10 ** (exp * 3)).toPrecision(6))} ${prefix}${suffix}`.trim()
}
export function interval(lo: number | null, hi: number | null, unit: string) {
  return formatSiValue(lo, unit) + (lo === hi ? '' : ` … ${formatSiValue(hi, unit)}`)
}
