"""Download prebuilt jlcparts/CDFER SQLite catalogs and ingest them into DuckDB."""

from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor
import csv
import datetime as dt
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Iterator, Optional

import duckdb
import httpx
from jlcparts.datatables import extractAttributesFromDescription
from jlcparts.sourceDb import detectSourceDb
from jlcparts.taxonomy import normalize_category_pair

from .schema import SCHEMA_VERSION, init_schema, optimize_and_summarize
from .units import ParsedAttribute, extract_attribute_record

CDFER_SQLITE_URL = "https://cdfer.github.io/jlcpcb-parts-database/jlcpcb-components.sqlite3"
YAQWSX_BASE_URL = "https://yaqwsx.github.io/jlcparts/data"

_SKIP_ATTR_KEYS = {
    "url",
    "images",
    "prices",
    "datasheet",
    "id",
    "manufacturer",
    "number",
    "title",
    "quantity",
    *(f"quantity{i}" for i in range(10)),
}

ProgressFn = Optional[Callable[[str], None]]


def _log(progress: ProgressFn, msg: str) -> None:
    if progress:
        progress(msg)


def _download_file(url: str, dest: Path, progress: ProgressFn = None) -> bool:
    """Stream-download a file with HTTP Range resume support. Returns False on 404."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    existing = part.stat().st_size if part.exists() else 0
    headers = {"User-Agent": "lcsc-duckdb/0.1", "Accept-Encoding": "identity"}
    if existing > 0:
        headers["Range"] = f"bytes={existing}-"

    with httpx.Client(follow_redirects=True, timeout=httpx.Timeout(60.0, connect=20.0)) as client:
        with client.stream("GET", url, headers=headers) as resp:
            if resp.status_code == 404:
                return False
            if resp.status_code == 416:
                # Already complete
                part.rename(dest)
                return True
            resp.raise_for_status()

            mode = "ab" if resp.status_code == 206 and existing > 0 else "wb"
            written = existing if mode == "ab" else 0
            total_hdr = resp.headers.get("Content-Length")
            is_compressed = bool(resp.headers.get("Content-Encoding"))
            total = (
                (written + int(total_hdr))
                if (total_hdr and total_hdr.isdigit() and not is_compressed)
                else None
            )

            last_report = time.monotonic()
            with open(part, mode) as f:
                for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                    f.write(chunk)
                    written += len(chunk)
                    now = time.monotonic()
                    if now - last_report >= 2.0:
                        if total and written <= total:
                            pct = 100.0 * written / total
                            _log(progress, f"Downloading {dest.name}: {written / 1e6:.1f} / {total / 1e6:.1f} MB ({pct:.1f}%)")
                        else:
                            _log(progress, f"Downloading {dest.name}: {written / 1e6:.1f} MB")
                        last_report = now

    part.rename(dest)
    _log(progress, f"Downloaded {dest.name} ({dest.stat().st_size / 1e6:.1f} MB)")
    return True


def download_cdfer_sqlite(cache_dir: Path, force: bool = False, progress: ProgressFn = None) -> Path:
    """Download CDFER's daily in-stock JLCPCB/LCSC SQLite database (~490 MB)."""
    dest = cache_dir / "jlcpcb-components.sqlite3"
    if dest.exists() and not force:
        _log(progress, f"Using cached CDFER SQLite: {dest}")
        return dest
    if force and dest.exists():
        dest.unlink()
    ok = _download_file(CDFER_SQLITE_URL, dest, progress=progress)
    if not ok:
        raise RuntimeError(f"CDFER catalog not found at {CDFER_SQLITE_URL}")
    return dest


