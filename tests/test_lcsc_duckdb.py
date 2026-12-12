"""Unit and integration tests for lcsc-duckdb."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import duckdb
import pytest
from click.testing import CliRunner

from lcsc_duckdb.cli import cli
from lcsc_duckdb.ingest import build_duckdb_from_sqlite
from lcsc_duckdb.mcp_server import create_server
from lcsc_duckdb.schema import export_parquet
from lcsc_duckdb.search import AttrFilter, CatalogDB, parse_cli_filter, validate_readonly_sql
from lcsc_duckdb.units import extract_attribute_record, parse_si_value


def _make_sample_source_v2_sqlite(path: Path) -> Path:
    """Create a realistic yaqwsx/CDFER source-db-v2 SQLite fixture."""
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO meta VALUES ('format', 'source-db-v2');

        CREATE TABLE jlc_components (
            lcsc INTEGER PRIMARY KEY,
            fetched_at INTEGER NOT NULL,
            present INTEGER NOT NULL,
            sync_seen INTEGER NOT NULL DEFAULT 1,
            category TEXT NOT NULL,
            subcategory TEXT NOT NULL,
            mfr TEXT NOT NULL,
            package TEXT NOT NULL,
            joints INTEGER NOT NULL,
            manufacturer TEXT NOT NULL,
            library_type TEXT NOT NULL,
            preferred INTEGER NOT NULL,
            last_on_stock INTEGER NOT NULL,
            description TEXT NOT NULL,
            datasheet TEXT NOT NULL,
            stock INTEGER NOT NULL,
            price TEXT NOT NULL,
            attributes TEXT NOT NULL
        );

        CREATE TABLE lcsc_components (
            lcsc INTEGER PRIMARY KEY,
            fetched_at INTEGER NOT NULL,
            manufacturer TEXT NOT NULL,
            attributes TEXT NOT NULL,
            image TEXT,
            url_slug TEXT
        );
    """)

    rows = [
        # Current-sense amps with varying common-mode ranges (classic range-covering test)
        (
            6051860, 1700000000, 1, 1,
            "Amplifiers", "Current Sense Amplifiers", "INA241A3IDDFR", "SOT-23-8", 8,
            "Texas Instruments", "expand", 0, 1700000000,
            "-5V~110V 50V/V 1.1MHz Current Sense Amplifier SOT-23-8",
            "https://datasheet.lcsc.com/ina241.pdf", 5979,
            "1-9:3.47,10-29:3.10,100-:2.60",
            json.dumps({
                "Common Mode Voltage Range": "-5V~110V",
                "Supply Voltage": "2.7V~20V",
                "Bandwidth": "1.1MHz",
                "Gain": "50V/V",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        (
            2060769, 1700000000, 1, 1,
            "Amplifiers", "Current Sense Amplifiers", "INA240A1DR", "SOIC-8", 8,
            "Texas Instruments", "expand", 1, 1700000000,
            "-4V~80V 20V/V 400kHz Current Sense Amplifier SOIC-8",
            "https://datasheet.lcsc.com/ina240.pdf", 14442,
            "1-9:0.94,10-29:0.85,100-:0.72",
            json.dumps({
                "Common Mode Voltage Range": "-4V~80V",
                "Supply Voltage": "2.7V~5.5V",
                "Bandwidth": "400kHz",
                "Gain": "20V/V",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        (
            54934062, 1700000000, 1, 1,
            "Amplifiers", "Current Sense Amplifiers", "COSINA241A2", "SOT-23-8", 8,
            "COSINE", "expand", 0, 1700000000,
            "0V~120V 50V/V Current Sense Amplifier SOT-23-8",
            "https://datasheet.lcsc.com/cosina241.pdf", 2500,
            "1-9:0.45,10-29:0.40",
            json.dumps({
                "Common Mode Voltage Range": "0V~120V",
                "Supply Voltage": "3.0V~20V",
                "Bandwidth": "800kHz",
                "Gain": "50V/V",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        # Basic resistor + capacitor
        (
            25744, 1700000000, 1, 1,
            "Resistors", "Chip Resistor - Surface Mount", "0402WGF1002TCE", "0402", 2,
            "UNI-ROYAL", "base", 0, 1700000000,
            "10kΩ ±1% 62.5mW 0402 Chip Resistor",
            "https://datasheet.lcsc.com/r10k.pdf", 950000,
            "1-99:0.0020,100-999:0.0012",
            json.dumps({
                "Resistance": "10kΩ",
                "Tolerance": "±1%",
                "Power(Watts)": "1/16W",
                "Operating Temperature": "-55℃~+155℃",
            }),
        ),
        (
            1525, 1700000000, 1, 1,
            "Capacitors", "Multilayer Ceramic Capacitors MLCC - SMD/SMT", "CL05B104KO5NNNC", "0402", 2,
            "Samsung", "base", 0, 1700000000,
            "100nF 16V X7R ±10% 0402 MLCC",
            "https://datasheet.lcsc.com/c100n.pdf", 1800000,
            "1-99:0.0030,100-999:0.0018",
            json.dumps({
                "Capacitance": "100nF",
                "Voltage Rated": "16V",
                "Temperature Coefficient": "X7R",
                "Tolerance": "±10%",
            }),
        ),
        # Low-profile connector
        (
            224194, 1700000000, 1, 1,
            "Connectors", "FFC, FPC Connectors", "FH34SRJ-6S-0.5SH(50)", "SMD,P=0.5mm", 6,
            "HRS", "expand", 0, 1700000000,
            "0.5mm 6P 1.0mm Height FPC Connector",
            "https://datasheet.lcsc.com/fh34.pdf", 64000,
            "1-9:0.32,10-29:0.27",
            json.dumps({
                "Pitch": "0.5mm",
                "Height": "1.0mm",
                "Number of Contacts": "6",
                "Contact Type": "Top and Bottom Contact",
            }),
        ),
        # >32-bit LCSC ID regression test
        (
            9900027061, 1700000000, 1, 1,
            "Interface ICs", "LIN Transceivers", "SIT1021TK", "TDFN-8-EP-3x3", 9,
            "SIT", "expand", 0, 1700000000,
            "-40℃~+150℃ 5.5V~27V LIN Transceiver",
            "https://datasheet.lcsc.com/sit1021.pdf", 330,
            "1-9:0.5541",
            json.dumps({"Supply Voltage": "5.5V~27V"}),
        ),
    ]

    conn.executemany(
        """
        INSERT INTO jlc_components (
            lcsc, fetched_at, present, sync_seen, category, subcategory, mfr, package,
            joints, manufacturer, library_type, preferred, last_on_stock, description,
            datasheet, stock, price, attributes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        rows,
    )
    conn.commit()
    conn.close()
    return path


def test_units_si_and_range_extraction():
    val, ut = parse_si_value("10kΩ")
    assert val == pytest.approx(10_000.0) and ut == "resistance"

    val, ut = parse_si_value("100nF")
    assert val == pytest.approx(1e-7) and ut == "capacitance"

    val, ut = parse_si_value("1.5mm")
    assert val == pytest.approx(1.5e-3) and ut == "length"

    val, ut = parse_si_value("1/16W")
    assert val == pytest.approx(0.0625) and ut == "power"

    rec = extract_attribute_record("Common Mode Voltage Range", "-4V~80V")
    assert rec is not None
    assert rec.unit_type == "voltage"
    assert rec.val_min == pytest.approx(-4.0)
    assert rec.val_max == pytest.approx(80.0)
    assert rec.val_num is None

    rec2 = extract_attribute_record("Operating Temperature", "-40℃~+125℃")
    assert rec2 is not None
    assert rec2.val_min == pytest.approx(-40.0)
    assert rec2.val_max == pytest.approx(125.0)

    rec3 = extract_attribute_record("Input Offset", "±50uV")
    assert rec3 is not None
    assert rec3.unit_type == "voltage"
    assert rec3.val_min == pytest.approx(-50e-6)
    assert rec3.val_max == pytest.approx(50e-6)


def test_ingest_search_sql_and_parquet(tmp_path: Path):
    src_sqlite = _make_sample_source_v2_sqlite(tmp_path / "src.sqlite3")
    db_path = tmp_path / "catalog.duckdb"

    summary = build_duckdb_from_sqlite(src_sqlite, db_path, source_label="test")
    assert summary["total_components"] == 7
    assert summary["total_attrs"] > 15

    db = CatalogDB(db_path)

    # Stats & attribute discovery
    st = db.stats()
    assert st["total_components"] == 7
    assert st["basic_in_stock"] == 2

    cats = db.list_categories("Amplifiers")
    assert len(cats) == 1 and cats[0]["subcategory"] == "Current Sense Amplifiers"

    attrs = db.describe_attributes(category="Amplifiers", subcategory="Current Sense Amplifiers")
    slugs = {a["attr_slug"]: a for a in attrs}
    assert "common_mode_voltage_range" in slugs
    assert slugs["common_mode_voltage_range"]["min_val"] == pytest.approx(-5.0)
    assert slugs["common_mode_voltage_range"]["max_val"] == pytest.approx(120.0)

    # Killer range-covering test: must cover -1V to +12V (excludes COSINA241 which starts at 0V!)
    res = db.search(
        category="Amplifiers",
        filters=[{"attr": "common_mode_voltage_range", "covers": ["-1V", "12V"]}],
        sort_by="price_asc",
    )
    lcscs = [p["lcsc"] for p in res["parts"]]
    assert lcscs == ["C2060769", "C6051860"]

    # Combine covers + bandwidth min + max_price
    res2 = db.search(
        category="Amplifiers",
        filters=[
            {"attr": "common_mode_voltage_range", "covers": ["-1V", "12V"]},
            {"attr": "bandwidth", "min": "500kHz"},
        ],
    )
    assert [p["lcsc"] for p in res2["parts"]] == ["C6051860"]

    # CLI filter expression parsing + basic filter + exact SI eq
    f_res = parse_cli_filter("resistance=10kΩ")
    r_basic = db.search(library_type="basic", filters=[f_res])
    assert [p["lcsc"] for p in r_basic["parts"]] == ["C25744"]

    # Enum 'in' filter
    c_x7r = db.search(filters=[parse_cli_filter("temperature_coefficient:in:X7R,C0G")])
    assert [p["lcsc"] for p in c_x7r["parts"]] == ["C1525"]

    # Connector height ceiling
    fpc = db.search(category="Connectors", filters=[parse_cli_filter("height<=1.2mm")])
    assert [p["lcsc"] for p in fpc["parts"]] == ["C224194"]

    # Single-part detail
    p_detail = db.get_part("C2060769")
    assert p_detail is not None
    assert p_detail["mfr_part"] == "INA240A1DR"
    assert len(p_detail["prices"]) == 3

    # Read-only SQL query
    sql_res = db.query_sql(
        """
        SELECT c.lcsc, c.mfr_part, c.price_1, a.val_min, a.val_max
        FROM components c
        JOIN component_attrs a ON a.lcsc = c.lcsc
        WHERE a.attr_slug = 'common_mode_voltage_range'
          AND a.val_min <= -1 AND a.val_max >= 12
        ORDER BY c.price_1 ASC
        """
    )
    assert [r["lcsc"] for r in sql_res["rows"]] == ["C2060769", "C6051860"]

    # SQL sandbox blocks writes, multi-statement, and external file reads
    for bad in [
        "DROP TABLE components",
        "DELETE FROM components",
        "SELECT 1; SELECT 2",
        "COPY components TO '/tmp/out.csv'",
        "PRAGMA database_list",
    ]:
        with pytest.raises(ValueError):
            validate_readonly_sql(bad)

    with pytest.raises(duckdb.Error):
        db.query_sql("SELECT * FROM read_csv('/etc/passwd')")

    # Parquet export
    pq = export_parquet(db_path, tmp_path / "parquet")
    assert Path(pq["components"]).exists()
    assert Path(pq["component_attrs"]).exists()


def test_cli_and_mcp_server(tmp_path: Path):
    src_sqlite = _make_sample_source_v2_sqlite(tmp_path / "src.sqlite3")
    db_path = tmp_path / "catalog.duckdb"

    runner = CliRunner()
    r = runner.invoke(cli, ["--db", str(db_path), "sync", "--sqlite", str(src_sqlite), "--json-out"])
    assert r.exit_code == 0, r.output
    assert json.loads(r.stdout)["total_components"] == 7

    r2 = runner.invoke(
        cli,
        [
            "--db", str(db_path),
            "search",
            "-c", "Amplifiers",
            "-f", "common_mode_voltage_range:covers:-1V..12V",
            "--sort", "price_asc",
            "--json",
        ],
    )
    assert r2.exit_code == 0, r2.output
    data = json.loads(r2.output)
    assert [p["lcsc"] for p in data["parts"]] == ["C2060769", "C6051860"]

    r3 = runner.invoke(cli, ["--db", str(db_path), "sql", "SELECT COUNT(*) AS n FROM components", "--json"])
    assert r3.exit_code == 0, r3.output
    assert json.loads(r3.output)["rows"][0]["n"] == 7

    # MCP server registers all expected tools cleanly
    server = create_server(db_path=db_path)
    tool_names = set(server._tool_manager._tools.keys())
    assert {
        "catalog_stats",
        "list_categories",
        "describe_attributes",
        "search_parts",
        "get_part",
        "query_sql",
        "sync_catalog",
    }.issubset(tool_names)
