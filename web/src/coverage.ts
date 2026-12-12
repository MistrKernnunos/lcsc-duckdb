// In-stock CDFER snapshot, 2026-12-12. Current Sense Amplifiers with bandwidth >= 400 kHz.
// Each pair comes from one vcm_common_mode_voltage row, in volts.
export const samples = [
  { code: 'C129949', mpn: 'INA240A2PWR', min: -4, max: 80, pkg: 'TSSOP-8' },
  { code: 'C1857476', mpn: 'TSC2011IDT', min: -20, max: 70, pkg: 'SO-8' },
  { code: 'C4371042', mpn: 'LMP8640MKE-F', min: -2, max: 42, pkg: 'TSOT-23-6' },
  { code: 'C113251', mpn: 'MAX4172ESA+T', min: 0, max: 32, pkg: 'SOIC-8' },
  { code: 'C14151', mpn: 'ZXCT1010E5TA', min: 2.5, max: 20, pkg: 'SOT-25' },
]
export type WindowV = [number, number]
export const initial: WindowV = [-1, 12]
export const start = -20,
  end = 80
export const covers = (part: (typeof samples)[number], [lo, hi]: WindowV) =>
  part.min <= lo && part.max >= hi

export function adjust([lo, hi]: WindowV, grip: 'low' | 'high' | 'both', delta: number): WindowV {
  if (grip === 'low') return [Math.max(start, Math.min(hi - 1, lo + delta)), hi]
  if (grip === 'high') return [lo, Math.min(end, Math.max(lo + 1, hi + delta))]
  const shift = Math.max(start - lo, Math.min(end - hi, delta))
  return [lo + shift, hi + shift]
}
