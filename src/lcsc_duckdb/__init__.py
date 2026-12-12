"""lcsc-duckdb: DuckDB-powered parametric LCSC/JLCPCB component search engine."""

from .ingest import build_duckdb_from_sqlite, download_cdfer_sqlite, download_yaqwsx_sqlite
from .schema import default_db_path, export_parquet
from .search import AttrFilter, CatalogDB, parse_cli_filter, validate_readonly_sql
from .units import ParsedAttribute, extract_attribute_record, parse_si_value, slugify_attr

__all__ = [
    "AttrFilter",
    "CatalogDB",
    "ParsedAttribute",
    "build_duckdb_from_sqlite",
    "default_db_path",
    "download_cdfer_sqlite",
    "download_yaqwsx_sqlite",
    "export_parquet",
    "extract_attribute_record",
    "parse_cli_filter",
    "parse_si_value",
    "slugify_attr",
    "validate_readonly_sql",
]
