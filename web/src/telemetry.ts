/**
 * Privacy-friendly search & usage telemetry for lcsc-duckdb web + Worker + Vite dev.
 *
 * Zero PII: no IP addresses, cookies, user IDs, or browser fingerprints.
 * Respects navigator.doNotTrack === "1" and localStorage opt-out.
 *
 * This module has zero runtime imports so it can be shared directly by:
 *   - browser client (`web/src/App.tsx`)
 *   - Cloudflare Worker (`web/worker/index.ts`)
 *   - Vite local dev/preview middleware (`web/vite.config.ts`)
 *   - Node unit tests (`node --experimental-strip-types --test`)
 */

export const EVENT_TYPES = [
  "quick_search",
  "parametric_search",
  "preset_click",
  "part_view",
  "sql_query",
  "copy_export",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];
export type EventSource = "web" | "cli" | "mcp";

export const MAX_EVENT_BYTES = 4096;
export const MAX_CATEGORY_LEN = 100;
export const MAX_QUERY_LEN = 120;
export const MAX_PRESET_LEN = 64;
export const MAX_LCSC_LEN = 24;
export const MAX_FILTERS = 12;
export const MAX_FILTER_LEN = 80;
export const TELEMETRY_OPT_OUT_KEY = "lcsc_db_telemetry_opt_out";

export interface TelemetryEventInput {
  event_type: EventType;
  category?: string;
  query_text?: string;
  filters?: string[];
  preset_id?: string;
  lcsc_code?: string;
  result_count?: number;
  duration_ms?: number;
  source?: EventSource;
}

export interface TelemetryEvent extends TelemetryEventInput {
  source: EventSource;
  ts: string;
}

export interface CountItem {
  value: string;
  count: number;
}

export interface ZeroResultItem {
  event_type: EventType;
  category?: string;
  query_text?: string;
  filters?: string[];
  count: number;
  last_seen: string;
}

export interface DailyCount {
  date: string;
  count: number;
}

export interface AnalyticsSummary {
  total_events: number;
  window_days: number;
  by_event_type: Record<string, number>;
  top_queries: CountItem[];
  top_categories: CountItem[];
  top_filters: CountItem[];
  top_presets: CountItem[];
  top_parts: CountItem[];
  zero_result_searches: ZeroResultItem[];
  daily_counts: DailyCount[];
  configured?: boolean;
}

export type ParseEventResult =
  | { ok: true; event: TelemetryEvent }
  | { ok: false; error: string };

const EVENT_TYPE_SET = new Set<string>(EVENT_TYPES);
const SOURCE_SET = new Set<string>(["web", "cli", "mcp"]);
const CTRL_RE = /[\x00-\x1f\x7f]+/g;

const KNOWN_SQL_TABLES = [
  "components",
  "component_attrs",
  "attrs",
  "lookup",
  "category_stats",
  "category_attr_stats",
  "meta",
  "v_in_stock",
  "v_basic",
  "v_preferred_or_basic",
] as const;

const TABLE_REGEXES = KNOWN_SQL_TABLES.map((name) => ({
  name,
  re: new RegExp(`\\b${name}\\b`, "i"),
}));

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function cleanText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(CTRL_RE, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, maxLen);
}

function cleanNonNegInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < 0) return 0;
  return Math.round(value);
}

function cleanLcsc(value: unknown): string | undefined {
  const cleaned = cleanText(value, MAX_LCSC_LEN);
  if (!cleaned) return undefined;
  const upper = cleaned.toUpperCase();
  if (/^C?\d{1,12}$/.test(upper)) {
    return upper.startsWith("C") ? upper : `C${upper}`;
  }
  return upper;
}

