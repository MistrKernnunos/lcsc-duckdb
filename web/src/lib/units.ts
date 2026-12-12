/**
 * Client-side SI parsing and formatting. The parser is a port of
 * `parse_si_value` / `_parse_unit_token` in src/lcsc_duckdb/units.py so a value typed
 * here compiles to the same SI base number the Python CLI and MCP server would use.
 */

const SI_PREFIXES: Record<string, number> = {
  f: 1e-15,
  p: 1e-12,
  n: 1e-9,
  u: 1e-6,
  "µ": 1e-6,
  "μ": 1e-6,
  m: 1e-3,
  c: 1e-2,
  k: 1e3,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
};

const BASE_UNITS: Record<string, string> = {
  V: "voltage",
  A: "current",
  F: "capacitance",
  H: "inductance",
  W: "power",
  s: "time",
  m: "length",
  T: "magnetic_flux_density",
  N: "force",
};

const OHMS = new Set(["Ω", "Ω", "Ohm", "ohm", "OHM"]);
const HERTZ = new Set(["Hz", "hz", "HZ"]);

const UNIT_RE_SRC =
  "(?:" +
  "V/[uµμmn]s|V/V|" +
  "dBm|dbm|dB|db|ppm|" +
  "[fpnuµμmkKMGT]?(?:Hz|hz|HZ|Ohm|ohm|OHM|Ω|Ω|bps)|" +
  "[fpnuµμmkKMGT]?[VAFHWsm]|" +
  "cm|mm|um|µm|μm|nm|in|mil|" +
  "°C|℃|%|°|deg|R" +
  ")";
const NUM_RE_SRC = "[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?";
const VALUE_RE = new RegExp(`^\\s*(${NUM_RE_SRC})\\s*(${UNIT_RE_SRC})?\\s*$`);
const BARE_RE = new RegExp(`^\\s*(${NUM_RE_SRC})\\s*([fpnuµμmkKMGT])\\s*$`);
const FRAC_WATT_RE = /^\s*(\d+)\s*\/\s*(\d+)\s*W\s*$/i;

/** Return [multiplier_to_SI, unit_type] for a unit suffix (port of `_parse_unit_token`). */
function parseUnitToken(unit: string | undefined, expected?: string | null): [number, string | null] {
  if (!unit) return [1, expected ?? null];
  const u = unit.trim();
  if (u === "V/us" || u === "V/µs" || u === "V/μs") return [1e6, "slew_rate"];
  if (u === "V/ms") return [1e3, "slew_rate"];
  if (u === "V/ns") return [1e9, "slew_rate"];
  if (u === "V/V") return [1, "ratio"];
  if (u === "mil") return [25.4e-6, "length"];
  if (u === "in") return [0.0254, "length"];
  if (u === "°C" || u === "℃") return [1, "temperature"];
  if (u === "%") return [1, "percentage"];
  if (u.toLowerCase() === "ppm") return [1, "ppm"];
  if (u.toLowerCase() === "dbm") return [1, "decibel_milliwatt"];
  if (u.toLowerCase() === "db") return [1, "decibel"];
  if (u === "°" || u === "deg") return [1, "angle"];
  if (HERTZ.has(u)) return [1, "frequency"];
  if (OHMS.has(u) || u === "R") return [1, "resistance"];
  if (u === "bps") return [1, "data_rate"];
  if (u in BASE_UNITS) return [1, BASE_UNITS[u]];

  const prefix = u[0];
  const rest = u.slice(1);
  if (prefix in SI_PREFIXES && rest) {
    const mult = SI_PREFIXES[prefix];
    if (HERTZ.has(rest)) return [mult, "frequency"];
    if (OHMS.has(rest)) return [mult, "resistance"];
    if (rest === "bps") return [mult, "data_rate"];
    if (rest in BASE_UNITS) return [mult, BASE_UNITS[rest]];
  }
  if (u.length === 1 && u in SI_PREFIXES && expected) return [SI_PREFIXES[u], expected];
  return [1, expected ?? null];
}

export interface ParsedSi {
  value: number;
  unitType: string | null;
}

function normalizeInput(text: string): string {
  return text
    .replace(/[−–]/g, "-") // real minus / en dash typed as minus
    .replace(/ | | /g, " ")
    .replace(/^\s*\+/, "")
    .trim();
}

/**
 * Parse '10kΩ', '100nF', '-1V', '500mA', '1.0mm', '400kHz', '-40C', '1/16W', '10k' into
 * an SI base value. `expectedUnitType` is the attribute's unit_type from
 * category_attr_stats; it lets bare prefixes ("4.7u") and bare 'C' (Celsius) resolve.
 */
