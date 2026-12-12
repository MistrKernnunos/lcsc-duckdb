import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_EVENT_BYTES,
  TELEMETRY_OPT_OUT_KEY,
  aggregateEvents,
  createTelemetryTracker,
  isTelemetryOptedOut,
  parseEventBody,
  registerTelemetrySink,
  sanitizeEventPayload,
  setTelemetryOptOut,
  summarizeFilters,
  summarizeSqlQuery,
  type TelemetryEvent,
  type TelemetryEventInput,
} from "../src/telemetry.ts";
import worker, { type AnalyticsEngineDataPoint, type WorkerEnv } from "../worker/index.ts";

test("parseEventBody validates, sanitizes, truncates, and strips PII fields", () => {
  const fixedNow = () => new Date("2026-12-12T10:00:00.000Z");
  const raw = JSON.stringify({
    event_type: "parametric_search",
    category: "  Power Management\n\t",
    query_text: "a".repeat(250),
    filters: Array.from({ length: 20 }, (_, i) => `attr_${i}:eq:${"v".repeat(100)}`),
    lcsc_code: "6186",
    result_count: -4,
    duration_ms: 42.6,
    // PII / unknown fields that must be stripped
    ip: "203.0.113.42",
    cookie: "session=secret",
    user_id: "u123",
    ts: "1999-01-01T00:00:00.000Z", // server must override timestamp
  });

  const res = parseEventBody(raw, { now: fixedNow });
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.equal(res.event.event_type, "parametric_search");
  assert.equal(res.event.source, "web");
  assert.equal(res.event.ts, "2026-12-12T10:00:00.000Z");
  assert.equal(res.event.category, "Power Management");
  assert.equal(res.event.query_text?.length, 120);
  assert.equal(res.event.filters?.length, 12);
  assert.equal(res.event.filters?.[0]?.length, 80);
  assert.equal(res.event.lcsc_code, "C6186");
  assert.equal(res.event.result_count, 0);
  assert.equal(res.event.duration_ms, 43);
  assert.equal("ip" in res.event, false);
  assert.equal("cookie" in res.event, false);
  assert.equal("user_id" in res.event, false);
});

test("parseEventBody rejects oversized payloads, invalid JSON, and unknown event types", () => {
  const huge = JSON.stringify({ event_type: "quick_search", query_text: "x".repeat(MAX_EVENT_BYTES) });
  assert.equal(parseEventBody(huge).ok, false);
  assert.equal(parseEventBody("{bad json").ok, false);
  assert.equal(parseEventBody(JSON.stringify({ event_type: "bogus" })).ok, false);
  assert.equal(parseEventBody("").ok, false);
});

test("summarizeSqlQuery never leaks string literals and identifies catalog tables", () => {
  const sql = "SELECT * FROM components JOIN attrs USING (lcsc) WHERE description ILIKE '%my-secret-board%'";
  const summary = summarizeSqlQuery(sql);
  assert.equal(summary, "sql:components,attrs");
  assert.equal(summary.includes("my-secret-board"), false);
  assert.equal(summarizeSqlQuery("SHOW TABLES"), "sql:show");
});

test("summarizeFilters formats compact descriptors", () => {
  const out = summarizeFilters(
    [
      { attr: "output_voltage", op: "eq", a: "3.3V", b: "", values: [] },
      { attr: "vcm_common_mode_voltage", op: "covers", a: "-1V", b: "12V", values: [] },
      { attr: "dielectric", op: "in", a: "", b: "", values: ["X7R", "C0G"] },
    ],
    { subcategory: "LDO", library: "basic", pkg: "SOT-23", maxPrice: "0.5" },
  );
  assert.deepEqual(out, [
    "output_voltage:eq:3.3V",
    "vcm_common_mode_voltage:covers:-1V..12V",
    "dielectric:in:X7R,C0G",
    "subcategory:LDO",
    "library:basic",
    "pkg:SOT-23",
    "max_price:<=0.5",
  ]);
});

test("opt-out respects Do Not Track and localStorage flag", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };

  assert.equal(isTelemetryOptedOut(storage, { doNotTrack: null }), false);
  assert.equal(isTelemetryOptedOut(storage, { doNotTrack: "1" }), true);

  setTelemetryOptOut(true, storage);
  assert.equal(store.get(TELEMETRY_OPT_OUT_KEY), "1");
  assert.equal(isTelemetryOptedOut(storage, { doNotTrack: null }), true);

  setTelemetryOptOut(false, storage);
  assert.equal(store.has(TELEMETRY_OPT_OUT_KEY), false);
  assert.equal(isTelemetryOptedOut(storage, { doNotTrack: null }), false);
});

