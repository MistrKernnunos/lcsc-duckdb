# lcsc-duckdb

DuckDB-powered parametric LCSC/JLCPCB component search engine with **SI unit & range-covering filters**, **sandboxed read-only SQL access**, a **CLI (`lcsc-db`)**, a **Python API**, and an **MCP server (`lcsc-db-mcp`)** — built directly on Jan Mrázek's [`yaqwsx/jlcparts`](https://github.com/yaqwsx/jlcparts) and [`CDFER/jlcpcb-parts-database`](https://github.com/CDFER/jlcpcb-parts-database).

**Zero scraping:** ingests only the prebuilt open SQLite catalogs (`cdfer` ~600k in-stock parts, `yaqwsx` full ~7M catalog, or any local SQLite file).

---

## Why DuckDB + Range Bounds?

On LCSC's web UI, filtering numeric ranges (like *"common-mode input range must cover −1 V to +12 V"* or *"mated height ≤ 1.0 mm and pitch = 0.5 mm"*) is painful because ranges are stored as messy strings (`"-4V~80V"`, `"-40℃~+125℃"`, `"1.0mm"`).

`lcsc-duckdb` runs Jan Mrázek's `jlcparts` attribute normalizers plus a generic SI range fallback parser and stores every numeric attribute in **SI base units** with explicit `val_min` and `val_max` bounds (for scalars, `val_min = val_max = val_num`):

* **Range-covering query** (*must cover [−1 V, +12 V]*): `val_min <= -1.0 AND val_max >= 12.0`
* **Scalar floor/ceiling** (*bandwidth ≥ 500 kHz, height ≤ 1.0 mm*): `val_max >= 5e5`, `val_min <= 1e-3`
* **DuckDB zonemaps:** `components` and `component_attrs` are pre-sorted so multi-attribute range queries and full analytical SQL (`PIVOT`, `QUALIFY`, Pareto cost/spec frontiers) run in milliseconds.

---

## Quick Start

```bash
uv sync

# 1. Download & build DuckDB from Jan Mrázek's full yaqwsx/jlcparts catalog (default, requires 7z)
uv run lcsc-db sync

# Or use CDFER's pre-filtered in-stock subset (no 7z needed)
uv run lcsc-db sync --source cdfer

# Optional: keep only in-stock parts during ingestion
uv run lcsc-db sync --source yaqwsx --min-stock 1

# Optional: also export ZSTD Parquet files for sharing across machines
uv run lcsc-db export-parquet ./parquet_export
```

Default database path: `~/.local/share/lcsc-duckdb/lcsc_catalog.duckdb` (override with `--db PATH` or `LCSC_DUCKDB_PATH`).

---

## CLI Examples (`lcsc-db`)

```bash
# Catalog overview
uv run lcsc-db stats

# Discover categories & exact attribute slugs + SI min/max bounds
uv run lcsc-db categories "Amplifier"
uv run lcsc-db attrs -c "Amplifiers" -s "Current Sense"

# Parametric range search with SI units
uv run lcsc-db search \
  -c "Amplifiers" -s "Current Sense" \
  -f "common_mode_voltage_range:covers:-1V..12V" \
  -f "bandwidth>=500kHz" \
  --max-price 4.0 --sort price_asc

# Basic 0402 10kΩ 1% resistors
uv run lcsc-db search -c "Resistors" -p 0402 --library basic \
  -f "resistance=10kΩ" --sort price_asc --json

# Inspect one part's parsed SI attributes & price breaks
uv run lcsc-db part C2060769

# Arbitrary sandboxed read-only DuckDB SQL
uv run lcsc-db sql "
  SELECT c.lcsc, c.mfr_part, c.package, c.stock, c.price_1, a.raw_value
  FROM components c
  JOIN component_attrs a ON a.lcsc = c.lcsc
  WHERE c.subcategory ILIKE '%Current Sense%'
    AND a.attr_slug LIKE '%common_mode%'
    AND a.val_min <= -1 AND a.val_max >= 12
    AND c.stock >= 100
  ORDER BY c.price_1 ASC
  LIMIT 15
"
```

---

## Python API

```python
from lcsc_duckdb import CatalogDB

db = CatalogDB()
attrs = db.describe_attributes(category="Amplifiers", subcategory="Current Sense")
res = db.search(
    category="Amplifiers",
    subcategory="Current Sense",
    filters=[
        {"attr": "common_mode_voltage_range", "covers": ["-1V", "12V"]},
        {"attr": "bandwidth", "min": "500kHz"},
    ],
    sort_by="price_asc",
)
sql_res = db.query_sql("SELECT category, COUNT(*) AS n FROM v_in_stock GROUP BY 1 ORDER BY 2 DESC LIMIT 10")
```

---

## MCP Server (`lcsc-db-mcp`)

Register in Claude Code, Codex, Antigravity, or any MCP client:

```json
{
  "mcpServers": {
    "lcsc-duckdb": {
      "command": "uv",
      "args": [
        "--directory", "/path/to/lcsc-duckdb",
        "run", "lcsc-db-mcp"
      ]
    }
  }
}
```

