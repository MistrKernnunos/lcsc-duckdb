"""Parametric range search, attribute discovery, and safe read-only DuckDB SQL."""

from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional, Sequence

import duckdb

from .schema import default_db_path
from .units import parse_si_value, slugify_attr

_ALLOWED_SQL_PREFIXES = (
    "select",
    "with",
    "from",
    "show",
    "describe",
    "desc",
    "explain",
    "summarize",
    "pivot",
    "unpivot",
    "values",
)

_FORBIDDEN_SQL_RE = re.compile(
    r"\b(insert|update|delete|drop|alter|create|replace|truncate|copy|attach|detach|"
    r"install|load|pragma|export|import|checkpoint|vacuum|call|set|reset)\b",
    re.IGNORECASE,
)


@dataclass
class AttrFilter:
    """Declarative parametric filter for one attribute."""

    attr: str
    min: Any = None
    max: Any = None
    eq: Any = None
    tol_pct: Optional[float] = None
    covers: Optional[Sequence[Any]] = None
    within: Optional[Sequence[Any]] = None
    overlaps: Optional[Sequence[Any]] = None
    val_min_le: Any = None
    val_min_ge: Any = None
    val_max_le: Any = None
    val_max_ge: Any = None
    in_values: Optional[Sequence[str]] = None
    contains: Optional[str] = None
    unit_type: Optional[str] = None

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "AttrFilter":
        return cls(
            attr=str(d["attr"]),
            min=d.get("min"),
            max=d.get("max"),
            eq=d.get("eq"),
            tol_pct=d.get("tol_pct"),
            covers=d.get("covers"),
            within=d.get("within"),
            overlaps=d.get("overlaps"),
            val_min_le=d.get("val_min_le"),
            val_min_ge=d.get("val_min_ge"),
            val_max_le=d.get("val_max_le"),
            val_max_ge=d.get("val_max_ge"),
            in_values=d.get("in") or d.get("in_values"),
            contains=d.get("contains"),
            unit_type=d.get("unit_type"),
        )


def parse_cli_filter(expr: str) -> AttrFilter:
    """Parse a concise CLI filter expression into an AttrFilter.

    Supported forms:
      - 'attr:covers:-1V..12V'
      - 'attr:within:2.7V..5.5V'
      - 'attr:overlaps:3.0V..3.6V'
      - 'attr:in:X7R,C0G'
      - 'attr~substring' or 'attr:contains:substring'
      - 'attr>=500kHz', 'attr<=1.0mm', 'attr=10kΩ'
    """
    text = expr.strip()

    # Colon form: attr:op:value
    m_colon = re.match(
        r"^([^:=<>~]+?):(covers|within|overlaps|in|contains|min|max|eq|val_min_le|val_min_ge|val_max_le|val_max_ge):(.+)$",
        text,
        re.IGNORECASE,
    )
    if m_colon:
        attr, op, raw = m_colon.group(1).strip(), m_colon.group(2).lower(), m_colon.group(3).strip()
        if op in ("covers", "within", "overlaps"):
            parts = re.split(r"\.\.|,", raw, maxsplit=1)
            if len(parts) != 2:
                raise ValueError(f"Range filter '{expr}' must use 'low..high' or 'low,high'")
            return AttrFilter(attr=attr, **{op: [parts[0].strip(), parts[1].strip()]})
        if op == "in":
            return AttrFilter(attr=attr, in_values=[x.strip() for x in raw.split(",") if x.strip()])
        return AttrFilter(attr=attr, **{op: raw})

    # Operator form: attr>=val, attr<=val, attr=val, attr~val
    m_op = re.match(r"^([^=<>~]+?)(>=|<=|=|~)(.+)$", text)
    if m_op:
        attr, op, raw = m_op.group(1).strip(), m_op.group(2), m_op.group(3).strip()
        if op == ">=":
            return AttrFilter(attr=attr, min=raw)
        if op == "<=":
            return AttrFilter(attr=attr, max=raw)
        if op == "=":
            return AttrFilter(attr=attr, eq=raw)
        if op == "~":
            return AttrFilter(attr=attr, contains=raw)

    raise ValueError(
        f"Could not parse filter '{expr}'. Examples: 'resistance=10kΩ', 'height<=1.0mm', "
        f"'common_mode_voltage_range:covers:-1V..12V', 'temperature_coefficient:in:X7R,C0G'"
    )


