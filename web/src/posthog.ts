/**
 * Optional, privacy-first PostHog integration for lcsc-duckdb web.
 *
 * - Inactive (zero network requests AND zero JS downloaded) unless `VITE_POSTHOG_KEY` is set.
 * - Defaults to PostHog EU Cloud (`https://eu.i.posthog.com`) with cookieless
 *   in-memory persistence (`persistence: "memory"`, `person_profiles: "identified_only"`),
 *   no autocapture, and session replay off unless `VITE_POSTHOG_SESSION_REPLAY=true`.
 * - Set `VITE_POSTHOG_HOST=/ingest` in production to route through the Cloudflare
 *   Worker first-party reverse proxy (`web/worker/index.ts`).
 * - Mirrors every debounced/deduplicated search event from `telemetry.ts` and stays
 *   in lockstep with `navigator.doNotTrack` and the footer `Analytics: On/Off` toggle.
 */

import type { PostHog } from "posthog-js";
import {
  isTelemetryOptedOut,
  registerTelemetrySink,
  type TelemetryEventInput,
} from "./telemetry";

const DEFAULT_API_HOST = "https://eu.i.posthog.com";
const DEFAULT_EU_UI_HOST = "https://eu.posthog.com";
const DEFAULT_US_UI_HOST = "https://us.posthog.com";

let posthogClient: PostHog | null = null;
let started = false;
let pendingOptOut: boolean | null = null;
let unregisterSink: (() => void) | null = null;

export interface PostHogConfig {
  key: string;
  apiHost: string;
  uiHost: string;
  sessionReplay: boolean;
  app: string;
}

export function readPostHogConfig(env: Record<string, string | undefined> = import.meta.env): PostHogConfig | null {
  const key = env.VITE_POSTHOG_KEY?.trim();
  if (!key) return null;

  const apiHost = env.VITE_POSTHOG_HOST?.trim() || DEFAULT_API_HOST;
  const explicitUiHost = env.VITE_POSTHOG_UI_HOST?.trim();
  const uiHost =
    explicitUiHost ||
    (apiHost.includes("us.i.posthog.com") || apiHost.includes("us.posthog.com")
      ? DEFAULT_US_UI_HOST
      : DEFAULT_EU_UI_HOST);
  const sessionReplay = env.VITE_POSTHOG_SESSION_REPLAY === "true";
  const app = env.VITE_POSTHOG_APP?.trim() || "partscope";

  return { key, apiHost, uiHost, sessionReplay, app };
}

export function toPostHogProperties(payload: TelemetryEventInput, app = "partscope"): Record<string, unknown> {
  const props: Record<string, unknown> = {
    app,
    source: payload.source ?? "web",
  };
  if (payload.category) props.category = payload.category;
  if (payload.query_text) props.query_text = payload.query_text;
  if (payload.filters && payload.filters.length > 0) {
    props.filters = payload.filters;
    props.filter_count = payload.filters.length;
  }
  if (payload.preset_id) props.preset_id = payload.preset_id;
  if (payload.lcsc_code) props.lcsc_code = payload.lcsc_code;
  if (typeof payload.result_count === "number") {
    props.result_count = payload.result_count;
    props.zero_results = payload.result_count === 0;
  }
  if (typeof payload.duration_ms === "number") {
    props.duration_ms = payload.duration_ms;
  }
  return props;
}

export function initPostHog(): boolean {
  if (started || typeof window === "undefined") return started;
  const cfg = readPostHogConfig();
  if (!cfg) return false;

  started = true;
  const pendingEvents: TelemetryEventInput[] = [];
  unregisterSink = registerTelemetrySink((payload) => {
    if (isTelemetryOptedOut()) return;
    if (posthogClient) {
      posthogClient.capture(payload.event_type, toPostHogProperties(payload, cfg.app));
    } else if (pendingEvents.length < 20) {
      pendingEvents.push(payload);
    }
  });

  void import("posthog-js")
    .then((mod) => {
      const ph = mod.default;
      const optedOut = pendingOptOut ?? isTelemetryOptedOut();
      ph.init(cfg.key, {
        api_host: cfg.apiHost,
        ui_host: cfg.uiHost,
        persistence: "memory",
        person_profiles: "identified_only",
        respect_dnt: true,
        autocapture: false,
        capture_pageview: true,
        capture_pageleave: true,
        disable_session_recording: !cfg.sessionReplay,
        opt_out_capturing_by_default: optedOut,
      });
      ph.register({ app: cfg.app });
      posthogClient = ph;
      if (!optedOut && !isTelemetryOptedOut()) {
        for (const ev of pendingEvents.splice(0)) {
          ph.capture(ev.event_type, toPostHogProperties(ev, cfg.app));
        }
      } else {
        pendingEvents.length = 0;
      }
    })
    .catch(() => {
      // Never block or surface errors if PostHog fails to load
      pendingEvents.length = 0;
    });

  return true;
}

export function setPostHogOptOut(optedOut: boolean): void {
  pendingOptOut = optedOut;
  if (!posthogClient) return;
  try {
    if (optedOut) {
      posthogClient.opt_out_capturing();
    } else {
      posthogClient.opt_in_capturing();
    }
  } catch {
    // Ignore PostHog SDK errors
  }
}

export function isPostHogEnabled(): boolean {
  return started;
}

export function teardownPostHogForTest(): void {
  unregisterSink?.();
  unregisterSink = null;
  posthogClient = null;
  pendingOptOut = null;
  started = false;
}