Exposed MCP tools:
* `catalog_stats` — DB freshness, part/attribute counts
* `list_categories` — category/subcategory tree with stock & Basic/Preferred counts
* `describe_attributes` — exact `attr_slug`, `unit_type`, SI `min_val`/`max_val`/quantiles, and top sample values
* `search_parts` — structured parametric search (`covers`, `within`, `overlaps`, `min`, `max`, `eq`, `tol_pct`, `val_min_le`, `val_max_ge`, `in`, `contains`)
* `get_part` — full component record, all price breaks, and all parsed SI attributes
* `query_sql` — sandboxed read-only DuckDB SQL (`enable_external_access=false`, single read-only statement guard)
* `sync_catalog` — download/rebuild DuckDB from prebuilt `cdfer` or `yaqwsx` archives

---

## Agent Skill (`skills/lcsc-duckdb/`)

This repository ships a cross-agent skill in [`skills/lcsc-duckdb/SKILL.md`](skills/lcsc-duckdb/SKILL.md) (plus DuckDB SQL recipes in [`skills/lcsc-duckdb/references/sql-recipes.md`](skills/lcsc-duckdb/references/sql-recipes.md)) teaching agents the discovery → range-filter → SQL → BOM-audit workflow.

Install into Claude Code / Codex / Antigravity:

```bash
# Via skills CLI
npx skills add MistrKernnunos/lcsc-duckdb

# Or symlink from a local clone
ln -s /path/to/lcsc-duckdb/skills/lcsc-duckdb ~/.agents/skills/lcsc-duckdb
ln -s ~/.agents/skills/lcsc-duckdb ~/.claude/skills/lcsc-duckdb
ln -s ~/.agents/skills/lcsc-duckdb ~/.codex/skills/lcsc-duckdb
```

---

## DuckDB Schema

* `components` — `lcsc`, `lcsc_id`, `mfr_part`, `manufacturer`, `category`, `subcategory`, `package`, `library_type`, `is_basic`, `is_preferred`, `joints`, `stock`, `price_1`, `price_10`, `price_100`, `price_1000`, `price_json`, `datasheet`, `lcsc_url`, `description`, `attrs_json`, `source`
* `component_attrs` — `lcsc`, `category`, `subcategory`, `attr_name`, `attr_slug`, `raw_name`, `raw_value`, `unit_type`, `val_num`, `val_min`, `val_max`, `val_text`
* `category_stats` — per-(category, subcategory) counts
* `category_attr_stats` — precomputed per-(category, subcategory, attr_slug) SI bounds, quantiles (`p05`, `p50`, `p95`), and top sample values
* Views: `v_in_stock`, `v_basic`, `v_preferred_or_basic`

---

## Web App (Partscope), CI/CD & Daily Catalog Sync

The `web/` directory hosts **Partscope** (with the Spec-O-Matic PS–05 landing page and DuckDB-Wasm workbench), a Cloudflare Worker (`web/worker/index.ts`) for privacy-friendly search analytics (`/api/events`, `/api/analytics/summary`), and optional PostHog support (`VITE_POSTHOG_KEY`, direct or via `/ingest/*` / shared gateway Worker).

### GitHub Actions Workflows

| Workflow | Trigger | What it does |
|---|---|---|
| `.github/workflows/ci.yml` | Pull requests / reusable | Runs `uv run pytest`, `npm --prefix web test`, strict Worker `tsc`, production Vite build, and Cloudflare 25 MiB per-asset check. |
| `.github/workflows/deploy.yml` | Push to `main` / manual | Re-runs `ci.yml`, then builds `web/` and deploys to Cloudflare Workers via `wrangler deploy`. |
| `.github/workflows/update-catalog.yml` | Daily `04:00 UTC` / manual | Syncs `yaqwsx` (or `cdfer`) into DuckDB, runs `lcsc-db export-web`, verifies Parquet integrity, and uploads to Cloudflare R2 (Parquets first, then `manifest.json`, then prune). |

### Required GitHub Secrets & Variables

* **Cloudflare Workers deploy (`deploy.yml`):**
  * Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
  * Variables (optional): `DATA_BASE_URL` (e.g. `https://data.lcsc-db.dev`), `SITE_URL`, `POSTHOG_KEY`, `POSTHOG_HOST` (e.g. `/ingest` or your shared gateway Worker URL), `POSTHOG_UI_HOST` (`https://eu.posthog.com`), `POSTHOG_REGION` (`eu` / `us`), `POSTHOG_APP` (`partscope`)
* **Daily R2 catalog refresh (`update-catalog.yml`):**
  * Secrets: `R2_ENDPOINT` (`https://<account-id>.r2.cloudflarestorage.com`), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
  * Variable: `R2_BUCKET` (e.g. `lcsc-duckdb-data`)

### License & Attribution

Code in this repository is MIT-licensed ([LICENSE](LICENSE)). Catalog data is built from Jan Mrázek's [`yaqwsx/jlcparts`](https://github.com/yaqwsx/jlcparts) (MIT) and optional CDFER archives — zero LCSC scraping. Not affiliated with LCSC or JLCPCB.