export function parseSiValue(input: string | number | null | undefined, expectedUnitType?: string | null): ParsedSi | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) ? { value: input, unitType: expectedUnitType ?? null } : null;
  const text = normalizeInput(String(input));
  if (!text || ["-", "--", "N/A", "null", "None"].includes(text)) return null;

  const mf = FRAC_WATT_RE.exec(text);
  if (mf) return { value: Number(mf[1]) / Number(mf[2]), unitType: "power" };

  const mb = BARE_RE.exec(text);
  if (mb && expectedUnitType && expectedUnitType !== "length") {
    return { value: Number(mb[1]) * SI_PREFIXES[mb[2]], unitType: expectedUnitType };
  }

  // Display-format convenience: allow "10 kΩ" with a space and "3.3 V".
  const cleaned = text.split(/[@(]/, 1)[0].trim();
  // "-40C": the Python regex has no bare-C unit, so units.py returns None here. The client accepts
  // it for temperature attributes; Copy CLI/JSON rewrite it to "-40°C" (see canonicalForBackend).
  if (expectedUnitType === "temperature") {
    const mt = new RegExp(`^(${NUM_RE_SRC})\\s*(?:°?C|℃)$`).exec(cleaned);
    if (mt) return { value: Number(mt[1]), unitType: "temperature" };
  }
  const m = VALUE_RE.exec(cleaned) ?? VALUE_RE.exec(cleaned.replace(/\s+/g, ""));
  if (!m) return null;
  const num = Number(m[1]);
  const unitTok = m[2];
  if (!unitTok) return { value: num, unitType: expectedUnitType ?? null };
  if (unitTok === "C" && expectedUnitType !== "temperature") return null;
  if (unitTok === "C") return { value: num, unitType: "temperature" };
  const [mult, utype] = parseUnitToken(unitTok, expectedUnitType);
  if (utype === null) return null;
  return { value: num * mult, unitType: utype };
}

/** Rewrite user input so src/lcsc_duckdb/units.py parses it the same way ("-40C" -> "-40°C"). */
export function canonicalForBackend(text: string, unitType: string | null | undefined): string {
  const t = normalizeInput(text);
  if (unitType === "temperature") return t.replace(/^([+-]?[\d.]+)\s*(?:°?C|℃)$/, "$1°C");
  return t;
}

/** Split "−1V..12V", "-1V~12V" or "-1V to 12V" into two parts for range inputs. */
export function splitRange(text: string): [string, string] | null {
  const t = normalizeInput(text);
  const m = /^(.+?)\s*(?:\.\.|~|\bto\b|,)\s*(.+)$/.exec(t);
  return m ? [m[1].trim(), m[2].trim()] : null;
}

// ---------------------------------------------------------------- formatting

const PREFIXED_SYMBOL: Record<string, string> = {
  voltage: "V",
  current: "A",
  resistance: "Ω",
  capacitance: "F",
  inductance: "H",
  frequency: "Hz",
  power: "W",
  time: "s",
  length: "m",
  data_rate: "bps",
  force: "N",
  magnetic_flux_density: "T",
  voltage_temperature_drift: "V/°C",
  current_temperature_drift: "A/°C",
};

const PLAIN_SYMBOL: Record<string, string> = {
  temperature: "°C",
  percentage: "%",
  ppm: "ppm",
  decibel: "dB",
  decibel_milliwatt: "dBm",
  ratio: "V/V",
  angle: "°",
  kelvin: "K",
  temperature_coefficient: "ppm/°C",
  acceleration: "g",
  count: "",
  number: "",
};

const PREFIX_STEPS: [number, string][] = [
  [-15, "f"],
  [-12, "p"],
  [-9, "n"],
  [-6, "µ"],
  [-3, "m"],
  [0, ""],
  [3, "k"],
  [6, "M"],
  [9, "G"],
  [12, "T"],
];

export const MINUS = "−";
const NBSP = " ";

function trimNumber(v: number, sig = 5): string {
  if (v === 0) return "0";
  let s = String(Number(v.toPrecision(sig)));
  if (s.includes("e")) s = v.toPrecision(3);
  return s.startsWith("-") ? MINUS + s.slice(1) : s;
}

export interface SiParts {
  num: string;
  unit: string;
}

/** Pick an SI prefix exponent for a magnitude (engineering notation). */
export function prefixExponent(maxAbs: number): number {
  if (!Number.isFinite(maxAbs) || maxAbs === 0) return 0;
  let e = Math.floor(Math.log10(maxAbs) / 3) * 3;
  // 999.96 -> rounds to 1000 at 5 significant digits; bump the prefix
  if (Math.abs(Number((maxAbs / 10 ** e).toPrecision(5))) >= 1000) e += 3;
  return Math.max(-15, Math.min(12, e));
}

function unitFor(unitType: string | null | undefined, exp: number): { symbol: string; scale: number } {
  const ut = unitType ?? "";
  if (ut === "slew_rate") return { symbol: "V/µs", scale: 1e-6 };
  if (ut in PREFIXED_SYMBOL) {
    const p = PREFIX_STEPS.find(([e]) => e === exp)?.[1] ?? "";
    return { symbol: p + PREFIXED_SYMBOL[ut], scale: 10 ** -exp };
  }
  return { symbol: PLAIN_SYMBOL[ut] ?? "", scale: 1 };
}

