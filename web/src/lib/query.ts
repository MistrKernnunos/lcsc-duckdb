import { sqlNum, sqlStr } from "./duckdb";
import type { ManifestCategory } from "./manifest";
import { dataUrl } from "./manifest";
import { canonicalForBackend, parseSiValue } from "./units";

export type Op = "covers" | "min" | "max" | "eq" | "in";
export type Library = "all" | "basic" | "basic_or_preferred" | "extended";
export type SortBy = "price_asc" | "stock_desc" | "basic_first";
export type Qty = 1 | 10 | 100 | 1000;

export const OP_LABEL: Record<Op, string> = {
  covers: "Covers",
  min: "At least ≥",
  max: "At most ≤",
  eq: "Exact =",
  in: "Is one of",
};

export interface ParamFilter {
  id: string;
  attr: string; // attr_slug
  attrName: string;
  unitType: string;
  op: Op;
  a: string; // value text (or range low)
  b: string; // range high (covers)
  values: string[]; // categorical (in)
}

export interface Workbench {
  slug: string;
  category: string;
  subcategory: string | null;
  filters: ParamFilter[];
  library: Library;
  pkg: string;
  minStock: number;
  qty: Qty;
  maxPrice: string;
  sort: SortBy;
}

export interface AttrStat {
  attr_slug: string;
  attr_name: string;
  unit_type: string;
  part_count: number;
  numeric_count: number;
  min_val: number | null;
  max_val: number | null;
  p05_val: number | null;
  p50_val: number | null;
  p95_val: number | null;
  samples: string[];
}

export interface Target {
  op: Op;
  lo?: number;
  hi?: number;
  v?: number;
}

export interface CompiledFilter {
  filter: ParamFilter;
  index: number;
  ok: boolean;
  error?: string;
  /** SQL predicate on the attrs Parquet (pushed down to row groups via attr_slug). */
  where?: string;
  target?: Target;
  numeric: boolean;
}

let idSeq = 0;
export function newId(): string {
  idSeq += 1;
  return `f${Date.now().toString(36)}${idSeq}`;
}

export function priceCol(q: Qty): string {
  return `price_${q}`;
}

/** Exact match tolerance, same default as `AttrFilter.tol_pct` (0.001 %). */
const EQ_TOL = 0.001 / 100;

export function compileFilter(f: ParamFilter, index: number): CompiledFilter {
  const base: CompiledFilter = { filter: f, index, ok: false, numeric: f.op !== "in" };
  const num = (text: string, label: string): number => {
    const p = parseSiValue(text, f.unitType);
    if (!p) throw new Error(`${label}: cannot read "${text}" as a ${f.unitType} value. Try something like ${exampleFor(f.unitType)}.`);
    return p.value;
  };
  try {
    switch (f.op) {
      case "covers": {
        if (!f.a.trim() || !f.b.trim()) return { ...base, error: "Enter both ends of the range." };
        let lo = num(f.a, "Low end");
        let hi = num(f.b, "High end");
        if (lo > hi) [lo, hi] = [hi, lo];
        return { ...base, ok: true, where: `val_min <= ${sqlNum(lo)} AND val_max >= ${sqlNum(hi)}`, target: { op: "covers", lo, hi } };
      }
      case "min": {
        if (!f.a.trim()) return { ...base, error: "Enter a minimum." };
        const v = num(f.a, "Minimum");
        return { ...base, ok: true, where: `val_max >= ${sqlNum(v)}`, target: { op: "min", v } };
      }
      case "max": {
        if (!f.a.trim()) return { ...base, error: "Enter a maximum." };
        const v = num(f.a, "Maximum");
        return { ...base, ok: true, where: `val_min <= ${sqlNum(v)}`, target: { op: "max", v } };
      }
      case "eq": {
        if (!f.a.trim()) return { ...base, error: "Enter a value." };
        const p = parseSiValue(f.a, f.unitType);
        if (!p) {
          // Same fallback as the Python backend: string equality on the raw value.
          const s = sqlStr(f.a.trim().toLowerCase());
          return { ...base, ok: true, numeric: false, where: `(lower(raw_value) = ${s} OR lower(coalesce(val_text, '')) = ${s})` };
        }
        const v = p.value;
        const delta = v !== 0 ? Math.abs(v) * EQ_TOL : 1e-12;
        return {
          ...base,
          ok: true,
          where: `val_min <= ${sqlNum(v + delta)} AND val_max >= ${sqlNum(v - delta)}`,
          target: { op: "eq", v },
        };
      }
      case "in": {
        const vals = f.values.map((v) => v.trim()).filter(Boolean);
        if (!vals.length) return { ...base, error: "Pick at least one value." };
        const list = vals.map((v) => sqlStr(v.toLowerCase())).join(", ");
        return { ...base, ok: true, where: `(lower(raw_value) IN (${list}) OR lower(coalesce(val_text, '')) IN (${list}))` };
      }
    }
  } catch (e) {
    return { ...base, error: (e as Error).message };
  }
}