def download_yaqwsx_sqlite(cache_dir: Path, force: bool = False, progress: ProgressFn = None) -> Path:
    """Download and extract Jan Mrázek's full yaqwsx/jlcparts cache.sqlite3 (~7M parts)."""
    extracted = cache_dir / "cache.sqlite3"
    if extracted.exists() and not force:
        _log(progress, f"Using cached yaqwsx SQLite: {extracted}")
        return extracted

    seven_zip = shutil.which("7z") or shutil.which("7zz") or shutil.which("7za")
    if not seven_zip:
        raise RuntimeError(
            "7z CLI is required to extract yaqwsx/jlcparts split archive (install p7zip / 7zip), "
            "or use --source cdfer which needs no 7z."
        )

    archive_dir = cache_dir / "yaqwsx_archive"
    if force and archive_dir.exists():
        shutil.rmtree(archive_dir)
    archive_dir.mkdir(parents=True, exist_ok=True)

    main_zip = archive_dir / "cache.zip"
    if not main_zip.exists():
        if not _download_file(f"{YAQWSX_BASE_URL}/cache.zip", main_zip, progress=progress):
            raise RuntimeError(f"yaqwsx archive not found at {YAQWSX_BASE_URL}/cache.zip")

    for idx in range(1, 999):
        vol_name = f"cache.z{idx:02d}"
        vol_path = archive_dir / vol_name
        if vol_path.exists():
            continue
        ok = _download_file(f"{YAQWSX_BASE_URL}/{vol_name}", vol_path, progress=progress)
        if not ok:
            break

    _log(progress, f"Extracting {main_zip} with {seven_zip}...")
    subprocess.run(
        [seven_zip, "x", "-y", f"-o{cache_dir}", str(main_zip)],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if not extracted.exists():
        raise RuntimeError(f"Expected {extracted} after extraction, but file was not created")
    return extracted


def _parse_prices(raw: Any) -> list[dict[str, Any]]:
    """Parse either yaqwsx v2 price CSV ('1-199:0.0189,...') or legacy JSON price list."""
    if not raw:
        return []
    text = str(raw).strip()
    if not text:
        return []

    if text.startswith("["):
        try:
            arr = json.loads(text)
        except Exception:
            return []
        out = []
        for item in arr if isinstance(arr, list) else []:
            if not isinstance(item, dict):
                continue
            price = item.get("price")
            if price is None:
                continue
            q_from = item.get("qFrom", item.get("qty", 1)) or 1
            q_to = item.get("qTo")
            out.append({"qFrom": int(q_from), "qTo": int(q_to) if q_to else None, "price": float(price)})
        out.sort(key=lambda x: x["qFrom"])
        return out

    out = []
    for seg in text.split(","):
        range_part, sep, price_part = seg.strip().partition(":")
        if not sep:
            continue
        q_from_s, _, q_to_s = range_part.partition("-")
        try:
            q_from = int(q_from_s)
            q_to = int(q_to_s) if q_to_s.strip() else None
            price = float(price_part)
            out.append({"qFrom": q_from, "qTo": q_to, "price": price})
        except ValueError:
            continue
    out.sort(key=lambda x: x["qFrom"])
    return out


def price_at_qty(tiers: list[dict[str, Any]], qty: int) -> Optional[float]:
    """Evaluate unit price for a given order quantity from sorted price tiers."""
    if not tiers:
        return None
    matched: Optional[float] = None
    for t in tiers:
        if qty >= t["qFrom"]:
            matched = t["price"]
        else:
            break
    if matched is None:
        # Below MOQ: return lowest tier price as reference
        return tiers[0]["price"]
    return matched


def _json_dict(raw: Any) -> dict[str, Any]:
    if not raw:
        return {}
    if isinstance(raw, dict):
        return raw
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _iter_source_rows(sqlite_path: Path, min_stock: int = 0) -> Iterator[dict[str, Any]]:
    """Yield unified component dicts from either source-db-v2 or legacy jlcparts SQLite."""
    fmt = detectSourceDb(str(sqlite_path))
    conn = sqlite3.connect(f"file:{sqlite_path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        tables = {
            r[0]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')"
            ).fetchall()
        }

        if fmt == "source-db-v2" or "jlc_components" in tables:
            has_lcsc = "lcsc_components" in tables
            if has_lcsc:
                sql = """
                    SELECT
                        j.lcsc,
                        j.category,
                        j.subcategory,
                        j.mfr,
                        j.package,
                        j.joints,
                        COALESCE(NULLIF(j.manufacturer, ''), NULLIF(l.manufacturer, ''), '') AS manufacturer,
                        j.library_type,
                        j.preferred,
                        j.description,
                        j.datasheet,
                        j.stock,
                        j.price,
                        j.attributes AS jlc_attrs,
                        l.attributes AS lcsc_attrs,
                        l.url_slug
                    FROM jlc_components j
                    LEFT JOIN lcsc_components l ON l.lcsc = j.lcsc
                    WHERE j.present = 1 AND j.stock >= ?
                """
            else:
                sql = """
                    SELECT
                        j.lcsc,
                        j.category,
                        j.subcategory,
                        j.mfr,
                        j.package,
                        j.joints,
                        j.manufacturer,
                        j.library_type,
                        j.preferred,
                        j.description,
                        j.datasheet,
                        j.stock,
                        j.price,
                        j.attributes AS jlc_attrs,
                        '' AS lcsc_attrs,
                        '' AS url_slug
                    FROM jlc_components j
                    WHERE j.present = 1 AND j.stock >= ?
                """
            cur = conn.execute(sql, (min_stock,))
            for row in cur:
                lcsc_id = int(row["lcsc"])
                lib_raw = (row["library_type"] or "").lower()
                is_basic = lib_raw in ("base", "basic")
                is_preferred = bool(row["preferred"])
                lib_type = "Basic" if is_basic else ("Preferred" if is_preferred else "Extended")

                # Merge attributes: LCSC attributes base + JLC attributes fill gaps
                attrs = _json_dict(row["lcsc_attrs"])
                for k, v in _json_dict(row["jlc_attrs"]).items():
                    if k not in attrs or not attrs[k]:
                        attrs[k] = v

                yield {
                    "lcsc_id": lcsc_id,
                    "lcsc": f"C{lcsc_id}",
                    "category": row["category"] or "",
                    "subcategory": row["subcategory"] or "",
                    "mfr_part": row["mfr"] or "",
                    "package": row["package"] or "",
                    "joints": int(row["joints"] or 0),
                    "manufacturer": row["manufacturer"] or "",
                    "library_type": lib_type,
                    "is_basic": is_basic,
                    "is_preferred": is_preferred,
                    "description": row["description"] or "",
                    "datasheet": row["datasheet"] or "",
                    "stock": int(row["stock"] or 0),
                    "price": row["price"],
                    "attrs": attrs,
                    "url_slug": row["url_slug"] or "",
                }
        else:
            # Legacy jlcparts / v_components schema
            if "v_components" in tables:
                sql = "SELECT * FROM v_components WHERE stock >= ?"
            else:
                sql = """
                    SELECT c.*, cat.category, cat.subcategory, m.name AS manufacturer
                    FROM components c
                    LEFT JOIN categories cat ON c.category_id = cat.id
                    LEFT JOIN manufacturers m ON c.manufacturer_id = m.id
                    WHERE c.stock >= ?
                """
            cur = conn.execute(sql, (min_stock,))
            for row in cur:
                d = dict(row)
                raw_lcsc = d["lcsc"]
                if isinstance(raw_lcsc, str) and raw_lcsc.upper().startswith("C"):
                    lcsc_id = int(raw_lcsc[1:])
                else:
                    lcsc_id = int(raw_lcsc)
                is_basic = bool(d.get("basic"))
                is_preferred = bool(d.get("preferred"))
                lib_type = "Basic" if is_basic else ("Preferred" if is_preferred else "Extended")
                extra = _json_dict(d.get("extra"))
                attrs = _json_dict(extra.get("attributes")) if "attributes" in extra else extra
                jlc_extra = _json_dict(d.get("jlc_extra"))
                for k, v in (_json_dict(jlc_extra.get("attributes")) if "attributes" in jlc_extra else jlc_extra).items():
                    if k not in attrs or not attrs[k]:
                        attrs[k] = v
                yield {
                    "lcsc_id": lcsc_id,
                    "lcsc": f"C{lcsc_id}",
                    "category": d.get("category") or "",
                    "subcategory": d.get("subcategory") or "",
                    "mfr_part": d.get("mfr") or "",
                    "package": d.get("package") or "",
                    "joints": int(d.get("joints") or 0),
                    "manufacturer": d.get("manufacturer") or "",
                    "library_type": lib_type,
                    "is_basic": is_basic,
                    "is_preferred": is_preferred,
                    "description": d.get("description") or "",
                    "datasheet": d.get("datasheet") or "",
                    "stock": int(d.get("stock") or 0),
                    "price": d.get("price"),
                    "attrs": attrs,
                    "url_slug": "",
                }
    finally:
        conn.close()