export function isPrefixed(unitType: string | null | undefined): boolean {
  return !!unitType && unitType in PREFIXED_SYMBOL;
}

/**
 * Format several values of one parameter with a shared prefix, datasheet style (Min/Typ/Max + one
 * unit). `basis` picks the prefix (default: the largest magnitude). When the values span four or
 * more decades a shared prefix would print 0.000001 or e-notation, so each value carries its own
 * prefix instead ("1m", "2.55k", "1.92M") and the unit column shows the bare symbol.
 */
export function formatSiShared(
  values: (number | null | undefined)[],
  unitType: string | null | undefined,
  opts: { sig?: number; basis?: number | null } = {},
): { nums: string[]; unit: string } {
  const sig = opts.sig ?? 5;
  const finite = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const isNum = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
  if (isPrefixed(unitType)) {
    const nz = finite.filter((v) => v !== 0).map(Math.abs);
    if (nz.length > 1 && Math.max(...nz) / Math.min(...nz) >= 1e4) {
      return {
        nums: values.map((v) => {
          if (!isNum(v)) return "";
          const e = prefixExponent(Math.abs(v));
          const p = PREFIX_STEPS.find(([x]) => x === e)?.[1] ?? "";
          return trimNumber(v / 10 ** e, sig) + p;
        }),
        unit: PREFIXED_SYMBOL[unitType ?? ""],
      };
    }
  }
  const maxAbs = finite.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
  const basis = isNum(opts.basis) && opts.basis !== 0 ? Math.abs(opts.basis) : maxAbs;
  const exp = isPrefixed(unitType) ? prefixExponent(basis) : 0;
  const { symbol, scale } = unitFor(unitType, exp);
  return {
    nums: values.map((v) => (isNum(v) ? trimNumber(v * scale, sig) : "")),
    unit: symbol,
  };
}

export function formatSiParts(v: number | null | undefined, unitType: string | null | undefined): SiParts {
  if (v === null || v === undefined || !Number.isFinite(v)) return { num: "", unit: "" };
  const { nums, unit } = formatSiShared([v], unitType);
  return { num: nums[0], unit };
}

/** Human SI formatter: 10000, 'resistance' -> "10 kΩ"; 4.7e-6, 'capacitance' -> "4.7 µF". */
export function formatSiValue(v: number | null | undefined, unitType: string | null | undefined): string {
  const { num, unit } = formatSiParts(v, unitType);
  if (!num) return "";
  return unit ? `${num}${NBSP}${unit}` : num;
}

export function formatSiRange(lo: number | null | undefined, hi: number | null | undefined, unitType: string | null | undefined): string {
  if (lo === null || lo === undefined || hi === null || hi === undefined) return formatSiValue(lo ?? hi, unitType);
  if (lo === hi) return formatSiValue(lo, unitType);
  const { nums, unit } = formatSiShared([lo, hi], unitType);
  return `${nums[0]}…${nums[1]}${unit ? NBSP + unit : ""}`;
}

/** The unit symbol users should type for an attribute, e.g. 'V', 'Ω', 'Hz'. */
export function baseSymbol(unitType: string | null | undefined): string {
  const ut = unitType ?? "";
  if (ut === "slew_rate") return "V/µs";
  return PREFIXED_SYMBOL[ut] ?? PLAIN_SYMBOL[ut] ?? "";
}

/**
 * Turn an SI number back into an input string the parser accepts, e.g. 0.5 'current' -> "500mA".
 * Used when a drag handle moves a value into a text field.
 */
export function toInputString(v: number, unitType: string | null | undefined): string {
  const ut = unitType ?? "";
  if (ut === "slew_rate") return `${trimNumber(v / 1e6, 3).replace(MINUS, "-")}V/us`;
  if (ut === "temperature") return `${trimNumber(v, 3).replace(MINUS, "-")}°C`;
  const { nums, unit } = formatSiShared([v], unitType);
  const n = Number(nums[0].replace(MINUS, "-"));
  const short = trimNumber(n, 3).replace(MINUS, "-");
  return `${short}${unit.replace("µ", "u")}`;
}

export function isNumericUnitType(unitType: string | null | undefined): boolean {
  return !!unitType && !["string", "identifier", "null", "temperature_coefficient_code"].includes(unitType);
}

export function formatPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "";
  return v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(4)}`;
}

export function formatInt(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "";
  return Math.round(v).toLocaleString("en-US");
}

export function formatCompact(v: number): string {
  if (v >= 1e6) return `${trimNumber(v / 1e6, 3)}M`;
  if (v >= 1e4) return `${trimNumber(v / 1e3, 3)}k`;
  return formatInt(v);
}