export function exampleFor(unitType: string): string {
  const ex: Record<string, string> = {
    voltage: "3.3V or -1V",
    current: "500mA",
    resistance: "10kΩ or 10k",
    capacitance: "100nF",
    inductance: "4.7uH",
    frequency: "400kHz",
    power: "1/16W or 100mW",
    length: "1.0mm",
    temperature: "-40C",
    time: "10ns",
    percentage: "1%",
    decibel: "60dB",
    ratio: "50V/V",
    slew_rate: "2V/us",
  };
  return ex[unitType] ?? "a number";
}

export interface SearchSql {
  sql: string;
  compiled: CompiledFilter[];
  errors: string[];
}

export function partitionUrls(cat: ManifestCategory): { components: string; attrs: string } | null {
  if (!cat.in_stock) return null;
  return { components: dataUrl(cat.in_stock.components), attrs: dataUrl(cat.in_stock.attrs) };
}

const LIST_COLUMNS =
  "lcsc, lcsc_id, mfr_part, manufacturer, subcategory, package, library_type, is_basic, is_preferred, stock, price_1, price_10, price_100, price_1000, description";

function subcatPredicate(sub: string | null): string | null {
  return sub === null ? null : `subcategory = ${sqlStr(sub)}`;
}

/**
 * Build the list query. Only list columns are projected from the components Parquet
 * (never price_json / attrs_json), and attribute predicates hit the attrs Parquet,
 * which is sorted by attr_slug so DuckDB-Wasm can skip most row groups over HTTP Range.
 */
export function buildSearchSql(wb: Workbench, cat: ManifestCategory, opts: { limit: number; offset: number }): SearchSql {
  const urls = partitionUrls(cat);
  if (!urls) return { sql: "", compiled: [], errors: ["This category has no in-stock partition."] };
  const compiled = wb.filters.map(compileFilter);
  const errors = compiled.filter((c) => !c.ok && c.error).map((c) => `${c.filter.attrName}: ${c.error}`);
  const active = compiled.filter((c) => c.ok);

  const ctes: string[] = [];
  const sub = subcatPredicate(wb.subcategory);
  for (const c of active) {
    const conds = [`attr_slug = ${sqlStr(c.filter.attr)}`];
    if (sub) conds.push(sub);
    conds.push(c.where!);
    ctes.push(
      `f${c.index} AS (\n  SELECT lcsc, min(val_min) AS lo, max(val_max) AS hi, any_value(raw_value) AS raw\n  FROM read_parquet(${sqlStr(urls.attrs)})\n  WHERE ${conds.join("\n    AND ")}\n  GROUP BY lcsc\n)`,
    );
  }

  const pc = priceCol(wb.qty);
  const partWhere: string[] = [];
  if (sub) partWhere.push(sub);
  if (wb.minStock > 0) partWhere.push(`stock >= ${Math.floor(wb.minStock)}`);
  if (wb.library === "basic") partWhere.push("is_basic");
  else if (wb.library === "basic_or_preferred") partWhere.push("(is_basic OR is_preferred)");
  else if (wb.library === "extended") partWhere.push("library_type = 'Extended'");
  if (wb.pkg.trim()) partWhere.push(`package ILIKE ${sqlStr(`%${wb.pkg.trim()}%`)}`);
  const maxPrice = Number(wb.maxPrice);
  if (wb.maxPrice.trim() && Number.isFinite(maxPrice)) partWhere.push(`${pc} IS NOT NULL AND ${pc} <= ${sqlNum(maxPrice)}`);
  else if (wb.maxPrice.trim()) errors.push(`Max price: "${wb.maxPrice}" is not a number.`);

  ctes.push(
    `parts AS (\n  SELECT ${LIST_COLUMNS}\n  FROM read_parquet(${sqlStr(urls.components)})${partWhere.length ? `\n  WHERE ${partWhere.join("\n    AND ")}` : ""}\n)`,
  );

  const order: Record<SortBy, string> = {
    stock_desc: `p.stock DESC, p.is_basic DESC, p.price_1 ASC NULLS LAST`,
    price_asc: `p.${pc} ASC NULLS LAST, p.stock DESC`,
    basic_first: `p.is_basic DESC, p.is_preferred DESC, p.${pc} ASC NULLS LAST, p.stock DESC`,
  };

  const spanCols = active.map((c) => `f${c.index}.lo AS f${c.index}_lo, f${c.index}.hi AS f${c.index}_hi, f${c.index}.raw AS f${c.index}_raw`);
  const joins = active.map((c) => `JOIN f${c.index} ON f${c.index}.lcsc = p.lcsc`);
  const sql = [
    `-- ${wb.category}${wb.subcategory ? ` / ${wb.subcategory}` : ""}`,
    `WITH ${ctes.join(",\n")}`,
    `SELECT p.*${spanCols.length ? `,\n  ${spanCols.join(",\n  ")}` : ""},\n  count(*) OVER () AS total_matches`,
    `FROM parts p${joins.length ? `\n${joins.join("\n")}` : ""}`,
    `ORDER BY ${order[wb.sort]}`,
    `LIMIT ${opts.limit} OFFSET ${opts.offset}`,
  ].join("\n");
  return { sql, compiled, errors };
}