export function sanitizeEventPayload(
  raw: unknown,
  opts?: { now?: () => Date; source?: EventSource; preserveTs?: boolean },
): TelemetryEvent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const eventType = obj.event_type;
  if (typeof eventType !== "string" || !EVENT_TYPE_SET.has(eventType)) return null;

  const resolvedSource: EventSource =
    opts?.source ??
    (typeof obj.source === "string" && SOURCE_SET.has(obj.source)
      ? (obj.source as EventSource)
      : "web");

  const now = opts?.now ? opts.now() : new Date();
  const ts =
    opts?.preserveTs && typeof obj.ts === "string" && !Number.isNaN(Date.parse(obj.ts))
      ? new Date(obj.ts).toISOString()
      : now.toISOString();

  const event: TelemetryEvent = {
    event_type: eventType as EventType,
    source: resolvedSource,
    ts,
  };

  const category = cleanText(obj.category, MAX_CATEGORY_LEN);
  if (category) event.category = category;

  const queryText = cleanText(obj.query_text, MAX_QUERY_LEN);
  if (queryText) event.query_text = queryText;

  if (Array.isArray(obj.filters)) {
    const cleanFilters: string[] = [];
    for (const item of obj.filters) {
      const f = cleanText(item, MAX_FILTER_LEN);
      if (f && cleanFilters.length < MAX_FILTERS) {
        cleanFilters.push(f);
      }
    }
    if (cleanFilters.length) event.filters = cleanFilters;
  }

  const presetId = cleanText(obj.preset_id, MAX_PRESET_LEN);
  if (presetId) event.preset_id = presetId;

  const lcscCode = cleanLcsc(obj.lcsc_code);
  if (lcscCode) event.lcsc_code = lcscCode;

  const resultCount = cleanNonNegInt(obj.result_count);
  if (resultCount !== undefined) event.result_count = resultCount;

  const durationMs = cleanNonNegInt(obj.duration_ms);
  if (durationMs !== undefined) event.duration_ms = durationMs;

  return event;
}

export function parseEventBody(
  rawText: string,
  opts?: { now?: () => Date; source?: EventSource },
): ParseEventResult {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, error: "Empty event payload" };
  }
  if (utf8ByteLength(rawText) > MAX_EVENT_BYTES) {
    return { ok: false, error: `Payload exceeds ${MAX_EVENT_BYTES} bytes` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "Malformed JSON" };
  }
  const event = sanitizeEventPayload(parsed, { now: opts?.now, source: opts?.source ?? "web" });
  if (!event) {
    return { ok: false, error: "Invalid event_type or payload structure" };
  }
  return { ok: true, event };
}

/**
 * Produce a safe, bounded, literal-free summary of a SQL query for analytics
 * (e.g. "sql:components,attrs" or "sql:lookup") so arbitrary SQL text is not logged.
 */
export function summarizeSqlQuery(sql: string): string {
  const cleaned = (sql || "").replace(CTRL_RE, " ").trim();
  if (!cleaned) return "sql";
  const withoutStrings = cleaned.replace(/'(?:''|[^'])*'/g, "''");
  const found: string[] = [];
  for (const t of TABLE_REGEXES) {
    if (t.re.test(withoutStrings)) found.push(t.name);
  }
  if (found.length) return `sql:${found.join(",")}`.slice(0, MAX_QUERY_LEN);
  const verb = withoutStrings.split(/\s+/, 1)[0]?.toLowerCase() ?? "";
  if (/^[a-z]{2,16}$/.test(verb)) return `sql:${verb}`.slice(0, MAX_QUERY_LEN);
  return "sql";
}

export interface FilterLike {
  attr: string;
  op: string;
  a: string;
  b: string;
  values: string[];
}

