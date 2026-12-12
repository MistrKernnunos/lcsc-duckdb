"""DuckDB schema, views, and precomputed attribute statistics."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

import duckdb

SCHEMA_VERSION = "1"


def default_db_path() -> Path:
    """Return the default DuckDB catalog file path."""
    env = os.environ.get("LCSC_DUCKDB_PATH")
    if env:
        return Path(env).expanduser()
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        base = Path(xdg) / "lcsc-duckdb"
    elif os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "lcsc-duckdb"
    else:
        base = Path.home() / ".local" / "share" / "lcsc-duckdb"
    return base / "lcsc_catalog.duckdb"


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS meta (
    key VARCHAR PRIMARY KEY,
    value VARCHAR NOT NULL
);

CREATE TABLE IF NOT EXISTS components (
    lcsc VARCHAR PRIMARY KEY,
    lcsc_id BIGINT NOT NULL,
    mfr_part VARCHAR NOT NULL,
    manufacturer VARCHAR NOT NULL,
    category VARCHAR NOT NULL,
    subcategory VARCHAR NOT NULL,
    package VARCHAR NOT NULL,
    library_type VARCHAR NOT NULL,
    is_basic BOOLEAN NOT NULL,
    is_preferred BOOLEAN NOT NULL,
    joints BIGINT NOT NULL,
    stock BIGINT NOT NULL,
    price_1 DOUBLE,
    price_10 DOUBLE,
    price_100 DOUBLE,
    price_1000 DOUBLE,
    price_json VARCHAR NOT NULL,
    datasheet VARCHAR NOT NULL,
    lcsc_url VARCHAR NOT NULL,
    description VARCHAR NOT NULL,
    attrs_json VARCHAR NOT NULL,
    source VARCHAR NOT NULL
);

CREATE TABLE IF NOT EXISTS component_attrs (
    lcsc VARCHAR NOT NULL,
    category VARCHAR NOT NULL,
    subcategory VARCHAR NOT NULL,
    attr_name VARCHAR NOT NULL,
    attr_slug VARCHAR NOT NULL,
    raw_name VARCHAR NOT NULL,
    raw_value VARCHAR NOT NULL,
    unit_type VARCHAR NOT NULL,
    val_num DOUBLE,
    val_min DOUBLE,
    val_max DOUBLE,
    val_text VARCHAR
);

CREATE TABLE IF NOT EXISTS category_stats (
    category VARCHAR NOT NULL,
    subcategory VARCHAR NOT NULL,
    total_parts BIGINT NOT NULL,
    in_stock_parts BIGINT NOT NULL,
    basic_parts BIGINT NOT NULL,
    preferred_parts BIGINT NOT NULL,
    PRIMARY KEY (category, subcategory)
);

CREATE TABLE IF NOT EXISTS category_attr_stats (
    category VARCHAR NOT NULL,
    subcategory VARCHAR NOT NULL,
    attr_slug VARCHAR NOT NULL,
    attr_name VARCHAR NOT NULL,
    unit_type VARCHAR NOT NULL,
    part_count BIGINT NOT NULL,
    numeric_count BIGINT NOT NULL,
    min_val DOUBLE,
    max_val DOUBLE,
    p05_val DOUBLE,
    p50_val DOUBLE,
    p95_val DOUBLE,
    sample_values_json VARCHAR NOT NULL,
    PRIMARY KEY (category, subcategory, attr_slug)
);
"""

VIEWS_SQL = """
CREATE OR REPLACE VIEW v_in_stock AS
SELECT * FROM components WHERE stock > 0;

CREATE OR REPLACE VIEW v_basic AS
SELECT * FROM components WHERE is_basic AND stock > 0;

CREATE OR REPLACE VIEW v_preferred_or_basic AS
SELECT * FROM components WHERE (is_basic OR is_preferred) AND stock > 0;
"""

