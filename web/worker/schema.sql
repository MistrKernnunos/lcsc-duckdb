-- Privacy-friendly search analytics schema for Cloudflare D1.
-- Zero PII: stores no IP addresses, cookies, user IDs, or browser fingerprints.

CREATE TABLE IF NOT EXISTS search_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  event_type TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'web',
  category TEXT,
  query_text TEXT,
  filters_json TEXT,
  preset_id TEXT,
  lcsc_code TEXT,
  result_count INTEGER,
  duration_ms INTEGER
);

CREATE INDEX IF NOT EXISTS idx_search_events_ts
  ON search_events (ts);

CREATE INDEX IF NOT EXISTS idx_search_events_type_ts
  ON search_events (event_type, ts);

CREATE INDEX IF NOT EXISTS idx_search_events_category_ts
  ON search_events (category, ts);

CREATE INDEX IF NOT EXISTS idx_search_events_zero_results
  ON search_events (result_count, event_type, ts);
