"""Export partitioned ZSTD Parquet files + manifest.json for DuckDB-Wasm / Cloudflare R2."""

from __future__ import annotations

import datetime as dt
import json
import re
import time
from pathlib import Path
from typing import Any, Callable, Optional

import duckdb

ProgressFn = Optional[Callable[[str], None]]


def slugify_category(name: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "_", name.strip().lower()).strip("_")
    return s or "uncategorized"


def export_web_parquets(
    db_path: Path,
    out_dir: Path,
    *,
    include_oos: bool = False,
    version_prefix: Optional[str] = None,
    progress: ProgressFn = None,
) -> dict[str, Any]:
    """Export the DuckDB catalog into CDN/DuckDB-Wasm-optimized ZSTD Parquet partitions.

    Layout inside `out_dir`:
      - manifest.json
      - <prefix>/meta/meta.parquet
      - <prefix>/meta/category_stats.parquet
      - <prefix>/meta/category_attr_stats.parquet
      - <prefix>/index/lookup_in_stock.parquet
      - <prefix>/in_stock/components/<cat_slug>.parquet   (RG=32768)
      - <prefix>/in_stock/attrs/<cat_slug>.parquet        (RG=16384, sorted by attr_slug, val_min, val_max)
      - (optional if include_oos=True)
        - <prefix>/index/lcsc_router.parquet
        - <prefix>/index/lookup_all_by_mpn.parquet
        - <prefix>/out_of_stock/components/<cat_slug>.parquet
        - <prefix>/out_of_stock/attrs/<cat_slug>.parquet
    """
    t0 = time.monotonic()
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    prefix = version_prefix.strip("/") if version_prefix else ""
    base = out_dir / prefix if prefix else out_dir
    for sub in ("meta", "index", "in_stock/components", "in_stock/attrs"):
        (base / sub).mkdir(parents=True, exist_ok=True)
    if include_oos:
        for sub in ("out_of_stock/components", "out_of_stock/attrs"):
            (base / sub).mkdir(parents=True, exist_ok=True)

    def _rel(p: Path) -> str:
        return p.relative_to(out_dir).as_posix()

    def _log(msg: str) -> None:
        if progress:
            progress(msg)

    conn = duckdb.connect(
        str(db_path),
        read_only=True,
        config={"memory_limit": "2GB", "threads": 4},
    )
    try:
        meta_dict = dict(conn.execute("SELECT key, value FROM meta").fetchall())

        # 1. Meta & stats tables (tiny ~724 KB total)
        _log("Exporting metadata & category attribute stats...")
        meta_files: dict[str, str] = {}
        for tbl in ("meta", "category_stats", "category_attr_stats"):
            dst = base / "meta" / f"{tbl}.parquet"
            conn.execute(
                f"COPY (SELECT * FROM {tbl}) TO '{dst.as_posix()}' "
                "(FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768)"
            )
            meta_files[tbl] = _rel(dst)

        # 2. Compact global in-stock lookup index (~8.5 MB)
        _log("Exporting global in-stock lookup index...")
        lookup_in_stock = base / "index" / "lookup_in_stock.parquet"
        conn.execute(
            f"""
            COPY (
                SELECT
                    lcsc, lcsc_id, mfr_part, UPPER(mfr_part) AS mfr_part_upper,
                    manufacturer, category, subcategory, package,
                    library_type, is_basic, is_preferred, stock,
                    price_1, price_10, price_100, price_1000, description
                FROM components
                WHERE stock > 0
                ORDER BY mfr_part_upper, lcsc_id
            ) TO '{lookup_in_stock.as_posix()}'
            (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768)
            """
        )
        index_files: dict[str, str] = {"lookup_in_stock": _rel(lookup_in_stock)}

        # 3. Partitioned per-category in-stock components & attributes
        cats = conn.execute(
            """
            SELECT
                category,
                COUNT(*) AS total_parts,
                COUNT(*) FILTER (WHERE stock > 0) AS in_stock_parts,
                COUNT(*) FILTER (WHERE is_basic AND stock > 0) AS basic_parts
            FROM components
            GROUP BY category
            ORDER BY in_stock_parts DESC, category
            """
        ).fetchall()

        cat_manifest: list[dict[str, Any]] = []
        used_slugs: set[str] = set()

        for cat_name, total_parts, in_stock_parts, basic_parts in cats:
            slug = slugify_category(cat_name)
            if slug in used_slugs:
                i = 2
                while f"{slug}_{i}" in used_slugs:
                    i += 1
                slug = f"{slug}_{i}"
            used_slugs.add(slug)

            entry: dict[str, Any] = {
                "category": cat_name,
                "slug": slug,
                "total_parts": int(total_parts),
                "in_stock_parts": int(in_stock_parts),
                "basic_parts": int(basic_parts),
                "in_stock": None,
                "out_of_stock": None,
            }

            if in_stock_parts > 0:
                comp_dst = base / "in_stock" / "components" / f"{slug}.parquet"
                attr_dst = base / "in_stock" / "attrs" / f"{slug}.parquet"
                cat_esc = cat_name.replace("'", "''")
                conn.execute(
                    f"""
                    COPY (
                        SELECT
                            lcsc, lcsc_id, mfr_part, manufacturer, category, subcategory,
                            package, library_type, is_basic, is_preferred, joints, stock,
                            price_1, price_10, price_100, price_1000, price_json,
                            datasheet, description, attrs_json
                        FROM components
                        WHERE category = '{cat_esc}' AND stock > 0
                        ORDER BY subcategory, is_basic DESC, stock DESC, lcsc_id
                    ) TO '{comp_dst.as_posix()}'
                    (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768)
                    """
                )
                conn.execute(
                    f"""
                    COPY (
                        SELECT
                            a.lcsc, a.subcategory, a.attr_name, a.attr_slug,
                            a.raw_value, a.unit_type, a.val_num, a.val_min, a.val_max, a.val_text
                        FROM component_attrs a
                        JOIN components c ON c.lcsc = a.lcsc
                        WHERE a.category = '{cat_esc}' AND c.stock > 0
                        ORDER BY a.attr_slug, a.val_min, a.val_max, a.subcategory, a.lcsc
                    ) TO '{attr_dst.as_posix()}'
                    (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 16384)
                    """
                )
                entry["in_stock"] = {
                    "components": _rel(comp_dst),
                    "components_bytes": comp_dst.stat().st_size,
                    "attrs": _rel(attr_dst),
                    "attrs_bytes": attr_dst.stat().st_size,
                }

            if include_oos and total_parts > in_stock_parts:
                comp_dst = base / "out_of_stock" / "components" / f"{slug}.parquet"
                attr_dst = base / "out_of_stock" / "attrs" / f"{slug}.parquet"
                cat_esc = cat_name.replace("'", "''")
                conn.execute(
                    f"""
                    COPY (
                        SELECT
                            lcsc, lcsc_id, mfr_part, manufacturer, category, subcategory,
                            package, library_type, is_basic, is_preferred, joints, stock,
                            price_1, price_10, price_100, price_1000, price_json,
                            datasheet, description, attrs_json
                        FROM components
                        WHERE category = '{cat_esc}' AND stock = 0
                        ORDER BY subcategory, lcsc_id
                    ) TO '{comp_dst.as_posix()}'
                    (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768)
                    """
                )
                conn.execute(
                    f"""
                    COPY (
                        SELECT
                            a.lcsc, a.subcategory, a.attr_name, a.attr_slug,
                            a.raw_value, a.unit_type, a.val_num, a.val_min, a.val_max, a.val_text
                        FROM component_attrs a
                        JOIN components c ON c.lcsc = a.lcsc
                        WHERE a.category = '{cat_esc}' AND c.stock = 0
                        ORDER BY a.attr_slug, a.val_min, a.val_max, a.subcategory, a.lcsc
                    ) TO '{attr_dst.as_posix()}'
                    (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 16384)
                    """
                )
                entry["out_of_stock"] = {
                    "components": _rel(comp_dst),
                    "components_bytes": comp_dst.stat().st_size,
                    "attrs": _rel(attr_dst),
                    "attrs_bytes": attr_dst.stat().st_size,
                }

            cat_manifest.append(entry)

        if include_oos:
            _log("Exporting global out-of-stock lookup indexes...")
            router_dst = base / "index" / "lcsc_router.parquet"
            mpn_dst = base / "index" / "lookup_all_by_mpn.parquet"
            conn.execute(
                f"""
                COPY (
                    SELECT lcsc_id, category, (stock > 0) AS in_stock
                    FROM components
                    ORDER BY lcsc_id
                ) TO '{router_dst.as_posix()}'
                (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 65536)
                """
            )
            conn.execute(
                f"""
                COPY (
                    SELECT
                        lcsc, lcsc_id, mfr_part, UPPER(mfr_part) AS mfr_part_upper,
                        manufacturer, category, package, stock, price_1
                    FROM components
                    ORDER BY mfr_part_upper, lcsc_id
                ) TO '{mpn_dst.as_posix()}'
                (FORMAT PARQUET, COMPRESSION ZSTD, ROW_GROUP_SIZE 32768)
                """
            )
            index_files["lcsc_router"] = _rel(router_dst)
            index_files["lookup_all_by_mpn"] = _rel(mpn_dst)

        total_bytes = sum(p.stat().st_size for p in base.rglob("*.parquet"))
        manifest = {
            "version": 1,
            "generated_at": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat(),
            "source": meta_dict.get("source", "yaqwsx"),
            "catalog_built_at": meta_dict.get("built_at"),
            "prefix": prefix,
            "include_oos": include_oos,
            "totals": {
                "components": sum(c["total_parts"] for c in cat_manifest),
                "in_stock": sum(c["in_stock_parts"] for c in cat_manifest),
                "basic_in_stock": sum(c["basic_parts"] for c in cat_manifest),
                "parquet_bytes": total_bytes,
            },
            "meta": meta_files,
            "index": index_files,
            "categories": cat_manifest,
        }

        manifest_path = out_dir / "manifest.json"
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        elapsed = round(time.monotonic() - t0, 2)
        _log(f"Exported web parquets ({total_bytes / 1e6:.1f} MB) -> {out_dir} in {elapsed}s")
        return {
            "manifest": str(manifest_path),
            "parquet_mb": round(total_bytes / (1024 * 1024), 2),
            "categories": len(cat_manifest),
            "in_stock_categories": sum(1 for c in cat_manifest if c["in_stock"] is not None),
            "elapsed_seconds": elapsed,
        }
    finally:
        conn.close()
