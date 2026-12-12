# DuckDB Schema & SQL Recipes for `lcsc-duckdb`

All queries run through `query_sql` / `lcsc-db sql` in sandboxed read-only DuckDB (`SELECT`, `WITH`, `FROM`, `PIVOT`, `QUALIFY`, `SUMMARIZE`, `DESCRIBE`, `SHOW`).

## Schema Summary

```sql
components (
  lcsc VARCHAR, lcsc_id BIGINT, mfr_part VARCHAR, manufacturer VARCHAR,
  category VARCHAR, subcategory VARCHAR, package VARCHAR,
  library_type VARCHAR,       -- 'Basic' | 'Preferred' | 'Extended'
  is_basic BOOLEAN, is_preferred BOOLEAN,
  joints BIGINT, stock BIGINT,
  price_1 DOUBLE, price_10 DOUBLE, price_100 DOUBLE, price_1000 DOUBLE,
  price_json VARCHAR, datasheet VARCHAR, lcsc_url VARCHAR,
  description VARCHAR, attrs_json VARCHAR, source VARCHAR
)

component_attrs (
  lcsc VARCHAR, category VARCHAR, subcategory VARCHAR,
  attr_name VARCHAR, attr_slug VARCHAR,
  raw_name VARCHAR, raw_value VARCHAR,
  unit_type VARCHAR,          -- voltage, current, resistance, capacitance, inductance,
                              -- frequency, power, length, temperature, time, percentage,
                              -- decibel, decibel_milliwatt, count, string, identifier, ...
  val_num DOUBLE,             -- scalar SI base value (NULL for ranges/strings)
  val_min DOUBLE,             -- lower SI bound (= val_num for scalars)
  val_max DOUBLE,             -- upper SI bound (= val_num for scalars)
  val_text VARCHAR
)

category_stats (category, subcategory, total_parts, in_stock_parts, basic_parts, preferred_parts)
category_attr_stats (category, subcategory, attr_slug, attr_name, unit_type,
                     part_count, numeric_count, min_val, max_val, p05_val, p50_val, p95_val, sample_values_json)
-- Views: v_in_stock, v_basic, v_preferred_or_basic
```

**SI base units reminder:** `length` = meters (`1 mm = 1e-3`), `capacitance` = farads (`100 nF = 1e-7`), `inductance` = henries (`4.7 uH = 4.7e-6`), `resistance` = ohms (`10 kΩ = 1e4`), `frequency` = Hz (`500 kHz = 5e5`), `current` = amps (`100 mA = 0.1`), `voltage` = volts, `power` = watts, `temperature` = °C.

---

## Recipe 1: Multi-constraint range cover + scalar filter (sorted by price)

Find in-stock current-sense amplifiers whose common-mode range covers `-1 V` to `+12 V`, with bandwidth `>= 400 kHz` and CMRR `>= 100 dB`:

```sql
WITH vcm AS (
  SELECT lcsc, raw_value AS vcm_raw, val_min AS vcm_min, val_max AS vcm_max
  FROM component_attrs
  WHERE attr_slug = 'vcm_common_mode_voltage'
    AND val_min <= -1.0 AND val_max >= 12.0
),
bw AS (
  SELECT lcsc, raw_value AS bw_raw, val_max AS bw_hz
  FROM component_attrs
  WHERE attr_slug = 'bandwidth' AND val_max >= 400e3
),
cmrr AS (
  SELECT lcsc, raw_value AS cmrr_raw, val_max AS cmrr_db
  FROM component_attrs
  WHERE attr_slug = 'common_mode_rejection_ratio_cmrr' AND val_max >= 100
)
SELECT
  c.lcsc, c.mfr_part, c.package, c.stock, c.price_1, c.price_10,
  vcm.vcm_raw, bw.bw_raw, cmrr.cmrr_raw
FROM components c
JOIN vcm  USING (lcsc)
JOIN bw   USING (lcsc)
LEFT JOIN cmrr USING (lcsc)
WHERE c.stock >= 100
ORDER BY c.price_1 ASC NULLS LAST
LIMIT 20;
```

