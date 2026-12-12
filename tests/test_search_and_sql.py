"""Integration and sandbox tests for CatalogDB parametric search and read-only SQL."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import duckdb
import pytest

from lcsc_duckdb.ingest import build_duckdb_from_sqlite
from lcsc_duckdb.search import AttrFilter, CatalogDB, validate_readonly_sql


def _build_rich_fixture_db(tmp_dir: Path) -> Path:
    """Create a rich, self-contained synthetic DuckDB catalog fixture."""
    sqlite_path = tmp_dir / "rich_catalog.sqlite3"
    conn = sqlite3.connect(sqlite_path)
    conn.executescript(
        """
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
        """
    )

    rows = [
        # --- Power Management / LDOs ---
        (
            6186, 1700000000, 1, 1,
            "Power Management", "Voltage Regulators - Linear, Low Drop Out (LDO) Regulators",
            "AMS1117-3.3", "SOT-223", 4,
            "Advanced Monolithic Systems", "base", 0, 1700000000,
            "3.3V 800mA 15V LDO Voltage Regulator SOT-223",
            "https://datasheet.lcsc.com/ams1117.pdf", 420000,
            "1-9:0.15,10-99:0.10,100-999:0.06,1000-:0.04",
            json.dumps({
                "Output Voltage": "3.3V",
                "Output Current": "800mA",
                "Input Voltage Range": "2.5V~15V",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        (
            181131, 1700000000, 1, 1,
            "Power Management", "Voltage Regulators - Linear, Low Drop Out (LDO) Regulators",
            "ME6211C33M5G-N", "SOT-23-5", 5,
            "Microne", "expand", 1, 1700000000,
            "3.3V 500mA Low Noise LDO SOT-23-5",
            "https://datasheet.lcsc.com/me6211.pdf", 180000,
            "1-9:0.12,10-99:0.09,100-999:0.05,1000-:0.03",
            json.dumps({
                "Output Voltage": "3.3V",
                "Output Current": "500mA",
                "Input Voltage Range": "2.5V~9.5V",
                "Operating Temperature": "-40℃~+85℃",
            }),
        ),
        (
            901001, 1700000000, 1, 1,
            "Power Management", "Voltage Regulators - Linear, Low Drop Out (LDO) Regulators",
            "TPS7A2050PDBVR", "SOT-23-5", 5,
            "Texas Instruments", "expand", 0, 1700000000,
            "5.0V 300mA High PSRR LDO SOT-23-5",
            "https://datasheet.lcsc.com/tps7a20.pdf", 12000,
            "1-9:0.48,10-99:0.39,100-999:0.28,1000-:0.21",
            json.dumps({
                "Output Voltage": "5.0V",
                "Output Current": "300mA",
                "Input Voltage Range": "5.5V~24V",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        (
            901002, 1700000000, 1, 1,
            "Power Management", "Voltage Regulators - Linear, Low Drop Out (LDO) Regulators",
            "OOS-LDO-33", "SOT-23-5", 5,
            "Microne", "expand", 0, 1690000000,
            "3.3V 1A Out-Of-Stock LDO SOT-23-5",
            "https://datasheet.lcsc.com/oosldo.pdf", 0,
            "1-9:0.08",
            json.dumps({
                "Output Voltage": "3.3V",
                "Output Current": "1A",
                "Input Voltage Range": "2.5V~12V",
            }),
        ),
        # --- Amplifiers / Current Sense Amplifiers ---
        (
            6051860, 1700000000, 1, 1,
            "Amplifiers", "Current Sense Amplifiers",
            "INA241A3IDDFR", "SOT-23-8", 8,
            "Texas Instruments", "expand", 0, 1700000000,
            "-5V~110V 50V/V 1.1MHz Current Sense Amplifier SOT-23-8",
            "https://datasheet.lcsc.com/ina241.pdf", 5979,
            "1-9:3.47,10-99:3.10,100-999:2.60,1000-:2.10",
            json.dumps({
                "Common Mode Voltage Range": "-5V~110V",
                "Input Voltage Range": "2.7V~20V",
                "Bandwidth": "1.1MHz",
                "Gain": "50V/V",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        (
            2060769, 1700000000, 1, 1,
            "Amplifiers", "Current Sense Amplifiers",
            "INA240A1DR", "SOIC-8", 8,
            "Texas Instruments", "expand", 1, 1700000000,
            "-4V~80V 20V/V 400kHz Current Sense Amplifier SOIC-8",
            "https://datasheet.lcsc.com/ina240.pdf", 14442,
            "1-9:0.94,10-99:0.85,100-999:0.72,1000-:0.60",
            json.dumps({
                "Common Mode Voltage Range": "-4V~80V",
                "Input Voltage Range": "2.7V~5.5V",
                "Bandwidth": "400kHz",
                "Gain": "20V/V",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        (
            54934062, 1700000000, 1, 1,
            "Amplifiers", "Current Sense Amplifiers",
            "COSINA241A2", "SOT-23-8", 8,
            "COSINE", "expand", 0, 1700000000,
            "0V~120V 50V/V 800kHz Current Sense Amplifier SOT-23-8",
            "https://datasheet.lcsc.com/cosina241.pdf", 2500,
            "1-9:0.45,10-99:0.40,100-999:0.32,1000-:0.25",
            json.dumps({
                "Common Mode Voltage Range": "0V~120V",
                "Input Voltage Range": "3.0V~20V",
                "Bandwidth": "800kHz",
                "Gain": "50V/V",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        # --- Capacitors / MLCCs ---
        (
            1525, 1700000000, 1, 1,
            "Capacitors", "Multilayer Ceramic Capacitors MLCC - SMD/SMT",
            "CL05B104KO5NNNC", "0402", 2,
            "Samsung", "base", 0, 1700000000,
            "100nF 16V X7R ±10% 0402 MLCC",
            "https://datasheet.lcsc.com/c100n.pdf", 1800000,
            "1-99:0.0030,100-999:0.0018,1000-:0.0010",
            json.dumps({
                "Capacitance": "100nF",
                "Voltage Rated": "16V",
                "Temperature Coefficient": "X7R",
                "Tolerance": "±10%",
            }),
        ),
        (
            19702, 1700000000, 1, 1,
            "Capacitors", "Multilayer Ceramic Capacitors MLCC - SMD/SMT",
            "CL10A106KP8NNNC", "0603", 2,
            "Samsung", "base", 0, 1700000000,
            "10uF 25V X5R ±10% 0603 MLCC",
            "https://datasheet.lcsc.com/c10u.pdf", 650000,
            "1-99:0.0150,100-999:0.0095,1000-:0.0065",
            json.dumps({
                "Capacitance": "10uF",
                "Voltage Rated": "25V",
                "Temperature Coefficient": "X5R",
                "Tolerance": "±10%",
            }),
        ),
        (
            1546, 1700000000, 1, 1,
            "Capacitors", "Multilayer Ceramic Capacitors MLCC - SMD/SMT",
            "CL05C100CB5NNNC", "0402", 2,
            "Samsung", "expand", 0, 1700000000,
            "10pF 50V C0G ±5% 0402 MLCC",
            "https://datasheet.lcsc.com/c10p.pdf", 95000,
            "1-99:0.0050,100-999:0.0030,1000-:0.0020",
            json.dumps({
                "Capacitance": "10pF",
                "Voltage Rated": "50V",
                "Temperature Coefficient": "C0G",
                "Tolerance": "±5%",
            }),
        ),
        # --- Resistors / Chip Resistors ---
        (
            25744, 1700000000, 1, 1,
            "Resistors", "Chip Resistor - Surface Mount",
            "0402WGF1002TCE", "0402", 2,
            "UNI-ROYAL", "base", 0, 1700000000,
            "10kΩ ±1% 62.5mW 0402 Chip Resistor",
            "https://datasheet.lcsc.com/r10k.pdf", 950000,
            "1-99:0.0020,100-999:0.0012,1000-:0.0007",
            json.dumps({
                "Resistance": "10kΩ",
                "Tolerance": "±1%",
                "Power(Watts)": "1/16W",
                "Operating Temperature": "-55℃~+155℃",
            }),
        ),
        (
            23162, 1700000000, 1, 1,
            "Resistors", "Chip Resistor - Surface Mount",
            "0603WAF4701T5E", "0603", 2,
            "UNI-ROYAL", "base", 0, 1700000000,
            "4.7kΩ ±1% 100mW 0603 Chip Resistor",
            "https://datasheet.lcsc.com/r4k7.pdf", 820000,
            "1-99:0.0025,100-999:0.0015,1000-:0.0009",
            json.dumps({
                "Resistance": "4.7kΩ",
                "Tolerance": "±1%",
                "Power(Watts)": "1/10W",
                "Operating Temperature": "-55℃~+155℃",
            }),
        ),
        (
            902001, 1700000000, 1, 1,
            "Resistors", "Chip Resistor - Surface Mount",
            "ERA-2AEB104X", "0402", 2,
            "Panasonic", "expand", 0, 1700000000,
            "100kΩ ±0.1% 62.5mW 0402 Precision Resistor",
            "https://datasheet.lcsc.com/r100k.pdf", 40000,
            "1-9:0.0500,10-99:0.0350,100-999:0.0220,1000-:0.0150",
            json.dumps({
                "Resistance": "100kΩ",
                "Tolerance": "±0.1%",
                "Power(Watts)": "1/16W",
                "Operating Temperature": "-55℃~+155℃",
            }),
        ),
        # --- BIGINT (> 2**31 - 1) LCSC ID ---
        (
            9900027061, 1700000000, 1, 1,
            "Interface ICs", "LIN Transceivers",
            "SIT1021TK", "TDFN-8-EP-3x3", 9,
            "SIT", "expand", 0, 1700000000,
            "-40℃~+150℃ 5.5V~27V LIN Transceiver",
            "https://datasheet.lcsc.com/sit1021.pdf", 330,
            "1-9:0.5541,10-99:0.4900,100-999:0.4100",
            json.dumps({
                "Input Voltage Range": "5.5V~27V",
                "Operating Temperature": "-40℃~+150℃",
            }),
        ),
        # --- Out-of-stock-only category ---
        (
            7770001, 1700000000, 1, 1,
            "Sensors", "Magnetic Sensors",
            "HALL-OOS-1", "SOT-23-3", 3,
            "Allegro", "expand", 0, 1680000000,
            "Out-of-stock Hall sensor",
            "https://datasheet.lcsc.com/hall.pdf", 0,
            "1-9:0.75",
            json.dumps({
                "Input Voltage Range": "3.0V~24V",
            }),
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

    db_path = tmp_dir / "rich_catalog.duckdb"
    build_duckdb_from_sqlite(sqlite_path, db_path, source_label="synthetic-test", workers=1)
    return db_path


@pytest.fixture(scope="module")
def catalog_db(tmp_path_factory: pytest.TempPathFactory) -> CatalogDB:
    tmp_dir = tmp_path_factory.mktemp("rich_search_db")
    db_path = _build_rich_fixture_db(tmp_dir)
    return CatalogDB(db_path)


# ---------------------------------------------------------------------------
# AttrFilter operators
# ---------------------------------------------------------------------------


def test_attr_filter_covers_and_reversed_bounds(catalog_db: CatalogDB):
    res = catalog_db.search(
        category="Amplifiers",
        filters=[AttrFilter(attr="common_mode_voltage_range", covers=["-1V", "12V"])],
        sort_by="price_asc",
    )
    assert [p["lcsc"] for p in res["parts"]] == ["C2060769", "C6051860"]

    # Reversed bounds [12V, -1V] should normalize identically
    res_rev = catalog_db.search(
        category="Amplifiers",
        filters=[AttrFilter(attr="common_mode_voltage_range", covers=["12V", "-1V"])],
        sort_by="price_asc",
    )
    assert [p["lcsc"] for p in res_rev["parts"]] == ["C2060769", "C6051860"]


def test_attr_filter_within(catalog_db: CatalogDB):
    # Input voltage range completely inside [2V, 10V]:
    #   ME6211 (2.5V~9.5V) -> YES
    #   INA240 (2.7V~5.5V) -> YES
    #   AMS1117 (2.5V~15V) -> NO
    #   TPS7A20 (5.5V~24V) -> NO
    res = catalog_db.search(
        filters=[AttrFilter(attr="input_voltage_range", within=["2V", "10V"])],
        sort_by="stock_desc",
    )
    assert {p["lcsc"] for p in res["parts"]} == {"C181131", "C2060769"}


def test_attr_filter_overlaps(catalog_db: CatalogDB):
    # Input voltage range overlapping [21V, 30V]:
    #   TPS7A20 (5.5V~24V) -> YES
    #   SIT1021TK (5.5V~27V) -> YES
    #   INA241 (2.7V~20V) -> NO
    #   AMS1117 (2.5V~15V) -> NO
    res = catalog_db.search(
        filters=[AttrFilter(attr="input_voltage_range", overlaps=["21V", "30V"])],
    )
    assert {p["lcsc"] for p in res["parts"]} == {"C901001", "C9900027061"}


def test_attr_filter_min_max_and_explicit_bounds(catalog_db: CatalogDB):
    # min: bandwidth >= 500kHz -> INA241 (1.1MHz), COSINA241 (800kHz)
    res_min = catalog_db.search(
        category="Amplifiers",
        filters=[AttrFilter(attr="bandwidth", min="500kHz")],
    )
    assert {p["lcsc"] for p in res_min["parts"]} == {"C6051860", "C54934062"}

    # max: output_current <= 500mA -> ME6211 (500mA), TPS7A20 (300mA)
    res_max = catalog_db.search(
        category="Power Management",
        filters=[AttrFilter(attr="output_current", max="500mA")],
    )
    assert {p["lcsc"] for p in res_max["parts"]} == {"C181131", "C901001"}

    # Explicit val_min_le / val_max_ge on Input Voltage Range
    res_bounds = catalog_db.search(
        category="Power Management",
        filters=[AttrFilter(attr="input_voltage_range", val_min_le="3V", val_max_ge="12V")],
    )
    assert [p["lcsc"] for p in res_bounds["parts"]] == ["C6186"]

    # Explicit val_min_ge / val_max_le
    res_bounds2 = catalog_db.search(
        category="Amplifiers",
        filters=[AttrFilter(attr="input_voltage_range", val_min_ge="2.5V", val_max_le="6V")],
    )
    assert [p["lcsc"] for p in res_bounds2["parts"]] == ["C2060769"]


def test_attr_filter_eq_numeric_tolerance_and_string(catalog_db: CatalogDB):
    # Exact SI match
    res = catalog_db.search(
        category="Resistors",
        filters=[AttrFilter(attr="resistance", eq="10kΩ")],
    )
    assert [p["lcsc"] for p in res["parts"]] == ["C25744"]

    # Loose tol_pct match: 4.7kΩ is within 5% of 4.8kΩ
    res_tol = catalog_db.search(
        category="Resistors",
        filters=[AttrFilter(attr="resistance", eq="4.8kΩ", tol_pct=5.0)],
    )
    assert [p["lcsc"] for p in res_tol["parts"]] == ["C23162"]

    # Non-numeric string fallback for eq
    res_str = catalog_db.search(
        category="Capacitors",
        filters=[AttrFilter(attr="temperature_coefficient", eq="x7r")],
    )
    assert [p["lcsc"] for p in res_str["parts"]] == ["C1525"]


def test_attr_filter_in_and_contains(catalog_db: CatalogDB):
    res_in = catalog_db.search(
        category="Capacitors",
        filters=[{"attr": "temperature_coefficient", "in": ["X7R", "c0g"]}],
    )
    assert {p["lcsc"] for p in res_in["parts"]} == {"C1525", "C1546"}

    res_contains = catalog_db.search(
        category="Amplifiers",
        filters=[AttrFilter(attr="common_mode_voltage_range", contains="110V")],
    )
    assert [p["lcsc"] for p in res_contains["parts"]] == ["C6051860"]


def test_combined_multiple_attr_filters(catalog_db: CatalogDB):
    # 3.3V LDO, >= 500mA output, input voltage range >= 12V
    res = catalog_db.search(
        category="Power Management",
        filters=[
            {"attr": "output_voltage", "eq": "3.3V"},
            {"attr": "output_current", "min": "500mA"},
            {"attr": "input_voltage_range", "min": "12V"},
        ],
    )
    assert [p["lcsc"] for p in res["parts"]] == ["C6186"]


def test_invalid_numeric_filter_value_raises(catalog_db: CatalogDB):
    with pytest.raises(ValueError, match="Could not parse numeric/SI value"):
        catalog_db.search(
            category="Resistors",
            filters=[AttrFilter(attr="resistance", min="not_a_number")],
        )


# ---------------------------------------------------------------------------
# Search filtering, tier pricing, sorting, pagination
# ---------------------------------------------------------------------------


def test_search_category_subcategory_library_stock_package_mfr(catalog_db: CatalogDB):
    # Basic only
    r_basic = catalog_db.search(library_type="basic", limit=50)
    assert all(p["library_type"] == "Basic" for p in r_basic["parts"])
    assert {p["lcsc"] for p in r_basic["parts"]} == {"C6186", "C1525", "C19702", "C25744", "C23162"}

    # Preferred only
    r_pref = catalog_db.search(library_type="preferred", limit=50)
    assert {p["lcsc"] for p in r_pref["parts"]} == {"C181131", "C2060769"}

    # Basic or preferred
    r_bp = catalog_db.search(library_type="basic_or_preferred", limit=50)
    assert r_bp["total_matches"] == 7

    # Extended only (excludes Basic and Preferred)
    r_ext = catalog_db.search(library_type="extended", limit=50)
    assert all(p["library_type"] == "Extended" for p in r_ext["parts"])
    assert "C9900027061" in {p["lcsc"] for p in r_ext["parts"]}

    # min_stock=0 includes out-of-stock parts (C901002 and C7770001)
    r_all_stock = catalog_db.search(min_stock=0, limit=50)
    assert r_all_stock["total_matches"] == 15
    r_in_stock = catalog_db.search(min_stock=1, limit=50)
    assert r_in_stock["total_matches"] == 13
    r_high_stock = catalog_db.search(min_stock=500_000, limit=50)
    assert {p["lcsc"] for p in r_high_stock["parts"]} == {"C1525", "C25744", "C23162", "C19702"}

    # Package & manufacturer
    r_pkg = catalog_db.search(package="SOT-23-5", manufacturer="Texas")
    assert [p["lcsc"] for p in r_pkg["parts"]] == ["C901001"]

    # Category + subcategory
    r_sub = catalog_db.search(category="Power", subcategory="LDO")
    assert r_sub["total_matches"] == 3


def test_search_max_price_with_quantity_tiers(catalog_db: CatalogDB):
    # AMS1117: @1=$0.15, @10=$0.10, @100=$0.06, @1000=$0.04
    # ME6211:  @1=$0.12, @10=$0.09, @100=$0.05, @1000=$0.03
    # TPS7A20: @1=$0.48, @10=$0.39, @100=$0.28, @1000=$0.21
    r_qty1 = catalog_db.search(category="Power Management", max_price=0.13, price_qty=1)
    assert [p["lcsc"] for p in r_qty1["parts"]] == ["C181131"]

    r_qty10 = catalog_db.search(category="Power Management", max_price=0.10, price_qty=10, sort_by="price_asc")
    assert [p["lcsc"] for p in r_qty10["parts"]] == ["C181131", "C6186"]

    r_qty100 = catalog_db.search(category="Power Management", max_price=0.06, price_qty=100, sort_by="price_asc")
    assert [p["lcsc"] for p in r_qty100["parts"]] == ["C181131", "C6186"]

    r_qty1000 = catalog_db.search(category="Power Management", max_price=0.035, price_qty=1000)
    assert [p["lcsc"] for p in r_qty1000["parts"]] == ["C181131"]


def test_search_text_mpn_ccode_and_bigint(catalog_db: CatalogDB):
    # Exact C-code including BIGINT > 2**31 - 1
    r_big = catalog_db.search(query="C9900027061")
    assert [p["lcsc"] for p in r_big["parts"]] == ["C9900027061"]

    # MPN substring
    r_mpn = catalog_db.search(query="INA240")
    assert [p["lcsc"] for p in r_mpn["parts"]] == ["C2060769"]

    # Multi-token text across description + package
    r_multi = catalog_db.search(query="Precision 0402 Panasonic")
    assert [p["lcsc"] for p in r_multi["parts"]] == ["C902001"]


def test_search_sorting_and_pagination(catalog_db: CatalogDB):
    r_stock = catalog_db.search(category="Amplifiers", sort_by="stock_desc")
    assert [p["lcsc"] for p in r_stock["parts"]] == ["C2060769", "C6051860", "C54934062"]

    r_p_asc = catalog_db.search(category="Amplifiers", sort_by="price_asc")
    assert [p["lcsc"] for p in r_p_asc["parts"]] == ["C54934062", "C2060769", "C6051860"]

    r_p_desc = catalog_db.search(category="Amplifiers", sort_by="price_desc")
    assert [p["lcsc"] for p in r_p_desc["parts"]] == ["C6051860", "C2060769", "C54934062"]

    # basic_first puts Basic, then Preferred, then Extended
    r_bf = catalog_db.search(category="Power Management", sort_by="basic_first")
    assert [p["lcsc"] for p in r_bf["parts"]] == ["C6186", "C181131", "C901001"]

    # Pagination with limit & offset
    page1 = catalog_db.search(sort_by="stock_desc", limit=4, offset=0)
    page2 = catalog_db.search(sort_by="stock_desc", limit=4, offset=4)
    assert page1["total_matches"] == 13
    assert page2["total_matches"] == 13
    assert page1["returned"] == 4 and page1["offset"] == 0
    assert page2["returned"] == 4 and page2["offset"] == 4
    ids1 = [p["lcsc"] for p in page1["parts"]]
    ids2 = [p["lcsc"] for p in page2["parts"]]
    assert set(ids1).isdisjoint(set(ids2))


# ---------------------------------------------------------------------------
# Metadata, attribute discovery, single-part lookup, stats
# ---------------------------------------------------------------------------


def test_list_categories_and_describe_attributes(catalog_db: CatalogDB):
    in_stock_cats = catalog_db.list_categories(in_stock_only=True)
    cat_names = {c["category"] for c in in_stock_cats}
    assert "Sensors" not in cat_names
    assert {
        "Power Management",
        "Amplifiers and Comparators",
        "Capacitors",
        "Resistors",
        "Interface ICs",
    } <= cat_names

    all_cats = catalog_db.list_categories(in_stock_only=False)
    assert "Sensors" in {c["category"] for c in all_cats}

    filtered = catalog_db.list_categories(query="Current Sense")
    assert len(filtered) == 1
    assert filtered[0]["in_stock_parts"] == 3

    # Category-scoped describe_attributes returns quantiles & sample_values
    attrs = catalog_db.describe_attributes(category="Amplifiers", subcategory="Current Sense")
    by_slug = {a["attr_slug"]: a for a in attrs}
    assert "common_mode_voltage_range" in by_slug
    assert by_slug["common_mode_voltage_range"]["min_val"] == pytest.approx(-5.0)
    assert by_slug["common_mode_voltage_range"]["max_val"] == pytest.approx(120.0)
    assert len(by_slug["common_mode_voltage_range"]["sample_values"]) == 3

    # Global describe_attributes (no category) aggregates across categories
    global_attrs = catalog_db.describe_attributes(attr_query="input_voltage_range")
    assert len(global_attrs) >= 1
    assert global_attrs[0]["attr_slug"] == "input_voltage_range"
    assert global_attrs[0]["part_count"] >= 7


def test_get_part_variants_and_stats(catalog_db: CatalogDB):
    # Accepts 'C2060769', '2060769', and lowercase 'c2060769'
    p1 = catalog_db.get_part("C2060769")
    p2 = catalog_db.get_part("2060769")
    p3 = catalog_db.get_part("c2060769")
    assert p1 is not None and p1 == p2 == p3
    assert p1["mfr_part"] == "INA240A1DR"
    assert p1["lcsc_id"] == 2060769
    assert len(p1["prices"]) == 4
    assert p1["price_1"] == pytest.approx(0.94)
    assert p1["price_1000"] == pytest.approx(0.60)
    assert any(a["attr_slug"] == "common_mode_voltage_range" for a in p1["attributes"])

    # BIGINT lcsc_id > 2**31 - 1
    p_big = catalog_db.get_part("9900027061")
    assert p_big is not None
    assert p_big["lcsc"] == "C9900027061"
    assert p_big["lcsc_id"] == 9900027061

    # Missing part returns None
    assert catalog_db.get_part("C999999999") is None
    assert catalog_db.get_part("999999999") is None

    # Stats
    st = catalog_db.stats()
    assert st["total_components"] == 15
    assert st["in_stock_components"] == 13
    assert st["basic_in_stock"] == 5
    assert st["preferred_in_stock"] == 2
    assert st["category_count"] == 6
    assert st["total_attributes"] > 30
    assert st["meta"]["source"] == "synthetic-test"


def test_missing_db_raises_file_not_found(tmp_path: Path):
    with pytest.raises(FileNotFoundError):
        CatalogDB(tmp_path / "does_not_exist.duckdb")


# ---------------------------------------------------------------------------
# query_sql & validate_readonly_sql sandbox tests
# ---------------------------------------------------------------------------


def test_query_sql_valid_queries_and_truncation(catalog_db: CatalogDB):
    # Basic SELECT + comments + trailing semicolon
    res = catalog_db.query_sql(
        """
        -- Count in-stock parts
        /* multi-line comment */
        SELECT COUNT(*) AS cnt, MAX(lcsc_id) AS max_id
        FROM v_in_stock;
        """
    )
    assert res["row_count"] == 1
    assert res["truncated"] is False
    assert res["rows"][0]["cnt"] == 13
    assert res["rows"][0]["max_id"] == 9900027061

    # WITH CTE
    cte = catalog_db.query_sql(
        """
        WITH ldos AS (
            SELECT lcsc, price_100 FROM components WHERE category = 'Power Management' AND stock > 0
        )
        SELECT lcsc, price_100 FROM ldos ORDER BY price_100 ASC
        """
    )
    assert [r["lcsc"] for r in cte["rows"]] == ["C181131", "C6186", "C901001"]

    # DESCRIBE, EXPLAIN, SHOW, FROM, VALUES
    desc = catalog_db.query_sql("DESCRIBE components")
    assert any(r["column_name"] == "lcsc_id" for r in desc["rows"])

    expl = catalog_db.query_sql("EXPLAIN SELECT lcsc FROM components LIMIT 1")
    assert expl["row_count"] >= 1

    shown = catalog_db.query_sql("SHOW TABLES")
    assert shown["row_count"] >= 4

    from_q = catalog_db.query_sql("FROM v_basic SELECT lcsc ORDER BY lcsc LIMIT 2")
    assert from_q["row_count"] == 2

    # String literal containing forbidden SQL keyword must be allowed
    lit = catalog_db.query_sql("SELECT 'DROP TABLE components DELETE FROM x' AS note")
    assert lit["rows"][0]["note"].startswith("DROP TABLE")

    # Automatic max_rows clamping
    clamped = catalog_db.query_sql("SELECT lcsc FROM components ORDER BY lcsc", max_rows=5)
    assert clamped["row_count"] == 5
    assert clamped["truncated"] is True

    unclamped = catalog_db.query_sql("SELECT lcsc FROM components ORDER BY lcsc", max_rows=50)
    assert unclamped["row_count"] == 15
    assert unclamped["truncated"] is False

    # Parameterized SQL
    param_res = catalog_db.query_sql(
        "SELECT lcsc, mfr_part FROM components WHERE lcsc_id = ?",
        params=[9900027061],
    )
    assert param_res["rows"] == [{"lcsc": "C9900027061", "mfr_part": "SIT1021TK"}]


@pytest.mark.parametrize(
    "bad_sql",
    [
        "",
        "   -- just a comment",
        "/* only comment */",
        "INSERT INTO meta VALUES ('k', 'v')",
        "UPDATE components SET stock = 0",
        "DELETE FROM components",
        "DROP TABLE components",
        "CREATE TABLE evil (x INT)",
        "ALTER TABLE components ADD COLUMN x INT",
        "REPLACE INTO meta VALUES ('k', 'v')",
        "TRUNCATE TABLE components",
        "ATTACH '/tmp/x.db' AS x",
        "DETACH x",
        "COPY components TO '/tmp/leak.csv'",
        "PRAGMA database_list",
        "INSTALL httpfs",
        "LOAD httpfs",
        "EXPORT DATABASE '/tmp/dump'",
        "IMPORT DATABASE '/tmp/dump'",
        "CHECKPOINT",
        "VACUUM",
        "CALL pragma_version()",
        "SET threads = 1",
        "RESET threads",
        # Embedded forbidden keyword inside WITH/SELECT
        "WITH x AS (SELECT 1) DELETE FROM components",
        "SELECT * FROM (SELECT 1); DROP TABLE components",
        "SELECT 1; SELECT 2",
        "SELECT 1;\nSELECT 2",
    ],
)
def test_validate_readonly_sql_blocks_mutations_and_injection(catalog_db: CatalogDB, bad_sql: str):
    with pytest.raises(ValueError):
        validate_readonly_sql(bad_sql)
    with pytest.raises(ValueError):
        catalog_db.query_sql(bad_sql)


@pytest.mark.parametrize(
    "file_sql",
    [
        "SELECT * FROM read_csv('/etc/passwd')",
        "SELECT * FROM read_parquet('/tmp/nonexistent.parquet')",
        "SELECT * FROM read_json('/etc/hostname')",
        "SELECT * FROM read_text('/etc/passwd')",
    ],
)
def test_query_sql_blocks_external_file_readers(catalog_db: CatalogDB, file_sql: str):
    with pytest.raises(duckdb.Error):
        catalog_db.query_sql(file_sql)


def test_validate_readonly_sql_allows_semicolon_inside_string_literal(catalog_db: CatalogDB):
    res = catalog_db.query_sql("SELECT 'a;b' AS s")
    assert res["rows"] == [{"s": "a;b"}]