export function summarizeFilters(
  filters: FilterLike[],
  extra?: {
    subcategory?: string | null;
    library?: string;
    pkg?: string;
    maxPrice?: string;
  },
): string[] {
  const out: string[] = [];
  const push = (s: string) => {
    const cleaned = cleanText(s, MAX_FILTER_LEN);
    if (cleaned && out.length < MAX_FILTERS) out.push(cleaned);
  };

  for (const f of filters) {
    const attr = f.attr.trim();
    if (!attr) continue;
    const a = f.a.trim();
    const b = f.b.trim();
    switch (f.op) {
      case "covers":
        if (a && b) push(`${attr}:covers:${a}..${b}`);
        break;
      case "min":
        if (a) push(`${attr}:min:${a}`);
        break;
      case "max":
        if (a) push(`${attr}:max:${a}`);
        break;
      case "eq":
        if (a) push(`${attr}:eq:${a}`);
        break;
      case "in":
        if (f.values.length) push(`${attr}:in:${f.values.slice(0, 6).join(",")}`);
        break;
      default:
        if (a) push(`${attr}:${f.op}:${a}`);
        break;
    }
  }

  if (extra?.subcategory) push(`subcategory:${extra.subcategory}`);
  if (extra?.library && extra.library !== "all") push(`library:${extra.library}`);
  if (extra?.pkg && extra.pkg.trim()) push(`pkg:${extra.pkg.trim()}`);
  if (extra?.maxPrice && extra.maxPrice.trim()) push(`max_price:<=${extra.maxPrice.trim()}`);

  return out;
}

export function clampWindowDays(raw: string | number | null | undefined, fallback = 7): number {
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(365, Math.floor(n));
}

export function emptyAnalyticsSummary(windowDays = 7, configured = true): AnalyticsSummary {
  return {
    total_events: 0,
    window_days: windowDays,
    by_event_type: {},
    top_queries: [],
    top_categories: [],
    top_filters: [],
    top_presets: [],
    top_parts: [],
    zero_result_searches: [],
    daily_counts: [],
    configured,
  };
}

function topCounts(map: Map<string, number>, limit = 20): CountItem[] {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([value, count]) => ({ value, count }));
}

export function aggregateEvents(
  events: TelemetryEvent[],
  windowDays = 7,
  now = new Date(),
  topN = 20,
): AnalyticsSummary {
  const days = clampWindowDays(windowDays, 7);
  const cutoffMs = now.getTime() - days * 86_400_000;

  const byEventType: Record<string, number> = {};
  const queries = new Map<string, number>();
  const categories = new Map<string, number>();
  const filtersMap = new Map<string, number>();
  const presets = new Map<string, number>();
  const parts = new Map<string, number>();
  const daily = new Map<string, number>();
  const zeroMap = new Map<string, ZeroResultItem>();

  let total = 0;

  for (const ev of events) {
    if (!EVENT_TYPE_SET.has(ev.event_type)) continue;
    const t = Date.parse(ev.ts);
    if (Number.isNaN(t) || t < cutoffMs) continue;

    total += 1;
    byEventType[ev.event_type] = (byEventType[ev.event_type] ?? 0) + 1;

    const day = ev.ts.slice(0, 10);
    if (day.length === 10) daily.set(day, (daily.get(day) ?? 0) + 1);

    if (ev.query_text && ev.event_type !== "copy_export") {
      const qKey = ev.query_text.trim().toLowerCase();
      if (qKey) queries.set(qKey, (queries.get(qKey) ?? 0) + 1);
    }

    if (ev.category) {
      categories.set(ev.category, (categories.get(ev.category) ?? 0) + 1);
    }

    if (ev.filters?.length) {
      for (const f of ev.filters) {
        if (f) filtersMap.set(f, (filtersMap.get(f) ?? 0) + 1);
      }
    }

    if (ev.preset_id) {
      presets.set(ev.preset_id, (presets.get(ev.preset_id) ?? 0) + 1);
    }

    if (ev.lcsc_code) {
      parts.set(ev.lcsc_code, (parts.get(ev.lcsc_code) ?? 0) + 1);
    }

    if (
      (ev.event_type === "quick_search" || ev.event_type === "parametric_search") &&
      ev.result_count === 0
    ) {
      const qNorm = ev.query_text?.trim().toLowerCase() || undefined;
      const fList = ev.filters?.length ? ev.filters : undefined;
      const key = JSON.stringify([ev.event_type, ev.category ?? "", qNorm ?? "", fList ?? []]);
      const existing = zeroMap.get(key);
      if (existing) {
        existing.count += 1;
        if (ev.ts > existing.last_seen) existing.last_seen = ev.ts;
      } else {
        const item: ZeroResultItem = {
          event_type: ev.event_type,
          count: 1,
          last_seen: ev.ts,
        };
        if (ev.category) item.category = ev.category;
        if (qNorm) item.query_text = qNorm;
        if (fList) item.filters = [...fList];
        zeroMap.set(key, item);
      }
    }
  }

  const zero_result_searches = [...zeroMap.values()]
    .sort((a, b) => b.count - a.count || b.last_seen.localeCompare(a.last_seen))
    .slice(0, topN);

  const daily_counts = [...daily.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, count]) => ({ date, count }));

  return {
    total_events: total,
    window_days: days,
    by_event_type: byEventType,
    top_queries: topCounts(queries, topN),
    top_categories: topCounts(categories, topN),
    top_filters: topCounts(filtersMap, topN),
    top_presets: topCounts(presets, topN),
    top_parts: topCounts(parts, topN),
    zero_result_searches,
    daily_counts,
    configured: true,
  };
}