test("createTelemetryTracker debounces rapid searches, deduplicates consecutive events, and honors opt-out", () => {
  const sent: TelemetryEventInput[] = [];
  let optedOut = false;
  const timers = new Map<number, () => void>();
  let nextId = 1;

  const tracker = createTelemetryTracker({
    debounceMs: 800,
    isOptedOut: () => optedOut,
    send: (ev) => sent.push(ev),
    setTimer: (fn) => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id as number);
    },
  });

  // Rapid slider/search updates should collapse into the final one
  tracker.track({ event_type: "parametric_search", category: "Resistors", filters: ["resistance:eq:1k"], result_count: 10 });
  tracker.track({ event_type: "parametric_search", category: "Resistors", filters: ["resistance:eq:10k"], result_count: 25 });
  assert.equal(sent.length, 0);
  assert.equal(timers.size, 1);

  for (const fn of timers.values()) fn();
  timers.clear();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].filters, ["resistance:eq:10k"]);

  // Identical consecutive search is deduplicated
  tracker.track({ event_type: "parametric_search", category: "Resistors", filters: ["resistance:eq:10k"], result_count: 25 });
  tracker.flush();
  assert.equal(sent.length, 1);

  // Discrete events fire immediately
  tracker.track({ event_type: "preset_click", preset_id: "ldo", category: "Power Management" });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].event_type, "preset_click");

  // Opt-out suppresses all subsequent events
  optedOut = true;
  tracker.track({ event_type: "part_view", lcsc_code: "C6186" }, { immediate: true });
  assert.equal(sent.length, 2);
});

test("aggregateEvents computes counts, rankings, daily buckets, and zero-result searches", () => {
  const now = new Date("2026-12-12T12:00:00.000Z");
  const events: TelemetryEvent[] = [
    sanitizeEventPayload(
      { event_type: "quick_search", query_text: "INA240", result_count: 4, ts: "2026-12-11T09:00:00.000Z" },
      { preserveTs: true },
    )!,
    sanitizeEventPayload(
      { event_type: "quick_search", query_text: "ina240", result_count: 4, ts: "2026-12-12T08:00:00.000Z" },
      { preserveTs: true },
    )!,
    sanitizeEventPayload(
      { event_type: "quick_search", query_text: "unicorn-ic", result_count: 0, ts: "2026-12-12T09:00:00.000Z" },
      { preserveTs: true },
    )!,
    sanitizeEventPayload(
      {
        event_type: "parametric_search",
        category: "Power Management",
        filters: ["output_voltage:eq:3.3V", "output_current:min:10A"],
        result_count: 0,
        ts: "2026-12-12T10:00:00.000Z",
      },
      { preserveTs: true },
    )!,
    sanitizeEventPayload(
      { event_type: "preset_click", preset_id: "ldo", category: "Power Management", ts: "2026-12-12T10:05:00.000Z" },
      { preserveTs: true },
    )!,
    sanitizeEventPayload(
      { event_type: "part_view", lcsc_code: "C6186", category: "Power Management", ts: "2026-12-12T10:10:00.000Z" },
      { preserveTs: true },
    )!,
    // Older than 7-day window
    sanitizeEventPayload(
      { event_type: "quick_search", query_text: "old-query", result_count: 0, ts: "2026-11-01T00:00:00.000Z" },
      { preserveTs: true },
    )!,
  ];

  const summary = aggregateEvents(events, 7, now);
  assert.equal(summary.total_events, 6);
  assert.equal(summary.window_days, 7);
  assert.deepEqual(summary.by_event_type, {
    quick_search: 3,
    parametric_search: 1,
    preset_click: 1,
    part_view: 1,
  });
  assert.deepEqual(summary.top_queries[0], { value: "ina240", count: 2 });
  assert.deepEqual(summary.top_categories[0], { value: "Power Management", count: 3 });
  assert.deepEqual(summary.top_presets[0], { value: "ldo", count: 1 });
  assert.deepEqual(summary.top_parts[0], { value: "C6186", count: 1 });
  assert.equal(summary.zero_result_searches.length, 2);
  assert.deepEqual(summary.daily_counts, [
    { date: "2026-12-11", count: 1 },
    { date: "2026-12-12", count: 5 },
  ]);
});