def _n(val: Any) -> Any:
    """Encode None as \\N for DuckDB CSV staging."""
    return "\\N" if val is None else val


_WORKER_MEMO: dict[tuple[str, str], Optional[ParsedAttribute]] = {}


def _process_raw_batch_to_csv(
    args: tuple[list[dict[str, Any]], str, str, int],
) -> tuple[int, str, Optional[str], int, int, int]:
    """Normalize a batch of raw component dicts in a worker process and write staged CSVs."""
    raw_batch, source_label, tmp_dir_str, batch_idx = args
    tmp_dir = Path(tmp_dir_str)
    memo = _WORKER_MEMO

    comp_rows: list[tuple[Any, ...]] = []
    attr_rows: list[tuple[Any, ...]] = []

    for raw in raw_batch:
        norm_cat = normalize_category_pair(raw["category"], raw["subcategory"])
        cat = norm_cat.category or raw["category"] or "Uncategorized"
        subcat = norm_cat.subcategory or raw["subcategory"] or "Other"

        tiers = _parse_prices(raw["price"])
        p1 = price_at_qty(tiers, 1)
        p10 = price_at_qty(tiers, 10)
        p100 = price_at_qty(tiers, 100)
        p1000 = price_at_qty(tiers, 1000)

        attrs = dict(raw["attrs"])
        desc = raw["description"]
        if desc:
            try:
                desc_attrs = extractAttributesFromDescription(desc)
                for k, v in desc_attrs.items():
                    if k not in attrs or not attrs[k]:
                        attrs[k] = v
            except Exception:
                pass

        clean_attrs_map: dict[str, str] = {}
        seen_slugs: set[str] = set()
        for raw_k, raw_v in attrs.items():
            if not raw_k or raw_k.lower() in _SKIP_ATTR_KEYS:
                continue
            if raw_v is None:
                continue
            val_s = str(raw_v).strip()
            if not val_s or val_s in ("-", "--"):
                continue

            memo_key = (raw_k, val_s)
            if memo_key in memo:
                parsed = memo[memo_key]
            else:
                parsed = extract_attribute_record(raw_k, val_s)
                memo[memo_key] = parsed

            if parsed is None or parsed.attr_slug in seen_slugs:
                continue
            seen_slugs.add(parsed.attr_slug)
            clean_attrs_map[parsed.attr_name] = parsed.raw_value

            attr_rows.append(
                (
                    raw["lcsc"],
                    cat,
                    subcat,
                    parsed.attr_name,
                    parsed.attr_slug,
                    parsed.raw_name,
                    parsed.raw_value,
                    parsed.unit_type,
                    _n(parsed.val_num),
                    _n(parsed.val_min),
                    _n(parsed.val_max),
                    _n(parsed.val_text),
                )
            )

        lcsc_url = f"https://www.lcsc.com/product-detail/{raw['lcsc']}.html"
        comp_rows.append(
            (
                raw["lcsc"],
                raw["lcsc_id"],
                raw["mfr_part"],
                raw["manufacturer"],
                cat,
                subcat,
                raw["package"],
                raw["library_type"],
                raw["is_basic"],
                raw["is_preferred"],
                raw["joints"],
                raw["stock"],
                _n(p1),
                _n(p10),
                _n(p100),
                _n(p1000),
                json.dumps(tiers, separators=(",", ":")),
                raw["datasheet"],
                lcsc_url,
                desc,
                json.dumps(clean_attrs_map, ensure_ascii=False, separators=(",", ":")),
                source_label,
            )
        )

    comp_csv = tmp_dir / f"comp_{batch_idx}.csv"
    with open(comp_csv, "w", newline="", encoding="utf-8") as f:
        csv.writer(f).writerows(comp_rows)

    attr_csv_str: Optional[str] = None
    if attr_rows:
        attr_csv = tmp_dir / f"attr_{batch_idx}.csv"
        with open(attr_csv, "w", newline="", encoding="utf-8") as f:
            csv.writer(f).writerows(attr_rows)
        attr_csv_str = str(attr_csv)

    return batch_idx, str(comp_csv), attr_csv_str, len(comp_rows), len(attr_rows), len(memo)