def _strip_sql_comments(sql: str) -> str:
    s = re.sub(r"--[^\n]*", " ", sql)
    s = re.sub(r"/\*.*?\*/", " ", s, flags=re.DOTALL)
    return s.strip()


def validate_readonly_sql(sql: str) -> str:
    """Ensure SQL is a single read-only query (defense-in-depth alongside DuckDB read_only)."""
    cleaned = _strip_sql_comments(sql).rstrip(";").strip()
    if not cleaned:
        raise ValueError("Empty SQL query")
    # Strip single-quoted string literals before checking for extra semicolons or forbidden keywords
    without_strings = re.sub(r"'(?:''|[^'])*'", "''", cleaned)
    if ";" in without_strings:
        raise ValueError("Multiple SQL statements are not allowed")
    first_word = cleaned.split(None, 1)[0].lower()
    if first_word not in _ALLOWED_SQL_PREFIXES:
        raise ValueError(f"Only read-only queries are allowed (got '{first_word}')")
    m = _FORBIDDEN_SQL_RE.search(without_strings)
    if m:
        raise ValueError(f"Forbidden SQL keyword in read-only query: '{m.group(1)}'")
    return cleaned


class CatalogDB:
    """High-level query and SQL interface to the LCSC/JLCPCB DuckDB catalog."""

    def __init__(self, db_path: Optional[Path | str] = None):
        self.db_path = Path(db_path).expanduser() if db_path else default_db_path()
        if not self.db_path.exists():
            raise FileNotFoundError(
                f"Catalog DuckDB not found at {self.db_path}. Run `lcsc-db sync` first."
            )

    def _connect(self, *, sandboxed: bool = False) -> duckdb.DuckDBPyConnection:
        cfg: dict[str, Any] = {}
        if sandboxed:
            cfg["enable_external_access"] = "false"
        return duckdb.connect(str(self.db_path), read_only=True, config=cfg)

    def stats(self) -> dict[str, Any]:
        """Return catalog overview statistics and metadata."""
        conn = self._connect()
        try:
            meta = dict(conn.execute("SELECT key, value FROM meta").fetchall())
            row = conn.execute("""
                SELECT
                    COUNT(*) AS total_components,
                    COUNT(*) FILTER (WHERE stock > 0) AS in_stock_components,
                    COUNT(*) FILTER (WHERE is_basic AND stock > 0) AS basic_in_stock,
                    COUNT(*) FILTER (WHERE is_preferred AND stock > 0) AS preferred_in_stock,
                    COUNT(DISTINCT category) AS category_count,
                    COUNT(DISTINCT (category, subcategory)) AS subcategory_count
                FROM components
            """).fetchone()
            attr_cnt, unique_slugs = conn.execute(
                "SELECT COUNT(*), COUNT(DISTINCT attr_slug) FROM component_attrs"
            ).fetchone()
            return {
                "db_path": str(self.db_path),
                "db_size_mb": round(self.db_path.stat().st_size / (1024 * 1024), 2),
                "meta": meta,
                "total_components": int(row[0]),
                "in_stock_components": int(row[1]),
                "basic_in_stock": int(row[2]),
                "preferred_in_stock": int(row[3]),
                "category_count": int(row[4]),
                "subcategory_count": int(row[5]),
                "total_attributes": int(attr_cnt),
                "unique_attribute_keys": int(unique_slugs),
            }
        finally:
            conn.close()

    def list_categories(
        self,
        query: Optional[str] = None,
        *,
        in_stock_only: bool = True,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        """List categories and subcategories with component counts."""
        conn = self._connect()
        try:
            where = []
            params: list[Any] = []
            if in_stock_only:
                where.append("in_stock_parts > 0")
            if query:
                pat = f"%{query.strip()}%"
                where.append("(category ILIKE ? OR subcategory ILIKE ?)")
                params.extend([pat, pat])
            where_sql = f"WHERE {' AND '.join(where)}" if where else ""
            params.append(limit)
            rows = conn.execute(
                f"""
                SELECT category, subcategory, total_parts, in_stock_parts, basic_parts, preferred_parts
                FROM category_stats
                {where_sql}
                ORDER BY in_stock_parts DESC, category, subcategory
                LIMIT ?
                """,
                params,
            ).fetchall()
            return [
                {
                    "category": r[0],
                    "subcategory": r[1],
                    "total_parts": int(r[2]),
                    "in_stock_parts": int(r[3]),
                    "basic_parts": int(r[4]),
                    "preferred_parts": int(r[5]),
                }
                for r in rows
            ]
        finally:
            conn.close()

    def describe_attributes(
        self,
        category: Optional[str] = None,
        subcategory: Optional[str] = None,
        attr_query: Optional[str] = None,
        *,
        limit: int = 80,
    ) -> list[dict[str, Any]]:
        """Return available attribute slugs, units, SI bounds/quantiles, and top sample values."""
        conn = self._connect()
        try:
            where = []
            params: list[Any] = []
            if category:
                where.append("category ILIKE ?")
                params.append(f"%{category.strip()}%")
            if subcategory:
                where.append("subcategory ILIKE ?")
                params.append(f"%{subcategory.strip()}%")
            if attr_query:
                q = f"%{attr_query.strip()}%"
                where.append("(attr_slug ILIKE ? OR attr_name ILIKE ?)")
                params.extend([q, q])
            where_sql = f"WHERE {' AND '.join(where)}" if where else ""

            if category or subcategory:
                params.append(limit)
                rows = conn.execute(
                    f"""
                    SELECT
                        category, subcategory, attr_slug, attr_name, unit_type,
                        part_count, numeric_count, min_val, max_val, p05_val, p50_val, p95_val,
                        sample_values_json
                    FROM category_attr_stats
                    {where_sql}
                    ORDER BY part_count DESC, attr_slug
                    LIMIT ?
                    """,
                    params,
                ).fetchall()
                return [
                    {
                        "category": r[0],
                        "subcategory": r[1],
                        "attr_slug": r[2],
                        "attr_name": r[3],
                        "unit_type": r[4],
                        "part_count": int(r[5]),
                        "numeric_count": int(r[6]),
                        "min_val": r[7],
                        "max_val": r[8],
                        "p05_val": r[9],
                        "p50_val": r[10],
                        "p95_val": r[11],
                        "sample_values": json.loads(r[12]) if r[12] else [],
                    }
                    for r in rows
                ]

            # Global aggregation across all categories when no category specified
            params.append(limit)
            rows = conn.execute(
                f"""
                SELECT
                    attr_slug,
                    MODE(attr_name) AS attr_name,
                    MODE(unit_type) AS unit_type,
                    SUM(part_count) AS part_count,
                    SUM(numeric_count) AS numeric_count,
                    MIN(min_val) AS min_val,
                    MAX(max_val) AS max_val
                FROM category_attr_stats
                {where_sql}
                GROUP BY attr_slug
                ORDER BY part_count DESC, attr_slug
                LIMIT ?
                """,
                params,
            ).fetchall()
            return [
                {
                    "attr_slug": r[0],
                    "attr_name": r[1],
                    "unit_type": r[2],
                    "part_count": int(r[3]),
                    "numeric_count": int(r[4]),
                    "min_val": r[5],
                    "max_val": r[6],
                }
                for r in rows
            ]
        finally:
            conn.close()

    def _infer_attr_unit_type(
        self,
        conn: duckdb.DuckDBPyConnection,
        attr_slug: str,
        category: Optional[str],
        subcategory: Optional[str],
    ) -> Optional[str]:
        where = ["(attr_slug = ? OR attr_name ILIKE ?)"]
        params: list[Any] = [attr_slug, attr_slug]
        if category:
            where.append("category ILIKE ?")
            params.append(f"%{category.strip()}%")
        if subcategory:
            where.append("subcategory ILIKE ?")
            params.append(f"%{subcategory.strip()}%")
        row = conn.execute(
            f"""
            SELECT unit_type
            FROM category_attr_stats
            WHERE {' AND '.join(where)}
            ORDER BY part_count DESC
            LIMIT 1
            """,
            params,
        ).fetchone()
        return row[0] if row else None

    def _compile_attr_filter(
        self,
        conn: duckdb.DuckDBPyConnection,
        flt: AttrFilter,
        category: Optional[str],
        subcategory: Optional[str],
    ) -> tuple[str, list[Any]]:
        slug = slugify_attr(flt.attr)
        expected_unit = flt.unit_type or self._infer_attr_unit_type(conn, slug, category, subcategory)

        conds = ["a.lcsc = c.lcsc", "(a.attr_slug = ? OR a.attr_name ILIKE ? OR a.raw_name ILIKE ?)"]
        params: list[Any] = [slug, flt.attr.strip(), flt.attr.strip()]

        def _num(v: Any) -> float:
            parsed, _ = parse_si_value(v, expected_unit_type=expected_unit)
            if parsed is None:
                raise ValueError(f"Could not parse numeric/SI value '{v}' for attribute '{flt.attr}'")
            return parsed

        if flt.covers is not None:
            lo = _num(flt.covers[0])
            hi = _num(flt.covers[1])
            if lo > hi:
                lo, hi = hi, lo
            conds.append("a.val_min IS NOT NULL AND a.val_min <= ? AND a.val_max >= ?")
            params.extend([lo, hi])

        if flt.within is not None:
            lo = _num(flt.within[0])
            hi = _num(flt.within[1])
            if lo > hi:
                lo, hi = hi, lo
            conds.append("a.val_min IS NOT NULL AND a.val_min >= ? AND a.val_max <= ?")
            params.extend([lo, hi])

        if flt.overlaps is not None:
            lo = _num(flt.overlaps[0])
            hi = _num(flt.overlaps[1])
            if lo > hi:
                lo, hi = hi, lo
            conds.append("a.val_min IS NOT NULL AND a.val_max >= ? AND a.val_min <= ?")
            params.extend([lo, hi])

        if flt.min is not None:
            v = _num(flt.min)
            conds.append("a.val_max IS NOT NULL AND a.val_max >= ?")
            params.append(v)

        if flt.max is not None:
            v = _num(flt.max)
            conds.append("a.val_min IS NOT NULL AND a.val_min <= ?")
            params.append(v)

        if flt.val_min_le is not None:
            conds.append("a.val_min IS NOT NULL AND a.val_min <= ?")
            params.append(_num(flt.val_min_le))
        if flt.val_min_ge is not None:
            conds.append("a.val_min IS NOT NULL AND a.val_min >= ?")
            params.append(_num(flt.val_min_ge))
        if flt.val_max_le is not None:
            conds.append("a.val_max IS NOT NULL AND a.val_max <= ?")
            params.append(_num(flt.val_max_le))
        if flt.val_max_ge is not None:
            conds.append("a.val_max IS NOT NULL AND a.val_max >= ?")
            params.append(_num(flt.val_max_ge))

        if flt.eq is not None:
            parsed, _ = parse_si_value(flt.eq, expected_unit_type=expected_unit)
            if parsed is not None:
                tol = (flt.tol_pct if flt.tol_pct is not None else 0.001) / 100.0
                delta = abs(parsed) * tol if parsed != 0 else 1e-12
                conds.append(
                    "a.val_min IS NOT NULL AND a.val_min <= ? AND a.val_max >= ?"
                )
                params.extend([parsed + delta, parsed - delta])
            else:
                s = str(flt.eq).strip()
                conds.append("(a.raw_value ILIKE ? OR a.val_text ILIKE ?)")
                params.extend([s, s])

        if flt.in_values:
            placeholders = ", ".join("?" for _ in flt.in_values)
            lowered = [v.strip().lower() for v in flt.in_values]
            conds.append(
                f"(LOWER(a.raw_value) IN ({placeholders}) OR LOWER(COALESCE(a.val_text, '')) IN ({placeholders}))"
            )
            params.extend(lowered)
            params.extend(lowered)

        if flt.contains is not None:
            pat = f"%{flt.contains.strip()}%"
            conds.append("(a.raw_value ILIKE ? OR COALESCE(a.val_text, '') ILIKE ?)")
            params.extend([pat, pat])

        subquery = f"EXISTS (SELECT 1 FROM component_attrs a WHERE {' AND '.join(conds)})"
        return subquery, params

    def search(
        self,
        *,
        query: Optional[str] = None,
        category: Optional[str] = None,
        subcategory: Optional[str] = None,
        package: Optional[str] = None,
        manufacturer: Optional[str] = None,
        library_type: Optional[str] = None,
        min_stock: int = 1,
        max_price: Optional[float] = None,
        price_qty: int = 1,
        filters: Optional[Sequence[AttrFilter | dict[str, Any]]] = None,
        sort_by: str = "stock_desc",
        limit: int = 25,
        offset: int = 0,
    ) -> dict[str, Any]:
        """Parametric search over components and normalized SI attributes."""
        t0 = time.monotonic()
        conn = self._connect()
        try:
            where: list[str] = []
            params: list[Any] = []

            if min_stock is not None and min_stock > 0:
                where.append("c.stock >= ?")
                params.append(int(min_stock))

            if category:
                where.append("c.category ILIKE ?")
                params.append(f"%{category.strip()}%")

            if subcategory:
                where.append("c.subcategory ILIKE ?")
                params.append(f"%{subcategory.strip()}%")

            if package:
                where.append("c.package ILIKE ?")
                params.append(f"%{package.strip()}%")

            if manufacturer:
                where.append("c.manufacturer ILIKE ?")
                params.append(f"%{manufacturer.strip()}%")

            if library_type and library_type.lower() != "all":
                lt = library_type.strip().lower()
                if lt == "basic":
                    where.append("c.is_basic")
                elif lt == "preferred":
                    where.append("c.is_preferred")
                elif lt in ("basic_or_preferred", "basic+preferred"):
                    where.append("(c.is_basic OR c.is_preferred)")
                elif lt == "extended":
                    where.append("c.library_type = 'Extended'")

            price_col = (
                "c.price_1000"
                if price_qty >= 1000
                else ("c.price_100" if price_qty >= 100 else ("c.price_10" if price_qty >= 10 else "c.price_1"))
            )
            if max_price is not None:
                where.append(f"{price_col} IS NOT NULL AND {price_col} <= ?")
                params.append(float(max_price))

            if query:
                for token in query.strip().split():
                    pat = f"%{token}%"
                    where.append(
                        "(c.lcsc ILIKE ? OR c.mfr_part ILIKE ? OR c.manufacturer ILIKE ? "
                        "OR c.package ILIKE ? OR c.description ILIKE ? OR c.attrs_json ILIKE ?)"
                    )
                    params.extend([pat, pat, pat, pat, pat, pat])

            if filters:
                for raw_f in filters:
                    flt = raw_f if isinstance(raw_f, AttrFilter) else AttrFilter.from_dict(raw_f)
                    sub_sql, sub_params = self._compile_attr_filter(conn, flt, category, subcategory)
                    where.append(sub_sql)
                    params.extend(sub_params)

            where_sql = f"WHERE {' AND '.join(where)}" if where else ""

            order_map = {
                "stock_desc": "c.stock DESC, c.is_basic DESC, c.price_1 ASC NULLS LAST",
                "price_asc": f"{price_col} ASC NULLS LAST, c.stock DESC",
                "price_desc": f"{price_col} DESC NULLS LAST, c.stock DESC",
                "basic_first": f"c.is_basic DESC, c.is_preferred DESC, {price_col} ASC NULLS LAST, c.stock DESC",
            }
            order_sql = order_map.get(sort_by, order_map["stock_desc"])

            total_matches = int(
                conn.execute(f"SELECT COUNT(*) FROM components c {where_sql}", params).fetchone()[0]
            )

            rows = conn.execute(
                f"""
                SELECT
                    c.lcsc, c.mfr_part, c.manufacturer, c.category, c.subcategory,
                    c.package, c.library_type, c.stock,
                    c.price_1, c.price_10, c.price_100, c.price_1000,
                    c.datasheet, c.lcsc_url, c.description, c.attrs_json
                FROM components c
                {where_sql}
                ORDER BY {order_sql}
                LIMIT ? OFFSET ?
                """,
                [*params, int(limit), int(offset)],
            ).fetchall()

            parts = [
                {
                    "lcsc": r[0],
                    "mfr_part": r[1],
                    "manufacturer": r[2],
                    "category": r[3],
                    "subcategory": r[4],
                    "package": r[5],
                    "library_type": r[6],
                    "stock": int(r[7]),
                    "price_1": r[8],
                    "price_10": r[9],
                    "price_100": r[10],
                    "price_1000": r[11],
                    "datasheet": r[12],
                    "lcsc_url": r[13],
                    "description": r[14],
                    "attrs": json.loads(r[15]) if r[15] else {},
                }
                for r in rows
            ]
            return {
                "total_matches": total_matches,
                "returned": len(parts),
                "offset": offset,
                "elapsed_ms": round((time.monotonic() - t0) * 1000, 1),
                "parts": parts,
            }
        finally:
            conn.close()

    def get_part(self, lcsc: str) -> Optional[dict[str, Any]]:
        """Return full component record, price tiers, and all parsed SI attributes."""
        code = lcsc.strip().upper()
        if not code.startswith("C"):
            code = f"C{code}"
        conn = self._connect()
        try:
            r = conn.execute(
                """
                SELECT
                    lcsc, lcsc_id, mfr_part, manufacturer, category, subcategory,
                    package, library_type, is_basic, is_preferred, joints, stock,
                    price_1, price_10, price_100, price_1000, price_json,
                    datasheet, lcsc_url, description, source
                FROM components
                WHERE lcsc = ?
                """,
                [code],
            ).fetchone()
            if not r:
                return None

            attr_rows = conn.execute(
                """
                SELECT attr_slug, attr_name, raw_name, raw_value, unit_type,
                       val_num, val_min, val_max, val_text
                FROM component_attrs
                WHERE lcsc = ?
                ORDER BY attr_slug
                """,
                [code],
            ).fetchall()

            return {
                "lcsc": r[0],
                "lcsc_id": int(r[1]),
                "mfr_part": r[2],
                "manufacturer": r[3],
                "category": r[4],
                "subcategory": r[5],
                "package": r[6],
                "library_type": r[7],
                "is_basic": bool(r[8]),
                "is_preferred": bool(r[9]),
                "joints": int(r[10]),
                "stock": int(r[11]),
                "price_1": r[12],
                "price_10": r[13],
                "price_100": r[14],
                "price_1000": r[15],
                "prices": json.loads(r[16]) if r[16] else [],
                "datasheet": r[17],
                "lcsc_url": r[18],
                "description": r[19],
                "source": r[20],
                "attributes": [
                    {
                        "attr_slug": a[0],
                        "attr_name": a[1],
                        "raw_name": a[2],
                        "raw_value": a[3],
                        "unit_type": a[4],
                        "val_num": a[5],
                        "val_min": a[6],
                        "val_max": a[7],
                        "val_text": a[8],
                    }
                    for a in attr_rows
                ],
            }
        finally:
            conn.close()

    def query_sql(
        self,
        sql: str,
        params: Optional[Sequence[Any]] = None,
        *,
        max_rows: int = 200,
    ) -> dict[str, Any]:
        """Execute a sandboxed read-only DuckDB SQL query and return JSON-friendly results."""
        cleaned = validate_readonly_sql(sql)
        t0 = time.monotonic()
        conn = self._connect(sandboxed=True)
        try:
            cur = conn.execute(cleaned, list(params) if params else [])
            columns = [desc[0] for desc in (cur.description or [])]
            fetched = cur.fetchmany(max_rows + 1)
            truncated = len(fetched) > max_rows
            if truncated:
                fetched = fetched[:max_rows]
            rows = [dict(zip(columns, row)) for row in fetched]
            return {
                "columns": columns,
                "row_count": len(rows),
                "truncated": truncated,
                "elapsed_ms": round((time.monotonic() - t0) * 1000, 1),
                "rows": rows,
            }
        finally:
            conn.close()
