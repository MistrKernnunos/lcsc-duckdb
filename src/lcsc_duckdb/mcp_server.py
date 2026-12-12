"""MCP server (`lcsc-db-mcp`) exposing parametric range search & read-only DuckDB SQL."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Literal, Optional

from mcp.server.mcpserver import MCPServer

from .ingest import build_duckdb_from_sqlite, download_cdfer_sqlite, download_yaqwsx_sqlite
from .schema import default_db_path
from .search import CatalogDB
from .telemetry import format_filter_descriptors, record_event, summarize_sql_query

SCHEMA_GUIDE = """DuckDB tables available to `query_sql`:
- `components` (lcsc, lcsc_id, mfr_part, manufacturer, category, subcategory, package,
  library_type ['Basic'|'Preferred'|'Extended'], is_basic, is_preferred, joints, stock,
  price_1, price_10, price_100, price_1000, price_json, datasheet, lcsc_url, description,
  attrs_json, source)
- `component_attrs` (lcsc, category, subcategory, attr_name, attr_slug, raw_name, raw_value,
  unit_type, val_num, val_min, val_max, val_text)
  * All numeric values are normalized to SI base units (V, A, Ohm, F, H, Hz, W, m, °C, s, %).
  * For scalars, val_min = val_max = val_num.
  * For ranges (e.g. '-4V~80V'), val_min = -4.0 and val_max = 80.0.
  * Range-covering test (must cover [lo, hi]): `val_min <= lo AND val_max >= hi`.
- `category_stats` (category, subcategory, total_parts, in_stock_parts, basic_parts, preferred_parts)
- `category_attr_stats` (category, subcategory, attr_slug, attr_name, unit_type,
  part_count, numeric_count, min_val, max_val, p05_val, p50_val, p95_val, sample_values_json)