// ------------------------------------------------------------ agent interop

function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function cliFilter(f: ParamFilter): string | null {
  const a = canonicalForBackend(f.a, f.unitType);
  const b = canonicalForBackend(f.b, f.unitType);
  switch (f.op) {
    case "covers":
      return a && b ? `${f.attr}:covers:${a}..${b}` : null;
    case "min":
      return a ? `${f.attr}>=${a}` : null;
    case "max":
      return a ? `${f.attr}<=${a}` : null;
    case "eq":
      return a ? `${f.attr}=${a}` : null;
    case "in":
      return f.values.length ? `${f.attr}:in:${f.values.join(",")}` : null;
  }
}

export function buildCli(wb: Workbench, limit: number): string {
  const parts = ["lcsc-db search", `-c ${shq(wb.category)}`];
  if (wb.subcategory) parts.push(`-s ${shq(wb.subcategory)}`);
  if (wb.pkg.trim()) parts.push(`-p ${shq(wb.pkg.trim())}`);
  if (wb.library !== "all") parts.push(`--library ${wb.library}`);
  if (wb.minStock !== 1) parts.push(`--min-stock ${wb.minStock}`);
  if (wb.qty !== 1) parts.push(`--qty ${wb.qty}`);
  if (wb.maxPrice.trim()) parts.push(`--max-price ${wb.maxPrice.trim()}`);
  for (const f of wb.filters) {
    const e = cliFilter(f);
    if (e) parts.push(`-f ${shq(e)}`);
  }
  parts.push(`--sort ${wb.sort}`, `--limit ${limit}`);
  return parts.join(" \\\n  ");
}

/** Same shape as the MCP `search_parts` tool arguments (and `AttrFilter.from_dict`). */
export function buildFilterJson(wb: Workbench, limit: number): string {
  const filters = wb.filters
    .map((f) => {
      const a = canonicalForBackend(f.a, f.unitType);
      const b = canonicalForBackend(f.b, f.unitType);
      switch (f.op) {
        case "covers":
          return a && b ? { attr: f.attr, covers: [a, b] } : null;
        case "min":
          return a ? { attr: f.attr, min: a } : null;
        case "max":
          return a ? { attr: f.attr, max: a } : null;
        case "eq":
          return a ? { attr: f.attr, eq: a } : null;
        case "in":
          return f.values.length ? { attr: f.attr, in: f.values } : null;
      }
    })
    .filter(Boolean);
  const out: Record<string, unknown> = {
    category: wb.category,
    subcategory: wb.subcategory,
    package: wb.pkg.trim() || null,
    library_type: wb.library,
    min_stock: wb.minStock,
    price_qty: wb.qty,
    max_price: wb.maxPrice.trim() && Number.isFinite(Number(wb.maxPrice)) ? Number(wb.maxPrice) : null,
    filters,
    sort_by: wb.sort,
    limit,
  };
  return JSON.stringify(out, null, 2);
}

// ------------------------------------------------------------ quick search

export type QuickKind = "lcsc" | "prefix" | "keyword";

const QUICK_COLUMNS =
  "lcsc, lcsc_id, mfr_part, manufacturer, category, subcategory, package, library_type, is_basic, is_preferred, stock, price_1, price_10, price_100, price_1000, description";

function successor(s: string): string {
  const cps = Array.from(s);
  const last = cps.pop()!;
  return cps.join("") + String.fromCodePoint(last.codePointAt(0)! + 1);
}

