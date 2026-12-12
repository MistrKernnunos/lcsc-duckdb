---
name: lcsc-duckdb
description: Parametric LCSC/JLCPCB electronic component search and BOM optimization using `lcsc-duckdb` (DuckDB catalog built from Jan Mrázek's `yaqwsx/jlcparts`). Use whenever searching for parts on LCSC/JLCPCB, finding cheaper, smaller, higher-stock, or JLCPCB Basic/Preferred alternatives, filtering components by electrical/mechanical ranges (common-mode voltage, supply voltage, operating temperature, height, pitch, bandwidth, capacitance, resistance, Rds(on), package, price at quantity), inspecting part specs, or auditing a BOM against the 5.9M-part catalog via MCP tools, CLI (`lcsc-db`), Python API, or read-only DuckDB SQL.
---

# LCSC / JLCPCB Parametric Search (`lcsc-duckdb`)

Search the local DuckDB catalog built from Jan Mrázek's `yaqwsx/jlcparts` (5.9M+ components, 30M+ parsed SI attributes, zero scraping). Every numeric attribute is normalized into SI base units with explicit `val_min` and `val_max` bounds, making range-covering queries (`-1 V` to `+12 V`, `-40 °C` to `+85 °C`) and multi-constraint SQL trivial and sub-second.

Use **MCP tools** (`lcsc-duckdb` server) when registered, or the **`lcsc-db` CLI** (`uv run lcsc-db ... --json`) when running in a shell. Both hit the exact same DuckDB engine (`~/.local/share/lcsc-duckdb/lcsc_catalog.duckdb` or `$LCSC_DUCKDB_PATH`).

---

## Core Workflow (Never Guess Attribute Names)

### 1. Check catalog status
- MCP: `catalog_stats()`
- CLI: `lcsc-db stats --json`

If the database does not exist yet (or is stale), build/refresh it from the prebuilt `yaqwsx/jlcparts` archive (no LCSC scraping):
- MCP: `sync_catalog(source="yaqwsx", min_stock=0)`
- CLI: `lcsc-db sync --source yaqwsx --min-stock 0` (or `--source cdfer` if `7z` is unavailable)

### 2. Discover exact categories and attribute slugs first
LCSC attribute names vary by subcategory (for example, `vcm_common_mode_voltage` on current-sense amps vs. `rated_voltage` on MLCCs). Always inspect them before filtering:

- MCP:
  1. `list_categories(query="Current Sense")`
  2. `describe_attributes(category="Amplifiers", subcategory="Current Sense")`
- CLI:
  1. `lcsc-db categories "Current Sense" --json`
  2. `lcsc-db attrs -s "Current Sense" --json`

`describe_attributes` reads precomputed `category_attr_stats` in <1 ms and returns each attribute's exact `attr_slug`, `unit_type`, SI `min_val` / `max_val` / `p05_val` / `p50_val` / `p95_val`, and top `sample_values`.

### 3. Filter with SI units and range operators
Prefer `search_parts` / `lcsc-db search` for standard parametric queries, and `query_sql` / `lcsc-db sql` for complex multi-attribute joins, `PIVOT`, `QUALIFY` Pareto frontiers, or batch BOM audits.

**Choosing the right range operator (critical):**
- **`covers: [lo, hi]`** (`val_min <= lo AND val_max >= hi`) — **use for operating ranges!**
  - Example: phase node swings `-1 V` to `+12 V` → `{"attr": "vcm_common_mode_voltage", "covers": ["-1V", "12V"]}`.
  - *Trap to avoid:* using `min: "-1V"` checks `val_max >= -1`, which wrongly matches `0V~120V` parts! Always use `covers` when a part's range must span an interval.
- **`within: [lo, hi]`** (`val_min >= lo AND val_max <= hi`) — part's value/range must stay strictly inside `[lo, hi]`.
- **`overlaps: [lo, hi]`** (`val_max >= lo AND val_min <= hi`) — any overlap with `[lo, hi]`.
- **`min` / `max`** — scalar floor (`bandwidth >= 400kHz`) or ceiling (`height <= 1.0mm`, `vos_input_offset_voltage <= 100uV`).
- **`val_min_le` / `val_min_ge` / `val_max_le` / `val_max_ge`** — explicit endpoint constraints when you only care about one side of a range (e.g., `val_min_le: "-2V"`).
- **`eq`** (with optional `tol_pct`) — exact SI value (`"10kΩ"`, `"100nF"`) or exact string.
- **`in` / `contains`** — enum or substring match (`{"attr": "temperature_coefficient", "in": ["X7R", "C0G"]}`).

All numeric filter values accept either raw SI floats or SI strings (`"10kΩ"`, `"100nF"`, `"1.5mm"`, `"500kHz"`, `"1/16W"`, `"-40C"`).

**CLI filter syntax (`-f` is repeatable):**
```bash
lcsc-db search -s "Current Sense" \
  -f "vcm_common_mode_voltage:covers:-1V..12V" \
  -f "bandwidth>=400kHz" \
  --max-price 2.5 --qty 10 --sort price_asc --json
```
Supported forms: `attr:covers:lo..hi`, `attr:within:lo..hi`, `attr:overlaps:lo..hi`, `attr:in:A,B`, `attr:contains:sub`, `attr>=val`, `attr<=val`, `attr=val`, `attr~sub`.

### 4. Inspect shortlisted parts before recommending
- MCP: `get_part(lcsc="C2060769")`
- CLI: `lcsc-db part C2060769 --json`

Verify:
1. **Exact package & pin count (`package`, `joints`)** — confirm footprint compatibility.
2. **All parsed + raw attributes** — check test conditions (`@10V, 3A`, `@1kHz`) and qualitative flags (`features`, bidirectional vs. unidirectional, top vs. bottom contact).
3. **JLCPCB assembly tier (`library_type`) & pricing at target volume** — `Basic` has $0 feeder setup fee; `Extended` incurs a $3/unique-part fee at JLCPCB; `Preferred` sits in between. Use `library_type="basic_or_preferred"` or `sort_by="basic_first"` when optimizing BOM cost.
4. **Stock margin & snapshot age** — `lcsc-duckdb` reflects the daily `yaqwsx/jlcparts` snapshot (`catalog_stats().meta.built_at`). Prefer parts with comfortable stock (`min_stock >= 100` for prototypes, higher for production), and flag low-stock candidates so the user checks live availability before ordering.

---

## When to Drop Directly Into `query_sql`

Use `query_sql` (read-only DuckDB, `enable_external_access=false`) whenever you want:
- **Pareto frontiers** — e.g., cheapest in-stock part per package or per voltage rating (`QUALIFY ROW_NUMBER() OVER (...) = 1`).
- **Batch BOM checks** — join a list of `C`-codes or MPNs via `VALUES (...)` against `components` in one query.
- **Cross-attribute sorting** — sort results by an attribute's SI value (e.g., lowest `val_max` height or lowest `rds_on`) rather than just price or stock.
- **Uncategorized parts** — some rows in upstream catalogs have `category = 'Uncategorized'`; query them cleanly via `description ILIKE` + `component_attrs` or `attrs_json`.

See [references/sql-recipes.md](references/sql-recipes.md) for the complete DuckDB schema and copy-paste SQL templates.

---

## Common Gotchas
- **Missing attributes filter parts out:** Every `filters` entry requires that attribute row to exist on the part. If a search returns surprisingly few matches, drop one filter or check `part_count` in `describe_attributes` — many LCSC listings omit secondary specs and only put them in `description`.
- **Default `min_stock` is `1`:** Pass `min_stock=0` when looking up specs of an out-of-stock or third-party-sourced part (available when synced from `yaqwsx`).
- **SI base units in raw SQL:** `length` is in **meters** (`1.0 mm = 1e-3`), `capacitance` in **farads** (`100 nF = 1e-7`), `frequency` in **Hz** (`1 MHz = 1e6`), `power` in **watts** (`62.5 mW = 0.0625`), `temperature` in **°C**. When using `search_parts`, SI strings handle conversion automatically; in raw `query_sql`, always write SI base values.