test("Cloudflare Worker handles POST /api/events, token-protected summary, and static asset passthrough", async () => {
  const writtenPoints: AnalyticsEngineDataPoint[] = [];
  const waitUntilPromises: Promise<unknown>[] = [];
  const d1Bindings: unknown[][] = [];

  const env: WorkerEnv = {
    ASSETS: {
      fetch: async (req) => new Response(`asset:${new URL(typeof req === "string" ? req : req.url).pathname}`),
    },
    SEARCH_ANALYTICS: {
      writeDataPoint: (pt) => {
        if (pt) writtenPoints.push(pt);
      },
    },
    ANALYTICS_DB: {
      prepare: (_sql) => ({
        bind: (...vals: unknown[]) => ({
          bind: () => {
            throw new Error("unexpected nested bind");
          },
          run: async () => {
            d1Bindings.push(vals);
            return { success: true };
          },
          all: async () => ({ results: [] }),
        }),
        run: async () => ({ success: true }),
        all: async () => ({ results: [] }),
      }),
    },
    ANALYTICS_ADMIN_TOKEN: "secret-token-123",
  };

  const ctx = {
    waitUntil: (p: Promise<unknown>) => {
      waitUntilPromises.push(p);
    },
  };

  // Static asset passthrough
  const assetRes = await worker.fetch(new Request("https://example.com/index.html"), env, ctx);
  assert.equal(await assetRes.text(), "asset:/index.html");

  // POST /api/events with sendBeacon text/plain
  const postRes = await worker.fetch(
    new Request("https://example.com/api/events", {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({
        event_type: "quick_search",
        query_text: "TPS62840",
        result_count: 3,
        duration_ms: 19,
      }),
    }),
    env,
    ctx,
  );
  assert.equal(postRes.status, 202);
  assert.equal(postRes.headers.get("cache-control"), "no-store");
  await Promise.all(waitUntilPromises);
  assert.equal(writtenPoints.length, 1);
  assert.deepEqual(writtenPoints[0].indexes, ["quick_search"]);
  assert.equal(writtenPoints[0].blobs?.[1], "TPS62840");
  assert.deepEqual(writtenPoints[0].doubles, [3, 19]);
  assert.equal(d1Bindings.length, 1);

  // Reject malformed JSON with 400
  const badRes = await worker.fetch(
    new Request("https://example.com/api/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad",
    }),
    env,
    ctx,
  );
  assert.equal(badRes.status, 400);

  // Summary requires token when ANALYTICS_ADMIN_TOKEN is set
  const unauth = await worker.fetch(new Request("https://example.com/api/analytics/summary?days=7"), env, ctx);
  assert.equal(unauth.status, 401);

  const authHeader = await worker.fetch(
    new Request("https://example.com/api/analytics/summary?days=7", {
      headers: { Authorization: "Bearer secret-token-123" },
    }),
    env,
    ctx,
  );
  assert.equal(authHeader.status, 200);
  const summaryJson = (await authHeader.json()) as { window_days: number; total_events: number };
  assert.equal(summaryJson.window_days, 7);
  assert.equal(summaryJson.total_events, 0);

  const authQuery = await worker.fetch(
    new Request("https://example.com/api/analytics/summary?days=14&token=secret-token-123"),
    env,
    ctx,
  );
  assert.equal(authQuery.status, 200);
});

test("registerTelemetrySink receives dispatched events and unsubscribes cleanly", () => {
  const received: TelemetryEventInput[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 202 })) as typeof fetch;

  const unsubscribe = registerTelemetrySink((ev) => {
    received.push(ev);
  });

  try {
    const tracker = createTelemetryTracker({
      isOptedOut: () => false,
    });
    tracker.track({ event_type: "part_view", lcsc_code: "C6186", category: "Power Management" });
    assert.equal(received.length, 1);
    assert.equal(received[0].lcsc_code, "C6186");

    unsubscribe();
    tracker.track({ event_type: "part_view", lcsc_code: "C1525", category: "Capacitors" });
    assert.equal(received.length, 1);
  } finally {
    unsubscribe();
    globalThis.fetch = originalFetch;
  }
});

test("Cloudflare Worker proxies /ingest/* to PostHog EU/US hosts and strips cookies", async () => {
  const calls: Array<{ url: string; method: string; cookie: string | null; host: string | null }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? "GET",
      cookie: headers.get("cookie"),
      host: headers.get("host"),
    });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  const envEu: WorkerEnv = {
    ASSETS: { fetch: async () => new Response("asset", { status: 200 }) },
  };
  const envUs: WorkerEnv = {
    ASSETS: { fetch: async () => new Response("asset", { status: 200 }) },
    POSTHOG_REGION: "us",
  };
  const ctx = { waitUntil: () => {} };

  try {
    const resCapture = await worker.fetch(
      new Request("https://parts.example.com/ingest/e/?v=3", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: "session=secret" },
        body: JSON.stringify({ event: "quick_search" }),
      }),
      envEu,
      ctx,
    );
    assert.equal(resCapture.status, 200);
    assert.equal(calls[0].url, "https://eu.i.posthog.com/e/?v=3");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].cookie, null);
    assert.equal(calls[0].host, "eu.i.posthog.com");

    const resStaticUs = await worker.fetch(
      new Request("https://parts.example.com/ingest/static/array.js"),
      envUs,
      ctx,
    );
    assert.equal(resStaticUs.status, 200);
    assert.equal(calls[1].url, "https://us-assets.i.posthog.com/static/array.js");
    assert.equal(calls[1].host, "us-assets.i.posthog.com");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