def _load_staged_csvs(
    conn: duckdb.DuckDBPyConnection,
    comp_csv_str: str,
    attr_csv_str: Optional[str],
) -> None:
    """Load pre-written batch CSV files into DuckDB and delete them."""
    comp_csv = Path(comp_csv_str)
    conn.execute(
        f"""
        INSERT INTO components
        SELECT * FROM read_csv(
            '{comp_csv.as_posix()}',
            header=false,
            quote='"',
            escape='"',
            nullstr='\\N',
            columns={{
                'lcsc': 'VARCHAR',
                'lcsc_id': 'BIGINT',
                'mfr_part': 'VARCHAR',
                'manufacturer': 'VARCHAR',
                'category': 'VARCHAR',
                'subcategory': 'VARCHAR',
                'package': 'VARCHAR',
                'library_type': 'VARCHAR',
                'is_basic': 'BOOLEAN',
                'is_preferred': 'BOOLEAN',
                'joints': 'BIGINT',
                'stock': 'BIGINT',
                'price_1': 'DOUBLE',
                'price_10': 'DOUBLE',
                'price_100': 'DOUBLE',
                'price_1000': 'DOUBLE',
                'price_json': 'VARCHAR',
                'datasheet': 'VARCHAR',
                'lcsc_url': 'VARCHAR',
                'description': 'VARCHAR',
                'attrs_json': 'VARCHAR',
                'source': 'VARCHAR'
            }}
        )
        """
    )
    comp_csv.unlink(missing_ok=True)

    if attr_csv_str:
        attr_csv = Path(attr_csv_str)
        conn.execute(
            f"""
            INSERT INTO component_attrs
            SELECT * FROM read_csv(
                '{attr_csv.as_posix()}',
                header=false,
                quote='"',
                escape='"',
                nullstr='\\N',
                columns={{
                    'lcsc': 'VARCHAR',
                    'category': 'VARCHAR',
                    'subcategory': 'VARCHAR',
                    'attr_name': 'VARCHAR',
                    'attr_slug': 'VARCHAR',
                    'raw_name': 'VARCHAR',
                    'raw_value': 'VARCHAR',
                    'unit_type': 'VARCHAR',
                    'val_num': 'DOUBLE',
                    'val_min': 'DOUBLE',
                    'val_max': 'DOUBLE',
                    'val_text': 'VARCHAR'
                }}
            )
            """
        )
        attr_csv.unlink(missing_ok=True)