---

## Recipe 2: Cheapest in-stock part per package (Pareto via `QUALIFY`)

Pick the lowest-cost in-stock candidate in each distinct package (great for comparing `SOT-23-5` vs `SOT-23-8` vs `SOIC-8` vs `QFN`):

```sql
SELECT
  c.package, c.lcsc, c.mfr_part, c.library_type, c.stock, c.price_1, a.raw_value AS vcm
FROM components c
JOIN component_attrs a USING (lcsc)
WHERE c.subcategory ILIKE '%Current Sense%'
  AND a.attr_slug = 'vcm_common_mode_voltage'
  AND a.val_min <= -1.0 AND a.val_max >= 12.0
  AND c.stock >= 200
QUALIFY ROW_NUMBER() OVER (PARTITION BY c.package ORDER BY c.price_1 ASC NULLS LAST) <= 2
ORDER BY c.price_1 ASC NULLS LAST;
```

---

## Recipe 3: Find JLCPCB Basic/Preferred MLCCs by capacitance, voltage, dielectric, and package

```sql
WITH cap AS (
  SELECT lcsc, raw_value AS cap_raw
  FROM component_attrs
  WHERE attr_slug = 'capacitance' AND val_min <= 10.1e-6 AND val_max >= 9.9e-6
),
vrat AS (
  SELECT lcsc, raw_value AS v_raw
  FROM component_attrs
  WHERE attr_slug = 'rated_voltage' AND val_max >= 25.0
),
diel AS (
  SELECT lcsc, raw_value AS diel_raw
  FROM component_attrs
  WHERE attr_slug = 'temperature_coefficient' AND raw_value IN ('X7R', 'X5R', 'C0G')
)
SELECT c.lcsc, c.mfr_part, c.package, c.library_type, c.stock, c.price_10, cap_raw, v_raw, diel_raw
FROM v_preferred_or_basic c
JOIN cap  USING (lcsc)
JOIN vrat USING (lcsc)
JOIN diel USING (lcsc)
WHERE c.package IN ('0603', '0805')
ORDER BY c.is_basic DESC, c.price_10 ASC
LIMIT 20;
```

---

## Recipe 4: Low-profile connector search (pitch + pin count + max height)

First check exact slugs with `describe_attributes(category="Connectors", subcategory="FPC")`, then combine:

```sql
SELECT c.lcsc, c.mfr_part, c.manufacturer, c.package, c.stock, c.price_10, c.attrs_json
FROM v_in_stock c
WHERE c.category = 'Connectors'
  AND c.subcategory ILIKE '%FPC%'
  AND EXISTS (
    SELECT 1 FROM component_attrs a
    WHERE a.lcsc = c.lcsc AND a.attr_slug = 'pitch' AND a.val_min <= 0.51e-3 AND a.val_max >= 0.49e-3
  )
  AND EXISTS (
    SELECT 1 FROM component_attrs a
    WHERE a.lcsc = c.lcsc AND a.attr_slug LIKE '%height%' AND a.val_min <= 1.05e-3
  )
  AND c.stock >= 500
ORDER BY c.price_10 ASC NULLS LAST
LIMIT 20;
```

---

## Recipe 5: Batch BOM audit (stock, library type, and unit price for a list of C-codes)

```sql
WITH bom(ref, lcsc, qty_per_board) AS (
  VALUES
    ('R1', 'C25744', 4),
    ('C1', 'C1525', 10),
    ('U1', 'C2060769', 2),
    ('J1', 'C224194', 1)
)
SELECT
  b.ref, b.lcsc, b.qty_per_board,
  c.mfr_part, c.library_type, c.stock, c.price_10,
  ROUND(b.qty_per_board * c.price_10, 4) AS board_cost_at_10
FROM bom b
LEFT JOIN components c USING (lcsc)
ORDER BY c.is_basic ASC, board_cost_at_10 DESC NULLS LAST;
```
