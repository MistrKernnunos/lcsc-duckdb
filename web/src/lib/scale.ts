import type { AttrStat, Target } from "./query";

export interface Scale {
  kind: "log" | "linear";
  d0: number;
  d1: number;
  /** Map a value to 0..1 (not clamped). */
  toUnit(v: number): number;
  fromUnit(u: number): number;
  ticks(): { v: number; major: boolean }[];
  /** Round a dragged value to something an engineer would type. */
  snap(v: number): number;
  /** Multiply/offset step for keyboard nudges; fraction of the full scale. */
  nudge(v: number, frac: number): number;
}

const LOG_FRIENDLY = new Set([
  "resistance",
  "capacitance",
  "inductance",
  "frequency",
  "current",
  "power",
  "time",
  "data_rate",
  "slew_rate",
  "length",
]);

function niceStep(span: number, target = 5): number {
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const r = raw / mag;
  return (r >= 5 ? 10 : r >= 2 ? 5 : r >= 1 ? 2 : 1) * mag;
}

function targetValues(t?: Target): number[] {
  if (!t) return [];
  return [t.lo, t.hi, t.v].filter((x): x is number => typeof x === "number" && Number.isFinite(x));
}

/**
 * One scale per parameter, shared by the filter row and every result row so the eye can drop
 * straight from the constraint to each part. Domain: the category's p05..p95 spread plus the
 * user's target, padded. Decade-spanning positive quantities (Ω, F, Hz, A) get a log axis.
 */
export function makeScale(stat: Pick<AttrStat, "unit_type" | "min_val" | "max_val" | "p05_val" | "p95_val"> | null, target?: Target, extra: number[] = []): Scale {
  const vals = [stat?.p05_val, stat?.p95_val, ...targetValues(target), ...extra].filter(
    (x): x is number => typeof x === "number" && Number.isFinite(x),
  );
  if (!vals.length) vals.push(stat?.min_val ?? 0, stat?.max_val ?? 1);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const positive = lo > 0;
  const logish = positive && (hi / lo >= 20 || (LOG_FRIENDLY.has(stat?.unit_type ?? "") && hi / lo >= 4));
  if (logish) {
    const l0 = Math.log10(lo) - 0.25;
    const l1 = Math.log10(hi) + 0.25;
    const d0 = 10 ** l0;
    const d1 = 10 ** l1;
    return {
      kind: "log",
      d0,
      d1,
      toUnit: (v) => (v <= 0 ? -1 : (Math.log10(v) - l0) / (l1 - l0)),
      fromUnit: (u) => 10 ** (l0 + u * (l1 - l0)),
      ticks: () => {
        const out: { v: number; major: boolean }[] = [];
        for (let e = Math.ceil(l0); e <= Math.floor(l1); e++) out.push({ v: 10 ** e, major: true });
        if (Math.floor(l1) - Math.ceil(l0) <= 2) {
          for (let e = Math.floor(l0); e <= Math.ceil(l1); e++) {
            for (const m of [2, 5]) {
              const v = m * 10 ** e;
              if (v > d0 && v < d1) out.push({ v, major: false });
            }
          }
        }
        return out;
      },
      snap: (v) => Number(v.toPrecision(2)),
      nudge: (v, frac) => Number((v * 10 ** (frac * (l1 - l0))).toPrecision(3)),
    };
  }
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.5 || 1;
    lo -= pad;
    hi += pad;
  }
  const pad = (hi - lo) * 0.08;
  const d0 = lo - pad;
  const d1 = hi + pad;
  const step = niceStep(d1 - d0);
  const fine = niceStep(d1 - d0, 100);
  return {
    kind: "linear",
    d0,
    d1,
    toUnit: (v) => (v - d0) / (d1 - d0),
    fromUnit: (u) => d0 + u * (d1 - d0),
    ticks: () => {
      const out: { v: number; major: boolean }[] = [];
      for (let v = Math.ceil(d0 / step) * step; v <= d1; v += step) out.push({ v: Number(v.toPrecision(12)), major: true });
      return out;
    },
    snap: (v) => Number((Math.round(v / fine) * fine).toPrecision(6)),
    nudge: (v, frac) => Number((v + frac * (d1 - d0)).toPrecision(6)),
  };
}