// ------------------------------------------------------------ opt-out & privacy

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface NavigatorLike {
  doNotTrack?: string | null;
  sendBeacon?: (url: string, data?: BodyInit | null) => boolean;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function defaultNavigator(): NavigatorLike | null {
  return typeof navigator !== "undefined" ? navigator : null;
}

export function isDoNotTrackEnabled(nav: NavigatorLike | null = defaultNavigator()): boolean {
  return nav?.doNotTrack === "1";
}

export function isTelemetryOptedOut(
  storage: Pick<StorageLike, "getItem"> | null = defaultStorage(),
  nav: NavigatorLike | null = defaultNavigator(),
): boolean {
  if (isDoNotTrackEnabled(nav)) return true;
  try {
    return storage?.getItem(TELEMETRY_OPT_OUT_KEY) === "1";
  } catch {
    return false;
  }
}

export function setTelemetryOptOut(
  optOut: boolean,
  storage: Pick<StorageLike, "setItem" | "removeItem"> | null = defaultStorage(),
): void {
  try {
    if (!storage) return;
    if (optOut) storage.setItem(TELEMETRY_OPT_OUT_KEY, "1");
    else storage.removeItem(TELEMETRY_OPT_OUT_KEY);
  } catch {
    // Ignore storage errors (e.g. private browsing quota)
  }
}

// ------------------------------------------------------------ client tracker

export function sendEventBeacon(
  payload: TelemetryEventInput,
  endpoint = "/api/events",
): void {
  const sanitized = sanitizeEventPayload(payload, { source: "web" });
  if (!sanitized) return;
  // Server assigns authoritative timestamp; omit ts on wire to keep payload minimal
  const { ts: _ts, ...wire } = sanitized;
  const body = JSON.stringify(wire);
  if (utf8ByteLength(body) > MAX_EVENT_BYTES) return;

  try {
    const nav = defaultNavigator();
    if (nav?.sendBeacon) {
      const queued = nav.sendBeacon(endpoint, body);
      if (queued) return;
    }
  } catch {
    // Fall back to fetch
  }

  try {
    if (typeof fetch === "function") {
      void fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // Never surface telemetry errors to users
  }
}

export interface TrackerOptions {
  debounceMs?: number;
  isOptedOut?: () => boolean;
  send?: (payload: TelemetryEventInput) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface TelemetryTracker {
  track: (input: TelemetryEventInput, opts?: { immediate?: boolean }) => void;
  flush: () => void;
  cancel: () => void;
}

function eventSignature(ev: TelemetryEvent): string {
  return JSON.stringify([
    ev.event_type,
    ev.category ?? "",
    ev.query_text ?? "",
    ev.filters ?? [],
    ev.preset_id ?? "",
    ev.lcsc_code ?? "",
    ev.result_count ?? null,
  ]);
}

export type TelemetrySink = (payload: TelemetryEventInput) => void;

const extraSinks = new Set<TelemetrySink>();

/** Register an extra client-side analytics sink (e.g. PostHog). Returns an unsubscribe function. */
export function registerTelemetrySink(sink: TelemetrySink): () => void {
  extraSinks.add(sink);
  return () => {
    extraSinks.delete(sink);
  };
}

function dispatchToSinks(payload: TelemetryEventInput): void {
  sendEventBeacon(payload);
  for (const sink of extraSinks) {
    try {
      sink(payload);
    } catch {
      // Never let third-party analytics errors interfere with search
    }
  }
}

export function createTelemetryTracker(options?: TrackerOptions): TelemetryTracker {
  const debounceMs = options?.debounceMs ?? 800;
  const checkOptOut = options?.isOptedOut ?? (() => isTelemetryOptedOut());
  const send = options?.send ?? dispatchToSinks;
  const setTimer = options?.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options?.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let lastSentSig: string | null = null;
  let pendingTimer: unknown = null;
  let pendingEvent: TelemetryEvent | null = null;

  const emitNow = (ev: TelemetryEvent) => {
    if (checkOptOut()) return;
    const sig = eventSignature(ev);
    if (sig === lastSentSig) return;
    lastSentSig = sig;
    const { ts: _ts, ...wire } = ev;
    send(wire);
  };

  const cancel = () => {
    if (pendingTimer !== null) {
      clearTimer(pendingTimer);
      pendingTimer = null;
    }
    pendingEvent = null;
  };

  const flush = () => {
    if (pendingEvent) {
      const ev = pendingEvent;
      cancel();
      emitNow(ev);
    }
  };

  const track = (input: TelemetryEventInput, opts?: { immediate?: boolean }) => {
    if (checkOptOut()) return;
    const sanitized = sanitizeEventPayload(input, { source: "web" });
    if (!sanitized) return;

    const shouldDebounce =
      !opts?.immediate &&
      (sanitized.event_type === "parametric_search" || sanitized.event_type === "quick_search");

    if (!shouldDebounce) {
      emitNow(sanitized);
      return;
    }

    cancel();
    pendingEvent = sanitized;
    pendingTimer = setTimer(() => {
      const ev = pendingEvent;
      pendingTimer = null;
      pendingEvent = null;
      if (ev) emitNow(ev);
    }, debounceMs);
  };

  return { track, flush, cancel };
}

export const telemetry = createTelemetryTracker();

// ------------------------------------------------------------ summary client

export type SummaryFetchResult =
  | { status: "ok"; summary: AnalyticsSummary }
  | { status: "unauthorized" }
  | { status: "unavailable"; message: string };

export async function fetchAnalyticsSummary(
  days = 7,
  token?: string,
): Promise<SummaryFetchResult> {
  const safeDays = clampWindowDays(days, 7);
  const headers: Record<string, string> = {};
  if (token && token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  try {
    const res = await fetch(`/api/analytics/summary?days=${safeDays}`, {
      headers,
      cache: "no-store",
    });
    if (res.status === 401 || res.status === 403) {
      return { status: "unauthorized" };
    }
    if (!res.ok) {
      return { status: "unavailable", message: `Analytics endpoint returned HTTP ${res.status}.` };
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      return {
        status: "unavailable",
        message: "Analytics endpoint is not enabled on this host.",
      };
    }
    const data = (await res.json()) as AnalyticsSummary;
    if (typeof data?.total_events !== "number") {
      return { status: "unavailable", message: "Unexpected analytics summary format." };
    }
    return { status: "ok", summary: data };
  } catch {
    return { status: "unavailable", message: "Could not reach /api/analytics/summary." };
  }
}