export function quickSearchPlan(q: string, lookupUrl: string, limit = 100): { kind: QuickKind; sql: string }[] {
  const text = q.trim();
  if (!text) return [];
  const src = `read_parquet(${sqlStr(lookupUrl)})`;
  const tail = `ORDER BY is_basic DESC, is_preferred DESC, stock DESC\nLIMIT ${limit}`;
  if (/^C\d{2,}$/i.test(text)) {
    return [{ kind: "lcsc", sql: `SELECT ${QUICK_COLUMNS}, count(*) OVER () AS total_matches\nFROM ${src}\nWHERE lcsc = ${sqlStr(text.toUpperCase())}\nLIMIT 5` }];
  }
  const plans: { kind: QuickKind; sql: string }[] = [];
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 1 && text.length >= 2) {
    const up = text.toUpperCase();
    // The lookup file is sorted by mfr_part_upper: a half-open range prunes row groups.
    plans.push({
      kind: "prefix",
      sql: `SELECT ${QUICK_COLUMNS}, count(*) OVER () AS total_matches\nFROM ${src}\nWHERE mfr_part_upper >= ${sqlStr(up)} AND mfr_part_upper < ${sqlStr(successor(up))}\n${tail}`,
    });
  }
  const conds = tokens.map((t) => {
    const pat = sqlStr(`%${t}%`);
    return `(description ILIKE ${pat} OR mfr_part_upper LIKE ${sqlStr(`%${t.toUpperCase()}%`)} OR manufacturer ILIKE ${pat} OR package ILIKE ${pat})`;
  });
  plans.push({ kind: "keyword", sql: `SELECT ${QUICK_COLUMNS}, count(*) OVER () AS total_matches\nFROM ${src}\nWHERE ${conds.join("\n  AND ")}\n${tail}` });
  return plans;
}

// ------------------------------------------------------------ part detail

export function partRowSql(cat: ManifestCategory, lcsc: string, subcategory: string | null | undefined): string {
  const urls = partitionUrls(cat)!;
  const where = [`lcsc = ${sqlStr(lcsc)}`];
  // subcategory is the leading sort key of the components file: it prunes row groups.
  if (subcategory) where.unshift(`subcategory = ${sqlStr(subcategory)}`);
  return `SELECT lcsc, lcsc_id, mfr_part, manufacturer, category, subcategory, package, library_type,
  is_basic, is_preferred, joints, stock, price_1, price_10, price_100, price_1000,
  price_json, datasheet, description, attrs_json
FROM read_parquet(${sqlStr(urls.components)})
WHERE ${where.join(" AND ")}
LIMIT 1`;
}

export function partAttrsSql(cat: ManifestCategory, lcsc: string): string {
  const urls = partitionUrls(cat)!;
  return `SELECT attr_name, attr_slug, raw_value, unit_type, val_num, val_min, val_max, val_text
FROM read_parquet(${sqlStr(urls.attrs)})
WHERE lcsc = ${sqlStr(lcsc)}
ORDER BY attr_name`;
}

// ------------------------------------------------------------ attribute stats

export function attrStatsSql(category: string, subcategory: string | null): string {
  if (subcategory !== null) {
    return `SELECT attr_slug, attr_name, unit_type, part_count, numeric_count, min_val, max_val,
  p05_val, p50_val, p95_val, sample_values_json
FROM category_attr_stats
WHERE category = ${sqlStr(category)} AND subcategory = ${sqlStr(subcategory)}
ORDER BY part_count DESC, attr_slug`;
  }
  return `SELECT attr_slug,
  arg_max(attr_name, part_count) AS attr_name,
  arg_max(unit_type, part_count) AS unit_type,
  sum(part_count) AS part_count,
  sum(numeric_count) AS numeric_count,
  min(min_val) AS min_val, max(max_val) AS max_val,
  min(p05_val) AS p05_val, arg_max(p50_val, part_count) AS p50_val, max(p95_val) AS p95_val,
  arg_max(sample_values_json, part_count) AS sample_values_json
FROM category_attr_stats
WHERE category = ${sqlStr(category)}
GROUP BY attr_slug
ORDER BY part_count DESC, attr_slug`;
}

export function defaultOpFor(stat: AttrStat): Op {
  if (stat.numeric_count === 0) return "in";
  if (["voltage"].includes(stat.unit_type) && (stat.min_val ?? 0) < 0) return "covers";
  if (["temperature"].includes(stat.unit_type)) return "covers";
  return "min";
}

export function emptyFilterFor(stat: AttrStat): ParamFilter {
  return { id: newId(), attr: stat.attr_slug, attrName: stat.attr_name, unitType: stat.unit_type, op: defaultOpFor(stat), a: "", b: "", values: [] };
}
