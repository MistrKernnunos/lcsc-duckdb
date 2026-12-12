"""Command-line interface (`lcsc-db`) for humans and shell-based agents."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Optional

import click

from .ingest import build_duckdb_from_sqlite, download_cdfer_sqlite, download_yaqwsx_sqlite
from .schema import default_db_path, export_parquet
from .search import CatalogDB, parse_cli_filter
from .telemetry import (
    clear_usage_log,
    format_filter_descriptors,
    record_event,
    summarize_sql_query,
    summarize_usage,
)
from .web_export import export_web_parquets


def _fmt_price(p: Optional[float]) -> str:
    return f"${p:.4f}" if p is not None else "-"


@click.group()
@click.option(
    "--db",
    "db_path",
    type=click.Path(path_type=Path),
    default=None,
    help="Path to DuckDB catalog file (default: $LCSC_DUCKDB_PATH or ~/.local/share/lcsc-duckdb/lcsc_catalog.duckdb).",
)
@click.pass_context
def cli(ctx: click.Context, db_path: Optional[Path]) -> None:
    """DuckDB-powered parametric LCSC/JLCPCB parts search built on yaqwsx/jlcparts."""
    ctx.ensure_object(dict)
    ctx.obj["db_path"] = db_path or default_db_path()


@cli.command()
@click.option(
    "--source",
    type=click.Choice(["yaqwsx", "cdfer"], case_sensitive=False),
    default="yaqwsx",
    show_default=True,
    help="Prebuilt catalog source: 'yaqwsx' (full Jan Mrázek jlcparts catalog, ~450MB zip, needs 7z) or 'cdfer' (in-stock subset).",
)
@click.option(
    "--sqlite",
    "sqlite_path",
    type=click.Path(exists=True, path_type=Path),
    default=None,
    help="Ingest an existing local jlcparts/CDFER SQLite file instead of downloading.",
)
@click.option(
    "--min-stock",
    type=int,
    default=0,
    show_default=True,
    help="Minimum stock to keep during ingestion (0 keeps all rows in the source DB, including out-of-stock).",
)
@click.option(
    "--workers",
    type=int,
    default=None,
    help="Number of parallel worker processes for attribute normalization (default: auto up to 8).",
)
@click.option(
    "--limit",
    type=int,
    default=None,
    help="Limit number of ingested components (useful for quick testing).",
)
@click.option("--force", is_flag=True, help="Force re-download of cached source archive.")
@click.option(
    "--export-parquet",
    "parquet_dir",
    type=click.Path(path_type=Path),
    default=None,
    help="Also export ZSTD Parquet files to this directory after building DuckDB.",
)
@click.option("--json-out", "as_json", is_flag=True, help="Output build summary as JSON.")
@click.pass_context
def sync(
    ctx: click.Context,
    source: str,
    sqlite_path: Optional[Path],
    min_stock: int,
    workers: Optional[int],
    limit: Optional[int],
    force: bool,
    parquet_dir: Optional[Path],
    as_json: bool,
) -> None:
    """Download prebuilt yaqwsx/CDFER catalog and build the normalized DuckDB database."""
    db_path: Path = ctx.obj["db_path"]
    cache_dir = db_path.parent / "cache"

    def _progress(msg: str) -> None:
        click.echo(msg, err=True)

    if sqlite_path is None:
        if source.lower() == "cdfer":
            sqlite_path = download_cdfer_sqlite(cache_dir, force=force, progress=_progress)
        else:
            sqlite_path = download_yaqwsx_sqlite(cache_dir, force=force, progress=_progress)
        source_label = source.lower()
    else:
        source_label = f"local:{sqlite_path.name}"

    summary = build_duckdb_from_sqlite(
        sqlite_path,
        db_path,
        source_label=source_label,
        min_stock=min_stock,
        limit=limit,
        workers=workers,
        progress=_progress,
    )

    if parquet_dir:
        summary["parquet_files"] = export_parquet(db_path, parquet_dir)

    if as_json:
        click.echo(json.dumps(summary, indent=2))
    else:
        click.echo(
            f"Built {summary['db_path']} ({summary['db_size_mb']} MB) — "
            f"{summary['total_components']:,} parts, {summary['total_attrs']:,} attrs "
            f"in {summary['elapsed_seconds']}s"
        )


@cli.command()
@click.option("--json", "as_json", is_flag=True, help="Output as JSON.")
@click.pass_context
def stats(ctx: click.Context, as_json: bool) -> None:
    """Show catalog statistics and freshness metadata."""
    db = CatalogDB(ctx.obj["db_path"])
    info = db.stats()
    if as_json:
        click.echo(json.dumps(info, indent=2))
        return
    click.echo(f"Database:       {info['db_path']} ({info['db_size_mb']} MB)")
    click.echo(f"Source:         {info['meta'].get('source', '?')}  Built: {info['meta'].get('built_at', '?')}")
    click.echo(
        f"Components:     {info['total_components']:,} total | "
        f"{info['in_stock_components']:,} in stock | "
        f"{info['basic_in_stock']:,} Basic | {info['preferred_in_stock']:,} Preferred"
    )
    click.echo(
        f"Categories:     {info['category_count']} top-level / {info['subcategory_count']} subcategories"
    )
    click.echo(
        f"Attributes:     {info['total_attributes']:,} rows / {info['unique_attribute_keys']:,} distinct keys"
    )


@cli.command()
@click.argument("query", required=False, default=None)
@click.option("--all", "include_oos", is_flag=True, help="Include categories with 0 in-stock parts.")
@click.option("--limit", type=int, default=60, show_default=True)
@click.option("--json", "as_json", is_flag=True, help="Output as JSON.")
@click.pass_context
def categories(ctx: click.Context, query: Optional[str], include_oos: bool, limit: int, as_json: bool) -> None:
    """List categories and subcategories with stock counts."""
    db = CatalogDB(ctx.obj["db_path"])
    rows = db.list_categories(query, in_stock_only=not include_oos, limit=limit)
    if as_json:
        click.echo(json.dumps(rows, indent=2))
        return
    for r in rows:
        click.echo(
            f"{r['in_stock_parts']:>7,} in-stock ({r['basic_parts']:>4,} basic) | "
            f"{r['category']} > {r['subcategory']}"
        )


@cli.command()
@click.argument("attr_query", required=False, default=None)
@click.option("-c", "--category", default=None, help="Filter by category (substring).")
@click.option("-s", "--subcategory", default=None, help="Filter by subcategory (substring).")
@click.option("--limit", type=int, default=60, show_default=True)
@click.option("--json", "as_json", is_flag=True, help="Output as JSON.")
@click.pass_context
def attrs(
    ctx: click.Context,
    attr_query: Optional[str],
    category: Optional[str],
    subcategory: Optional[str],
    limit: int,
    as_json: bool,
) -> None:
    """Inspect available parametric attributes, SI units, ranges, and sample values."""
    db = CatalogDB(ctx.obj["db_path"])
    rows = db.describe_attributes(category=category, subcategory=subcategory, attr_query=attr_query, limit=limit)
    if as_json:
        click.echo(json.dumps(rows, indent=2))
        return
    for r in rows:
        bounds = ""
        if r.get("min_val") is not None and r.get("max_val") is not None:
            bounds = f" [{r['min_val']:.4g} .. {r['max_val']:.4g}]"
        samples = ""
        if r.get("sample_values"):
            samples = " | e.g. " + ", ".join(str(x) for x in r["sample_values"][:5])
        click.echo(
            f"{r['attr_slug']:<32} ({r['unit_type']:<14}) n={r['part_count']:>6,}{bounds}{samples}"
        )


@cli.command()
@click.argument("query", required=False, default=None)
@click.option("-c", "--category", default=None, help="Category substring.")
@click.option("-s", "--subcategory", default=None, help="Subcategory substring.")
@click.option("-p", "--package", default=None, help="Package substring (e.g. SOT-23, 0402, QFN).")
@click.option("-m", "--manufacturer", default=None, help="Manufacturer substring.")
@click.option(
    "--library",
    "library_type",
    type=click.Choice(["all", "basic", "preferred", "basic_or_preferred", "extended"], case_sensitive=False),
    default="all",
    show_default=True,
)
@click.option("--min-stock", type=int, default=1, show_default=True)
@click.option("--max-price", type=float, default=None, help="Maximum unit price (USD) at --qty.")
@click.option("--qty", "price_qty", type=int, default=1, show_default=True, help="Price break quantity (1, 10, 100, 1000).")
@click.option(
    "-f",
    "--filter",
    "filter_exprs",
    multiple=True,
    help="Parametric filter, e.g. 'resistance=10kΩ', 'height<=1.0mm', 'common_mode_voltage_range:covers:-1V..12V'. Repeatable.",
)
@click.option(
    "--sort",
    "sort_by",
    type=click.Choice(["stock_desc", "price_asc", "price_desc", "basic_first"]),
    default="stock_desc",
    show_default=True,
)
@click.option("--limit", type=int, default=25, show_default=True)
@click.option("--offset", type=int, default=0, show_default=True)
@click.option("--json", "as_json", is_flag=True, help="Output as JSON.")
@click.pass_context
def search(
    ctx: click.Context,
    query: Optional[str],
    category: Optional[str],
    subcategory: Optional[str],
    package: Optional[str],
    manufacturer: Optional[str],
    library_type: str,
    min_stock: int,
    max_price: Optional[float],
    price_qty: int,
    filter_exprs: tuple[str, ...],
    sort_by: str,
    limit: int,
    offset: int,
    as_json: bool,
) -> None:
    """Parametric component search with SI units and min/max range coverage."""
    db = CatalogDB(ctx.obj["db_path"])
    parsed_filters = [parse_cli_filter(expr) for expr in filter_exprs]
    res = db.search(
        query=query,
        category=category,
        subcategory=subcategory,
        package=package,
        manufacturer=manufacturer,
        library_type=library_type,
        min_stock=min_stock,
        max_price=max_price,
        price_qty=price_qty,
        filters=parsed_filters,
        sort_by=sort_by,
        limit=limit,
        offset=offset,
    )
    is_parametric = bool(
        parsed_filters
        or category
        or subcategory
        or package
        or manufacturer
        or library_type != "all"
        or max_price is not None
    )
    record_event(
        event_type="parametric_search" if is_parametric else "quick_search",
        source="cli",
        category=category,
        query_text=query,
        filters=format_filter_descriptors(
            parsed_filters,
            subcategory=subcategory,
            package=package,
            manufacturer=manufacturer,
            library_type=library_type,
            max_price=max_price,
        ),
        result_count=res["total_matches"],
        duration_ms=res["elapsed_ms"],
    )
    if as_json:
        click.echo(json.dumps(res, indent=2, ensure_ascii=False))
        return

    click.echo(
        f"Matched {res['total_matches']:,} parts (showing {res['returned']} in {res['elapsed_ms']} ms):"
    )
    for p in res["parts"]:
        click.echo(
            f"  {p['lcsc']:<10} | {p['mfr_part']:<24} | {p['package']:<14} | "
            f"{p['library_type']:<9} | stock {p['stock']:>8,} | "
            f"@1 {_fmt_price(p['price_1'])} @10 {_fmt_price(p['price_10'])} | "
            f"{p['description'][:90]}"
        )


@cli.command()
@click.argument("lcsc_code")
@click.option("--json", "as_json", is_flag=True, help="Output as JSON.")
@click.pass_context
def part(ctx: click.Context, lcsc_code: str, as_json: bool) -> None:
    """Show full component details, price breaks, and parsed SI attributes."""
    db = CatalogDB(ctx.obj["db_path"])
    info = db.get_part(lcsc_code)
    record_event(
        event_type="part_view",
        source="cli",
        category=info["category"] if info else None,
        lcsc_code=lcsc_code,
        result_count=1 if info else 0,
    )
    if info is None:
        click.echo(f"Part {lcsc_code} not found in catalog.", err=True)
        sys.exit(1)
    if as_json:
        click.echo(json.dumps(info, indent=2, ensure_ascii=False))
        return
    click.echo(f"{info['lcsc']}  {info['mfr_part']}  ({info['manufacturer']})")
    click.echo(f"Category:  {info['category']} > {info['subcategory']}")
    click.echo(f"Package:   {info['package']}  |  Library: {info['library_type']}  |  Stock: {info['stock']:,}")
    click.echo(
        f"Pricing:   @1 {_fmt_price(info['price_1'])}  @10 {_fmt_price(info['price_10'])}  "
        f"@100 {_fmt_price(info['price_100'])}  @1000 {_fmt_price(info['price_1000'])}"
    )
    click.echo(f"Datasheet: {info['datasheet']}")
    click.echo(f"LCSC URL:  {info['lcsc_url']}")
    click.echo(f"Desc:      {info['description']}")
    if info["attributes"]:
        click.echo("\nParsed attributes:")
        for a in info["attributes"]:
            si = ""
            if a["val_min"] is not None:
                if a["val_num"] is not None:
                    si = f"  -> {a['val_num']:.6g} ({a['unit_type']})"
                else:
                    si = f"  -> [{a['val_min']:.6g} .. {a['val_max']:.6g}] ({a['unit_type']})"
            click.echo(f"  {a['attr_slug']:<32} = {a['raw_value']}{si}")


@cli.command("sql")
@click.argument("query_text")
@click.option("--limit", "max_rows", type=int, default=200, show_default=True)
@click.option("--json", "as_json", is_flag=True, help="Output as JSON.")
@click.pass_context
def sql_cmd(ctx: click.Context, query_text: str, max_rows: int, as_json: bool) -> None:
    """Run a sandboxed read-only DuckDB SQL query against the catalog."""
    db = CatalogDB(ctx.obj["db_path"])
    res = db.query_sql(query_text, max_rows=max_rows)
    record_event(
        event_type="sql_query",
        source="cli",
        query_text=summarize_sql_query(query_text),
        result_count=res["row_count"],
        duration_ms=res["elapsed_ms"],
    )
    if as_json:
        click.echo(json.dumps(res, indent=2, default=str, ensure_ascii=False))
        return
    if not res["rows"]:
        click.echo(f"(0 rows, {res['elapsed_ms']} ms)")
        return
    cols = res["columns"]
    click.echo("\t".join(cols))
    for row in res["rows"]:
        click.echo("\t".join("" if row[c] is None else str(row[c]) for c in cols))
    suffix = " (truncated)" if res["truncated"] else ""
    click.echo(f"\n({res['row_count']} rows{suffix}, {res['elapsed_ms']} ms)", err=True)


@cli.command("export-parquet")
@click.argument("out_dir", type=click.Path(path_type=Path))
@click.pass_context
def export_parquet_cmd(ctx: click.Context, out_dir: Path) -> None:
    """Export all DuckDB catalog tables to ZSTD-compressed Parquet files."""
    written = export_parquet(ctx.obj["db_path"], out_dir)
    click.echo(json.dumps(written, indent=2))


@cli.command("export-web")
@click.argument("out_dir", type=click.Path(path_type=Path))
@click.option("--include-oos", is_flag=True, help="Also export out-of-stock partitions and full 5.9M lookup indexes.")
@click.option("--prefix", "version_prefix", default=None, help="Optional versioned subpath prefix (e.g. 'v/2026-12-12').")
@click.pass_context
def export_web_cmd(
    ctx: click.Context,
    out_dir: Path,
    include_oos: bool,
    version_prefix: Optional[str],
) -> None:
    """Export partitioned ZSTD Parquet files + manifest.json for DuckDB-Wasm / Cloudflare R2."""
    summary = export_web_parquets(
        ctx.obj["db_path"],
        out_dir,
        include_oos=include_oos,
        version_prefix=version_prefix,
        progress=lambda m: click.echo(m, err=True),
    )
    click.echo(json.dumps(summary, indent=2))


@cli.command()
@click.option("--days", type=int, default=30, show_default=True, help="Lookback window in days.")
@click.option("--json", "as_json", is_flag=True, help="Output usage summary as JSON.")
@click.option("--clear", is_flag=True, help="Delete the local usage log.")
def usage(days: int, as_json: bool, clear: bool) -> None:
    """Summarize local CLI & MCP search usage (never leaves this machine)."""
    if clear:
        removed = clear_usage_log()
        if as_json:
            click.echo(json.dumps({"cleared": removed}, indent=2))
        else:
            click.echo("Cleared local usage log." if removed else "No local usage log found.")
        return

    summary = summarize_usage(days=days)
    if as_json:
        click.echo(json.dumps(summary, indent=2, ensure_ascii=False))
        return

    status = "on" if summary["telemetry_enabled"] else "off (LCSC_DB_TELEMETRY=0 or DO_NOT_TRACK=1)"
    click.echo(f"Local usage (last {summary['window_days']} days): {summary['total_events']:,} events")
    click.echo(f"Log file:  {summary['log_path']}  (logging: {status})")

    sources = summary.get("by_source") or {}
    if sources:
        src_parts = ", ".join(f"{k}={v:,}" for k, v in sources.items())
        click.echo(f"Sources:   {src_parts}")

    by_type = summary.get("by_event_type") or {}
    if by_type:
        type_parts = ", ".join(f"{k}={v:,}" for k, v in by_type.items())
        click.echo(f"Events:    {type_parts}")

    def _print_ranked(title: str, items: list[dict[str, object]]) -> None:
        if not items:
            return
        click.echo(f"\n{title}:")
        for item in items[:10]:
            click.echo(f"  {int(item['count']):>5}  {item['value']}")

    _print_ranked("Top queries", summary["top_queries"])
    _print_ranked("Top categories", summary["top_categories"])
    _print_ranked("Top attribute filters", summary["top_filters"])
    _print_ranked("Top parts viewed", summary["top_parts"])

    zeros = summary.get("zero_result_searches") or []
    if zeros:
        click.echo("\nZero-result searches:")
        for z in zeros[:10]:
            parts_desc: list[str] = []
            if z.get("category"):
                parts_desc.append(f"cat={z['category']}")
            if z.get("query_text"):
                parts_desc.append(f"q={z['query_text']!r}")
            if z.get("filters"):
                parts_desc.append(" ".join(z["filters"]))
            label = " | ".join(parts_desc) or z["event_type"]
            click.echo(f"  {int(z['count']):>5}  {label}")
