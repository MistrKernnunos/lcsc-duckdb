/**
 * Cloudflare Worker for lcsc-duckdb web:
 *   - Serves Vite static assets via `env.ASSETS.fetch(request)`
 *   - `POST /api/events` ingests privacy-friendly search/usage events into
 *     Workers Analytics Engine (`env.SEARCH_ANALYTICS`) and/or D1 (`env.ANALYTICS_DB`)
 *   - `GET /api/analytics/summary?days=7` returns aggregated search insights from D1
 *
 * Self-contained ambient Cloudflare types keep zero external npm dependencies.
 */

import {
  MAX_EVENT_BYTES,
  clampWindowDays,
  emptyAnalyticsSummary,
  parseEventBody,
  type AnalyticsSummary,
  type CountItem,
  type DailyCount,
  type EventType,
  type ZeroResultItem,
} from "../src/telemetry.ts";

export interface FetcherLike {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface AnalyticsEngineDataPoint {
  blobs?: string[];
  doubles?: number[];
  indexes?: string[];
}

export interface AnalyticsEngineDatasetLike {
  writeDataPoint(event?: AnalyticsEngineDataPoint): void;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  run(): Promise<unknown>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface WorkerEnv {
  ASSETS: FetcherLike;
  SEARCH_ANALYTICS?: AnalyticsEngineDatasetLike;
  ANALYTICS_DB?: D1DatabaseLike;
  ANALYTICS_ADMIN_TOKEN?: string;
  /** PostHog cloud region for the first-party `/ingest/*` reverse proxy ("eu" or "us"). Defaults to "eu". */
  POSTHOG_REGION?: string;
}

const NO_STORE_JSON_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...NO_STORE_JSON_HEADERS, ...extraHeaders },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function isAllowedContentType(header: string | null): boolean {
  if (!header) return true;
  const mediaType = header.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "" || mediaType === "application/json" || mediaType === "text/plain";
}

function isAuthorizedSummary(request: Request, url: URL, env: WorkerEnv): boolean {
  const expected = env.ANALYTICS_ADMIN_TOKEN?.trim();
  if (!expected) return true;

  const auth = request.headers.get("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (bearer && constantTimeEqual(bearer, expected)) return true;

  const queryToken = url.searchParams.get("token")?.trim() ?? "";
  if (queryToken && constantTimeEqual(queryToken, expected)) return true;

  return false;
}

async function handlePostEvent(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionContextLike,
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405, { Allow: "POST" });
  }
  if (!isAllowedContentType(request.headers.get("content-type"))) {
    return jsonResponse({ ok: false, error: "Unsupported content type" }, 400);
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_EVENT_BYTES) {
    return jsonResponse({ ok: false, error: `Payload exceeds ${MAX_EVENT_BYTES} bytes` }, 400);
  }

  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return jsonResponse({ ok: false, error: "Failed to read request body" }, 400);
  }

  const parsed = parseEventBody(bodyText, { source: "web" });
  if (!parsed.ok) {
    return jsonResponse({ ok: false, error: parsed.error }, 400);
  }

  const event = parsed.event;

  if (env.SEARCH_ANALYTICS) {
    try {
      const filtersSummary = (event.filters ?? []).join(" | ").slice(0, 256);
      env.SEARCH_ANALYTICS.writeDataPoint({
        indexes: [event.event_type],
        blobs: [
          event.category ?? "",
          event.query_text ?? "",
          filtersSummary,
          event.preset_id ?? "",
          event.lcsc_code ?? "",
        ],
        doubles: [event.result_count ?? -1, event.duration_ms ?? 0],
      });
    } catch {
      // Never block event ingestion on Analytics Engine errors
    }
  }

  if (env.ANALYTICS_DB) {
    const insert = env.ANALYTICS_DB.prepare(
      `INSERT INTO search_events
         (ts, event_type, source, category, query_text, filters_json, preset_id, lcsc_code, result_count, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        event.ts,
        event.event_type,
        event.source,
        event.category ?? null,
        event.query_text ?? null,
        event.filters?.length ? JSON.stringify(event.filters) : null,
        event.preset_id ?? null,
        event.lcsc_code ?? null,
        event.result_count ?? null,
        event.duration_ms ?? null,
      )
      .run()
      .catch(() => {});
    ctx.waitUntil(insert);
  }

  return jsonResponse({ ok: true }, 202);
}

async function queryD1Summary(db: D1DatabaseLike, days: number): Promise<AnalyticsSummary> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();

  const [typesRes, queriesRes, categoriesRes, filtersRes, presetsRes, partsRes, zerosRes, dailyRes] =
    await Promise.all([
      db
        .prepare(
          `SELECT event_type, COUNT(*) AS count
           FROM search_events
           WHERE ts >= ?
           GROUP BY event_type`,
        )
        .bind(cutoff)
        .all<{ event_type: string; count: number }>(),
      db
        .prepare(
          `SELECT lower(trim(query_text)) AS value, COUNT(*) AS count
           FROM search_events
           WHERE ts >= ? AND query_text IS NOT NULL AND trim(query_text) != '' AND event_type != 'copy_export'
           GROUP BY lower(trim(query_text))
           ORDER BY count DESC, value ASC
           LIMIT 20`,
        )
        .bind(cutoff)
        .all<CountItem>(),
      db
        .prepare(
          `SELECT category AS value, COUNT(*) AS count
           FROM search_events
           WHERE ts >= ? AND category IS NOT NULL AND category != ''
           GROUP BY category
           ORDER BY count DESC, value ASC
           LIMIT 20`,
        )
        .bind(cutoff)
        .all<CountItem>(),
      db
        .prepare(
          `SELECT filters_json, COUNT(*) AS count
           FROM search_events
           WHERE ts >= ? AND filters_json IS NOT NULL
           GROUP BY filters_json
           ORDER BY count DESC
           LIMIT 2000`,
        )
        .bind(cutoff)
        .all<{ filters_json: string; count: number }>(),
      db
        .prepare(
          `SELECT preset_id AS value, COUNT(*) AS count
           FROM search_events
           WHERE ts >= ? AND preset_id IS NOT NULL AND preset_id != ''
           GROUP BY preset_id
           ORDER BY count DESC, value ASC
           LIMIT 20`,
        )
        .bind(cutoff)
        .all<CountItem>(),
      db
        .prepare(
          `SELECT lcsc_code AS value, COUNT(*) AS count
           FROM search_events
           WHERE ts >= ? AND lcsc_code IS NOT NULL AND lcsc_code != ''
           GROUP BY lcsc_code
           ORDER BY count DESC, value ASC
           LIMIT 20`,
        )
        .bind(cutoff)
        .all<CountItem>(),
      db
        .prepare(
          `SELECT event_type, category, lower(trim(query_text)) AS query_text, filters_json,
                  COUNT(*) AS count, MAX(ts) AS last_seen
           FROM search_events
           WHERE ts >= ? AND result_count = 0 AND event_type IN ('quick_search', 'parametric_search')
           GROUP BY event_type, category, lower(trim(query_text)), filters_json
           ORDER BY count DESC, last_seen DESC
           LIMIT 20`,
        )
        .bind(cutoff)
        .all<{
          event_type: EventType;
          category: string | null;
          query_text: string | null;
          filters_json: string | null;
          count: number;
          last_seen: string;
        }>(),
      db
        .prepare(
          `SELECT substr(ts, 1, 10) AS date, COUNT(*) AS count
           FROM search_events
           WHERE ts >= ?
           GROUP BY substr(ts, 1, 10)
           ORDER BY date ASC`,
        )
        .bind(cutoff)
        .all<DailyCount>(),
    ]);

  const by_event_type: Record<string, number> = {};
  let total_events = 0;
  for (const row of typesRes.results) {
    const n = Number(row.count) || 0;
    by_event_type[row.event_type] = n;
    total_events += n;
  }

  const filterCounts = new Map<string, number>();
  for (const row of filtersRes.results) {
    const cnt = Number(row.count) || 0;
    try {
      const parsed = JSON.parse(row.filters_json);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string" && item.trim()) {
            const key = item.trim();
            filterCounts.set(key, (filterCounts.get(key) ?? 0) + cnt);
          }
        }
      }
    } catch {
      // Skip malformed JSON
    }
  }

  const top_filters: CountItem[] = [...filterCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20)
    .map(([value, count]) => ({ value, count }));

  const zero_result_searches: ZeroResultItem[] = zerosRes.results.map((row) => {
    const item: ZeroResultItem = {
      event_type: row.event_type,
      count: Number(row.count) || 0,
      last_seen: row.last_seen,
    };
    if (row.category) item.category = row.category;
    if (row.query_text) item.query_text = row.query_text;
    if (row.filters_json) {
      try {
        const parsed = JSON.parse(row.filters_json);
        if (Array.isArray(parsed) && parsed.length) {
          item.filters = parsed.filter((x): x is string => typeof x === "string");
        }
      } catch {
        // Ignore malformed JSON
      }
    }
    return item;
  });

  return {
    total_events,
    window_days: days,
    by_event_type,
    top_queries: queriesRes.results.map((r) => ({ value: r.value, count: Number(r.count) || 0 })),
    top_categories: categoriesRes.results.map((r) => ({ value: r.value, count: Number(r.count) || 0 })),
    top_filters,
    top_presets: presetsRes.results.map((r) => ({ value: r.value, count: Number(r.count) || 0 })),
    top_parts: partsRes.results.map((r) => ({ value: r.value, count: Number(r.count) || 0 })),
    zero_result_searches,
    daily_counts: dailyRes.results.map((r) => ({ date: r.date, count: Number(r.count) || 0 })),
    configured: true,
  };
}

async function handleGetSummary(request: Request, url: URL, env: WorkerEnv): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405, { Allow: "GET" });
  }
  if (!isAuthorizedSummary(request, url, env)) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }

  const days = clampWindowDays(url.searchParams.get("days"), 7);
  if (!env.ANALYTICS_DB) {
    return jsonResponse(emptyAnalyticsSummary(days, false), 200);
  }

  try {
    const summary = await queryD1Summary(env.ANALYTICS_DB, days);
    return jsonResponse(summary, 200);
  } catch {
    return jsonResponse({ ok: false, error: "Analytics query failed" }, 500);
  }
}

function posthogHosts(regionRaw: string | undefined): { apiHost: string; assetsHost: string } {
  const region = regionRaw?.trim().toLowerCase() === "us" ? "us" : "eu";
  return {
    apiHost: `${region}.i.posthog.com`,
    assetsHost: `${region}-assets.i.posthog.com`,
  };
}

async function handlePostHogProxy(request: Request, url: URL, env: WorkerEnv): Promise<Response> {
  const { apiHost, assetsHost } = posthogHosts(env.POSTHOG_REGION);
  const subPath = url.pathname.slice("/ingest".length) || "/";
  const isStatic = subPath.startsWith("/static/");
  const targetHost = isStatic ? assetsHost : apiHost;

  const targetUrl = new URL(url.toString());
  targetUrl.protocol = "https:";
  targetUrl.hostname = targetHost;
  targetUrl.port = "";
  targetUrl.pathname = subPath;

  const headers = new Headers(request.headers);
  headers.set("host", targetHost);
  headers.delete("cookie");

  const init: RequestInit = {
    method: request.method,
    headers,
    redirect: "manual",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
  }

  return fetch(targetUrl.toString(), init);
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContextLike): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/events") {
      return handlePostEvent(request, env, ctx);
    }
    if (url.pathname === "/api/analytics/summary") {
      return handleGetSummary(request, url, env);
    }
    if (url.pathname === "/ingest" || url.pathname.startsWith("/ingest/")) {
      return handlePostHogProxy(request, url, env);
    }
    return env.ASSETS.fetch(request);
  },
};