def build_duckdb_from_sqlite(
    sqlite_path: Path,
    db_path: Path,
    *,
    source_label: str = "sqlite",
    min_stock: int = 0,
    limit: Optional[int] = None,
    batch_size: int = 40_000,
    workers: Optional[int] = None,
    progress: ProgressFn = None,
) -> dict[str, Any]:
    """Ingest a jlcparts/CDFER SQLite file into a fresh normalized DuckDB database."""
    t0 = time.monotonic()
    sqlite_path = Path(sqlite_path)
    db_path = Path(db_path)
    db_path.parent.mkdir(parents=True, exist_ok=True)

    if workers is None:
        workers = 1 if (limit is not None and limit < batch_size) else max(1, min(os.cpu_count() or 4, 8))

    # Build into a temp sibling file and atomically replace on success
    tmp_db = db_path.with_suffix(db_path.suffix + ".building")
    if tmp_db.exists():
        tmp_db.unlink()
    wal = Path(str(tmp_db) + ".wal")
    if wal.exists():
        wal.unlink()

    total_components = 0
    total_attrs = 0
    unique_attr_pairs = 0
    batch_idx = 0

    duck_tmp = db_path.parent / ".duckdb_tmp"
    duck_tmp.mkdir(parents=True, exist_ok=True)
    conn = duckdb.connect(
        str(tmp_db),
        config={
            "memory_limit": "2GB",
            "temp_directory": duck_tmp.as_posix(),
            "max_temp_directory_size": "20GB",
            "preserve_insertion_order": "false",
        },
    )
    try:
        init_schema(conn)

        def _chunk_iter() -> Iterator[tuple[int, list[dict[str, Any]]]]:
            nonlocal batch_idx
            seen = 0
            chunk: list[dict[str, Any]] = []
            for raw in _iter_source_rows(sqlite_path, min_stock=min_stock):
                if limit is not None and seen >= limit:
                    break
                chunk.append(raw)
                seen += 1
                if len(chunk) >= batch_size:
                    batch_idx += 1
                    yield batch_idx, chunk
                    chunk = []
            if chunk:
                batch_idx += 1
                yield batch_idx, chunk

        with tempfile.TemporaryDirectory(prefix="lcsc_duckdb_stage_") as td:
            if workers <= 1:
                _WORKER_MEMO.clear()
                for idx, chunk in _chunk_iter():
                    _, comp_csv, attr_csv, n_comp, n_attr, n_memo = _process_raw_batch_to_csv(
                        (chunk, source_label, td, idx)
                    )
                    _load_staged_csvs(conn, comp_csv, attr_csv)
                    total_components += n_comp
                    total_attrs += n_attr
                    unique_attr_pairs = n_memo
                    _log(
                        progress,
                        f"Ingested {total_components:,} components / {total_attrs:,} attrs "
                        f"({time.monotonic() - t0:.1f}s)",
                    )
            else:
                _log(progress, f"Normalizing with {workers} parallel worker processes...")
                pending = []
                max_in_flight = workers * 2
                with ProcessPoolExecutor(max_workers=workers) as pool:
                    for idx, chunk in _chunk_iter():
                        pending.append(
                            pool.submit(_process_raw_batch_to_csv, (chunk, source_label, td, idx))
                        )
                        if len(pending) >= max_in_flight:
                            fut = pending.pop(0)
                            _, comp_csv, attr_csv, n_comp, n_attr, n_memo = fut.result()
                            _load_staged_csvs(conn, comp_csv, attr_csv)
                            total_components += n_comp
                            total_attrs += n_attr
                            unique_attr_pairs = max(unique_attr_pairs, n_memo)
                            _log(
                                progress,
                                f"Ingested {total_components:,} components / {total_attrs:,} attrs "
                                f"({time.monotonic() - t0:.1f}s)",
                            )
                    for fut in pending:
                        _, comp_csv, attr_csv, n_comp, n_attr, n_memo = fut.result()
                        _load_staged_csvs(conn, comp_csv, attr_csv)
                        total_components += n_comp
                        total_attrs += n_attr
                        unique_attr_pairs = max(unique_attr_pairs, n_memo)
                        _log(
                            progress,
                            f"Ingested {total_components:,} components / {total_attrs:,} attrs "
                            f"({time.monotonic() - t0:.1f}s)",
                        )

        _log(progress, "Sorting tables for DuckDB zonemaps and computing category/attribute stats...")
        optimize_and_summarize(conn, temp_dir=duck_tmp)

        built_at = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
        meta_rows = [
            ("schema_version", SCHEMA_VERSION),
            ("source", source_label),
            ("source_file", str(sqlite_path)),
            ("built_at", built_at),
            ("min_stock_filter", str(min_stock)),
            ("total_components", str(total_components)),
            ("total_attrs", str(total_attrs)),
            ("unique_attr_pairs", str(unique_attr_pairs)),
        ]
        conn.executemany(
            "INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)",
            meta_rows,
        )
        conn.execute("CHECKPOINT")
    except Exception:
        conn.close()
        shutil.rmtree(duck_tmp, ignore_errors=True)
        tmp_db.unlink(missing_ok=True)
        raise
    else:
        conn.close()
        shutil.rmtree(duck_tmp, ignore_errors=True)

    os.replace(tmp_db, db_path)
    elapsed = round(time.monotonic() - t0, 2)
    size_mb = round(db_path.stat().st_size / (1024 * 1024), 2)
    _log(
        progress,
        f"Done! {total_components:,} components, {total_attrs:,} attributes -> {db_path} ({size_mb} MB) in {elapsed}s",
    )
    return {
        "db_path": str(db_path),
        "source": source_label,
        "total_components": total_components,
        "total_attrs": total_attrs,
        "unique_attr_pairs": unique_attr_pairs,
        "db_size_mb": size_mb,
        "elapsed_seconds": elapsed,
    }