- Views: `v_in_stock`, `v_basic`, `v_preferred_or_basic`
"""


def create_server(db_path: Optional[Path] = None) -> MCPServer:
    resolved_path = db_path or default_db_path()

    mcp = MCPServer(
        name="lcsc-duckdb",
        instructions=(
            "Parametric LCSC/JLCPCB component catalog backed by DuckDB and yaqwsx/jlcparts.\n"
            "Recommended workflow:\n"
            "1. Call `list_categories` to find the exact category/subcategory.\n"
            "2. Call `describe_attributes` on that category/subcategory to see exact `attr_slug` "
            "names, SI unit types, min/max bounds, and sample values.\n"
            "3. Call `search_parts` with structured SI/range filters (`covers`, `min`, `max`, `eq`, "
            "`within`, `overlaps`, `in`, `contains`), OR run arbitrary analytical/multi-constraint "
            "queries via `query_sql`.\n"
            "4. Call `get_part` to inspect all parsed attributes and price tiers for a candidate.\n\n"
            + SCHEMA_GUIDE
        ),
    )

    def _db() -> CatalogDB:
        return CatalogDB(resolved_path)

    @mcp.tool()
    def catalog_stats() -> str:
        """Return DuckDB catalog statistics, freshness, and part/attribute counts."""
        return json.dumps(_db().stats(), indent=2)

    @mcp.tool()
    def list_categories(
        query: Optional[str] = None,
        in_stock_only: bool = True,
        limit: int = 80,
    ) -> str:
        """List LCSC/JLCPCB categories and subcategories with stock and Basic/Preferred counts."""
        rows = _db().list_categories(query=query, in_stock_only=in_stock_only, limit=limit)
        return json.dumps(rows, indent=2, ensure_ascii=False)

    @mcp.tool()
    def describe_attributes(
        category: Optional[str] = None,
        subcategory: Optional[str] = None,
        attr_query: Optional[str] = None,
        limit: int = 80,
    ) -> str:
        """Discover exact attribute slugs (`attr_slug`), SI unit types, min/max/quantiles, and sample values for a category/subcategory."""
        rows = _db().describe_attributes(
            category=category,
            subcategory=subcategory,
            attr_query=attr_query,
            limit=limit,
        )
        return json.dumps(rows, indent=2, ensure_ascii=False)

    @mcp.tool()
    def search_parts(
        query: Optional[str] = None,
        category: Optional[str] = None,
        subcategory: Optional[str] = None,
        package: Optional[str] = None,
        manufacturer: Optional[str] = None,
        library_type: Literal["all", "basic", "preferred", "basic_or_preferred", "extended"] = "all",
        min_stock: int = 1,
        max_price: Optional[float] = None,
        price_qty: int = 1,
        filters: Optional[list[dict[str, Any]]] = None,
        sort_by: Literal["stock_desc", "price_asc", "price_desc", "basic_first"] = "stock_desc",
        limit: int = 25,
        offset: int = 0,
    ) -> str:
        """Search components using free-text, category/package/library filters, and SI parametric range filters.

        Each item in `filters` is a dict with `attr` (slug or name from `describe_attributes`) plus one or more operators:
        - `covers`: [low, high] — attribute range must cover [low, high] (e.g. `{"attr": "common_mode_voltage_range", "covers": ["-1V", "12V"]}`)
        - `within`: [low, high] — attribute value/range must lie completely inside [low, high]
        - `overlaps`: [low, high] — attribute range overlaps [low, high]
        - `min`: value — numeric or SI string (e.g. `"500kHz"`, `"25V"`, `1e-6`) -> `val_max >= min`
        - `max`: value — numeric or SI string (e.g. `"1.0mm"`, `"10uF"`) -> `val_min <= max`
        - `val_min_le` / `val_min_ge` / `val_max_le` / `val_max_ge`: explicit bound comparisons
        - `eq`: exact SI value (with optional `tol_pct`, default 0.001%) or string
        - `in`: list of allowed categorical strings (e.g. `["X7R", "C0G"]`)
        - `contains`: case-insensitive substring match on raw/normalized value
        """
        res = _db().search(
            query=query,
            category=category,
            subcategory=subcategory,
            package=package,
            manufacturer=manufacturer,
            library_type=library_type,
            min_stock=min_stock,
            max_price=max_price,
            price_qty=price_qty,
            filters=filters,
            sort_by=sort_by,
            limit=limit,
            offset=offset,
        )
        is_parametric = bool(
            filters
            or category
            or subcategory
            or package
            or manufacturer
            or library_type != "all"
            or max_price is not None
        )
        record_event(
            event_type="parametric_search" if is_parametric else "quick_search",
            source="mcp",
            category=category,
            query_text=query,
            filters=format_filter_descriptors(
                filters,
                subcategory=subcategory,
                package=package,
                manufacturer=manufacturer,
                library_type=library_type,
                max_price=max_price,
            ),
            result_count=res["total_matches"],
            duration_ms=res["elapsed_ms"],
        )
        return json.dumps(res, indent=2, ensure_ascii=False)

    @mcp.tool()
    def get_part(lcsc: str) -> str:
        """Fetch full component details, all price breaks, and all parsed SI attributes for one LCSC code (e.g. 'C2060769')."""
        info = _db().get_part(lcsc)
        record_event(
            event_type="part_view",
            source="mcp",
            category=info["category"] if info else None,
            lcsc_code=lcsc,
            result_count=1 if info else 0,
        )
        if info is None:
            return json.dumps({"error": f"Part {lcsc} not found"})
        return json.dumps(info, indent=2, ensure_ascii=False)

    @mcp.tool()
    def query_sql(sql: str, max_rows: int = 200) -> str:
        """Run a sandboxed read-only DuckDB SQL query directly on the catalog.

        Supports SELECT, WITH, FROM, PIVOT, QUALIFY, SUMMARIZE, DESCRIBE, SHOW.
        External file/HTTP access and write statements are disabled.

        """
        res = _db().query_sql(sql, max_rows=min(max_rows, 1000))
        record_event(
            event_type="sql_query",
            source="mcp",
            query_text=summarize_sql_query(sql),
            result_count=res["row_count"],
            duration_ms=res["elapsed_ms"],
        )
        return json.dumps(res, indent=2, default=str, ensure_ascii=False)

    @mcp.tool()
    def sync_catalog(
        source: Literal["yaqwsx", "cdfer"] = "yaqwsx",
        min_stock: int = 0,
        force: bool = False,
    ) -> str:
        """Download a prebuilt yaqwsx/jlcparts (~7M full catalog, default) or CDFER (~600k in-stock) catalog and rebuild the local DuckDB database."""
        cache_dir = resolved_path.parent / "cache"
        if source == "cdfer":
            sqlite_path = download_cdfer_sqlite(cache_dir, force=force)
        else:
            sqlite_path = download_yaqwsx_sqlite(cache_dir, force=force)
        summary = build_duckdb_from_sqlite(
            sqlite_path,
            resolved_path,
            source_label=source,
            min_stock=min_stock,
        )
        return json.dumps(summary, indent=2)

    return mcp


def main() -> None:
    parser = argparse.ArgumentParser(description="lcsc-duckdb MCP server")
    parser.add_argument(
        "--db",
        type=Path,
        default=None,
        help="Path to DuckDB catalog file (default: $LCSC_DUCKDB_PATH or ~/.local/share/lcsc-duckdb/lcsc_catalog.duckdb)",
    )
    parser.add_argument(
        "--transport",
        choices=["stdio", "sse", "streamable-http"],
        default="stdio",
        help="MCP transport mode",
    )
    args = parser.parse_args()
    server = create_server(db_path=args.db)
    server.run(transport=args.transport)


if __name__ == "__main__":
    main()