REBUILD_STATS_SQL = """
DELETE FROM category_stats;
INSERT INTO category_stats
SELECT
    category,
    subcategory,
    COUNT(*) AS total_parts,
    COUNT(*) FILTER (WHERE stock > 0) AS in_stock_parts,
    COUNT(*) FILTER (WHERE is_basic AND stock > 0) AS basic_parts,
    COUNT(*) FILTER (WHERE is_preferred AND stock > 0) AS preferred_parts
FROM components
GROUP BY category, subcategory
ORDER BY category, subcategory;

DELETE FROM category_attr_stats;
INSERT INTO category_attr_stats
WITH ranked_vals AS (
    SELECT
        category,
        subcategory,
        attr_slug,
        raw_value,
        COUNT(*) AS cnt,
        ROW_NUMBER() OVER (
            PARTITION BY category, subcategory, attr_slug
            ORDER BY COUNT(*) DESC, raw_value ASC
        ) AS rn
    FROM component_attrs
    GROUP BY category, subcategory, attr_slug, raw_value
),
top_samples AS (
    SELECT
        category,
        subcategory,
        attr_slug,
        to_json(LIST(raw_value ORDER BY rn)) AS sample_values_json
    FROM ranked_vals
    WHERE rn <= 12
    GROUP BY category, subcategory, attr_slug
),
agg AS (
    SELECT
        category,
        subcategory,
        attr_slug,
        ANY_VALUE(attr_name) AS attr_name,
        ANY_VALUE(unit_type) AS unit_type,
        COUNT(DISTINCT lcsc) AS part_count,
        COUNT(*) FILTER (WHERE val_min IS NOT NULL) AS numeric_count,
        MIN(val_min) AS min_val,
        MAX(val_max) AS max_val,
        APPROX_QUANTILE(val_min, 0.05) AS p05_val,
        APPROX_QUANTILE(COALESCE(val_num, (val_min + val_max) / 2.0), 0.50) AS p50_val,
        APPROX_QUANTILE(val_max, 0.95) AS p95_val
    FROM component_attrs
    GROUP BY category, subcategory, attr_slug
)
SELECT
    a.category,
    a.subcategory,
    a.attr_slug,
    a.attr_name,
    a.unit_type,
    a.part_count,
    a.numeric_count,
    a.min_val,
    a.max_val,
    a.p05_val,
    a.p50_val,
    a.p95_val,
    COALESCE(s.sample_values_json, '[]') AS sample_values_json
FROM agg a
LEFT JOIN top_samples s
  ON a.category = s.category
 AND a.subcategory = s.subcategory
 AND a.attr_slug = s.attr_slug
ORDER BY a.category, a.subcategory, a.part_count DESC;
"""


def init_schema(conn: duckdb.DuckDBPyConnection) -> None:
    """Create all tables and views in a DuckDB connection."""
    conn.execute(SCHEMA_SQL)
    conn.execute(VIEWS_SQL)


def optimize_and_summarize(
    conn: duckdb.DuckDBPyConnection,
    temp_dir: Optional[Path] = None,
    memory_limit: str = "2GB",
) -> None:
    """Sort tables for optimal DuckDB zonemap pruning and rebuild stats tables."""
    conn.execute("SET preserve_insertion_order = false")
    conn.execute(f"SET memory_limit = '{memory_limit}'")
    conn.execute("SET threads = 4")
    if temp_dir is not None:
        temp_dir.mkdir(parents=True, exist_ok=True)
        conn.execute(f"SET temp_directory = '{temp_dir.as_posix()}'")
        conn.execute("SET max_temp_directory_size = '20GB'")
    # Sorting components by (category, subcategory, library_type, stock DESC) and
    # component_attrs by (attr_slug, category, subcategory, val_min, val_max) lets
    # DuckDB row-group min/max zonemaps skip >95% of data on parametric queries.
    conn.execute("""
        CREATE OR REPLACE TABLE components_sorted AS
        SELECT * FROM components
        ORDER BY category, subcategory, is_basic DESC, stock DESC, lcsc_id;
        DROP TABLE components;
        ALTER TABLE components_sorted RENAME TO components;
    """)
    conn.execute("CHECKPOINT")

    conn.execute("""
        CREATE OR REPLACE TABLE component_attrs_sorted AS
        SELECT * FROM component_attrs
        ORDER BY attr_slug, category, subcategory, val_min, val_max, lcsc;
        DROP TABLE component_attrs;
        ALTER TABLE component_attrs_sorted RENAME TO component_attrs;
    """)
    conn.execute("CHECKPOINT")

    conn.execute(REBUILD_STATS_SQL)
    conn.execute(VIEWS_SQL)
    conn.execute("CHECKPOINT")


def export_parquet(db_path: Path, out_dir: Path) -> dict[str, str]:
    """Export normalized DuckDB tables to ZSTD-compressed Parquet files."""
    out_dir.mkdir(parents=True, exist_ok=True)
    conn = duckdb.connect(str(db_path), read_only=True)
    written: dict[str, str] = {}
    try:
        for table in ("components", "component_attrs", "category_stats", "category_attr_stats", "meta"):
            dst = out_dir / f"{table}.parquet"
            conn.execute(
                f"COPY {table} TO '{dst.as_posix()}' (FORMAT PARQUET, COMPRESSION ZSTD)"
            )
            written[table] = str(dst)
    finally:
        conn.close()
    return written
