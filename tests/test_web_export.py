"""Tests for partitioned Parquet + manifest.json export (`lcsc_duckdb.web_export`)."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import duckdb
import pytest

from lcsc_duckdb.ingest import build_duckdb_from_sqlite
from lcsc_duckdb.web_export import export_web_parquets, slugify_category


def _make_export_fixture_db(tmp_dir: Path) -> Path:
    sqlite_path = tmp_dir / "export_src.sqlite3"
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
        # Amplifiers: 2 in-stock + 1 out-of-stock
        (
            2060769, 1700000000, 1, 1,
            "Amplifiers & Comparators", "Current Sense Amplifiers",
            "INA240A1DR", "SOIC-8", 8,
            "Texas Instruments", "expand", 1, 1700000000,
            "-4V~80V 20V/V 400kHz Current Sense Amplifier",
            "https://datasheet.lcsc.com/ina240.pdf", 14442,
            "1-9:0.94,10-99:0.85,100-:0.72",
            json.dumps({
                "Common Mode Voltage Range": "-4V~80V",
                "Bandwidth": "400kHz",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        (
            6051860, 1700000000, 1, 1,
            "Amplifiers & Comparators", "Current Sense Amplifiers",
            "INA241A3IDDFR", "SOT-23-8", 8,
            "Texas Instruments", "expand", 0, 1700000000,
            "-5V~110V 50V/V 1.1MHz Current Sense Amplifier",
            "https://datasheet.lcsc.com/ina241.pdf", 5979,
            "1-9:3.47,10-99:3.10",
            json.dumps({
                "Common Mode Voltage Range": "-5V~110V",
                "Bandwidth": "1.1MHz",
                "Operating Temperature": "-40℃~+125℃",
            }),
        ),
        (
            2060770, 1700000000, 1, 1,
            "Amplifiers & Comparators", "Current Sense Amplifiers",
            "INA240A4-OOS", "SOIC-8", 8,
            "Texas Instruments", "expand", 0, 1680000000,
            "Out-of-stock CSA",
            "https://datasheet.lcsc.com/ina240oos.pdf", 0,
            "1-9:1.10",
            json.dumps({
                "Common Mode Voltage Range": "-4V~80V",
            }),
        ),
        # Basic resistor
        (
            25744, 1700000000, 1, 1,
            "Resistors", "Chip Resistor - Surface Mount",
            "0402WGF1002TCE", "0402", 2,
            "UNI-ROYAL", "base", 0, 1700000000,
            "10kΩ ±1% 1/16W 0402",
            "https://datasheet.lcsc.com/r10k.pdf", 950000,
            "1-99:0.0020,100-999:0.0012",
            json.dumps({
                "Resistance": "10kΩ",
                "Tolerance": "±1%",
                "Power(Watts)": "1/16W",
            }),
        ),
        # BIGINT lcsc_id > 2**31 - 1
        (
            9900027061, 1700000000, 1, 1,
            "Interface ICs", "LIN Transceivers",
            "SIT1021TK", "TDFN-8-EP-3x3", 9,
            "SIT", "expand", 0, 1700000000,
            "-40℃~+150℃ 5.5V~27V LIN Transceiver",
            "https://datasheet.lcsc.com/sit1021.pdf", 330,
            "1-9:0.5541",
            json.dumps({
                "Input Voltage Range": "5.5V~27V",
                "Operating Temperature": "-40℃~+150℃",
            }),
        ),
        # Category with only out-of-stock parts
        (
            7770001, 1700000000, 1, 1,
            "Sensors", "Magnetic Sensors",
            "HALL-OOS-1", "SOT-23-3", 3,
            "Allegro", "expand", 0, 1680000000,
            "Out-of-stock Hall sensor",
            "https://datasheet.lcsc.com/hall.pdf", 0,
            "1-9:0.75",
            json.dumps({"Input Voltage Range": "3.0V~24V"}),
        ),
        # Categories that stay distinct through taxonomy normalization but collide on slugify_category
        (
            5550001, 1700000000, 1, 1,
            "Custom Widgets", "LDOs",
            "LDO-A", "SOT-23-5", 5,
            "VendorA", "base", 0, 1700000000,
            "3.3V LDO A",
            "https://datasheet.lcsc.com/ldoa.pdf", 5000,
            "1-9:0.10",
            json.dumps({"Output Voltage": "3.3V"}),
        ),
        (
            5550002, 1700000000, 1, 1,
            "Custom-Widgets", "LDOs",
            "LDO-B", "SOT-23-5", 5,
            "VendorB", "expand", 0, 1700000000,
            "5.0V LDO B",
            "https://datasheet.lcsc.com/ldob.pdf", 1000,
            "1-9:0.12",
            json.dumps({"Output Voltage": "5.0V"}),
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

    db_path = tmp_dir / "export_fixture.duckdb"
    build_duckdb_from_sqlite(sqlite_path, db_path, source_label="export-test", workers=1)
    return db_path


@pytest.fixture(scope="module")
def export_db(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return _make_export_fixture_db(tmp_path_factory.mktemp("web_export_db"))


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Power Management", "power_management"),
        ("Amplifiers & Comparators", "amplifiers_comparators"),
        ("  Connectors / FFC, FPC  ", "connectors_ffc_fpc"),
        ("---", "uncategorized"),
        ("", "uncategorized"),
    ],
)
def test_slugify_category(raw: str, expected: str):
    assert slugify_category(raw) == expected


def test_export_web_parquets_in_stock_and_roundtrip(export_db: Path, tmp_path: Path):
    out_dir = tmp_path / "web_data"
    progress_msgs: list[str] = []
    summary = export_web_parquets(export_db, out_dir, progress=progress_msgs.append)

    assert len(progress_msgs) >= 3
    manifest_path = Path(summary["manifest"])
    assert manifest_path == out_dir / "manifest.json"
    assert manifest_path.exists()

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert manifest["version"] == 1
    assert manifest["source"] == "export-test"
    assert manifest["include_oos"] is False
    assert manifest["prefix"] == ""
    assert manifest["totals"]["components"] == 8
    assert manifest["totals"]["in_stock"] == 6
    assert manifest["totals"]["basic_in_stock"] == 2

    # Meta Parquets exist
    for key in ("meta", "category_stats", "category_attr_stats"):
        rel = manifest["meta"][key]
        assert (out_dir / rel).exists()

    # Global in-stock lookup index exists; OOS indexes do NOT
    lookup_path = out_dir / manifest["index"]["lookup_in_stock"]
    assert lookup_path.exists()
    assert "lcsc_router" not in manifest["index"]
    assert "lookup_all_by_mpn" not in manifest["index"]

    # Category slug collision handled cleanly
    cats_by_name = {c["category"]: c for c in manifest["categories"]}
    slugs = [c["slug"] for c in manifest["categories"]]
    assert len(slugs) == len(set(slugs)), "Category slugs must be unique"
    assert {"custom_widgets", "custom_widgets_2"} == {
        cats_by_name["Custom Widgets"]["slug"],
        cats_by_name["Custom-Widgets"]["slug"],
    }

    # OOS-only Sensors category has in_stock=None and out_of_stock=None
    assert cats_by_name["Sensors"]["in_stock"] is None
    assert cats_by_name["Sensors"]["out_of_stock"] is None

    # Total parquet bytes match actual disk size
    disk_bytes = sum(p.stat().st_size for p in out_dir.rglob("*.parquet"))
    assert manifest["totals"]["parquet_bytes"] == disk_bytes

    # DuckDB round-trip verification of Parquet files
    con = duckdb.connect(":memory:")
    try:
        # 1. lookup_in_stock.parquet: only 6 in-stock parts, includes BIGINT 9900027061
        lookup_rows = con.execute(
            f"SELECT lcsc, lcsc_id, stock FROM read_parquet('{lookup_path.as_posix()}')"
        ).fetchall()
        assert len(lookup_rows) == 6
        assert all(r[2] > 0 for r in lookup_rows)
        big_rows = [r for r in lookup_rows if r[0] == "C9900027061"]
        assert big_rows == [("C9900027061", 9900027061, 330)]

        # Verify lcsc_id column type is BIGINT (INT64)
        schema_info = dict(
            con.execute(
                f"SELECT column_name, column_type FROM (DESCRIBE SELECT * FROM read_parquet('{lookup_path.as_posix()}'))"
            ).fetchall()
        )
        assert schema_info["lcsc_id"] == "BIGINT"

        # 2. Interface ICs partition preserves BIGINT lcsc_id and range attrs
        iface_cat = cats_by_name["Interface ICs"]
        iface_comp = out_dir / iface_cat["in_stock"]["components"]
        iface_attr = out_dir / iface_cat["in_stock"]["attrs"]
        comp_row = con.execute(
            f"SELECT lcsc, lcsc_id, price_json, attrs_json FROM read_parquet('{iface_comp.as_posix()}')"
        ).fetchone()
        assert comp_row[0] == "C9900027061"
        assert comp_row[1] == 9900027061
        assert json.loads(comp_row[2])[0]["price"] == pytest.approx(0.5541)
        assert "Input Voltage Range" in json.loads(comp_row[3])

        sv_row = con.execute(
            f"""
            SELECT val_min, val_max, unit_type
            FROM read_parquet('{iface_attr.as_posix()}')
            WHERE attr_slug = 'input_voltage_range'
            """
        ).fetchone()
        assert sv_row == (pytest.approx(5.5), pytest.approx(27.0), "voltage")

        # 3. Amplifiers partition excludes OOS part C2060770 and preserves range attrs
        amp_cat = cats_by_name["Amplifiers and Comparators"]
        amp_comp = out_dir / amp_cat["in_stock"]["components"]
        amp_attr = out_dir / amp_cat["in_stock"]["attrs"]
        amp_lcscs = [
            r[0]
            for r in con.execute(
                f"SELECT lcsc FROM read_parquet('{amp_comp.as_posix()}')"
            ).fetchall()
        ]
        assert set(amp_lcscs) == {"C2060769", "C6051860"}
        assert "C2060770" not in amp_lcscs

        # Range-covering query directly on exported Parquet files
        covered = [
            r[0]
            for r in con.execute(
                f"""
                SELECT lcsc FROM read_parquet('{amp_attr.as_posix()}')
                WHERE attr_slug = 'common_mode_voltage_range'
                  AND val_min <= -4.5 AND val_max >= 100
                """
            ).fetchall()
        ]
        assert covered == ["C6051860"]

        # 4. Meta parquets round-trip
        cat_stats_cnt = con.execute(
            f"SELECT COUNT(*) FROM read_parquet('{(out_dir / manifest['meta']['category_stats']).as_posix()}')"
        ).fetchone()[0]
        assert cat_stats_cnt == 6
    finally:
        con.close()


def test_export_web_parquets_with_oos_and_version_prefix(export_db: Path, tmp_path: Path):
    out_dir = tmp_path / "web_data_oos"
    export_web_parquets(
        export_db,
        out_dir,
        include_oos=True,
        version_prefix="v/2026-12-12",
    )

    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["include_oos"] is True
    assert manifest["prefix"] == "v/2026-12-12"
    assert manifest["meta"]["meta"].startswith("v/2026-12-12/meta/")
    assert manifest["index"]["lcsc_router"].startswith("v/2026-12-12/index/")
    assert manifest["index"]["lookup_all_by_mpn"].startswith("v/2026-12-12/index/")

    router_path = out_dir / manifest["index"]["lcsc_router"]
    mpn_path = out_dir / manifest["index"]["lookup_all_by_mpn"]
    assert router_path.exists()
    assert mpn_path.exists()

    cats_by_name = {c["category"]: c for c in manifest["categories"]}
    # Both Sensors (OOS-only) and Amplifiers (mixed) have out_of_stock partitions
    assert cats_by_name["Sensors"]["out_of_stock"] is not None
    assert cats_by_name["Amplifiers and Comparators"]["out_of_stock"] is not None
    # Resistors has no OOS parts
    assert cats_by_name["Resistors"]["out_of_stock"] is None

    con = duckdb.connect(":memory:")
    try:
        # Router has all 8 components including BIGINT 9900027061 and OOS rows
        router_rows = con.execute(
            f"SELECT lcsc_id, in_stock FROM read_parquet('{router_path.as_posix()}')"
        ).fetchall()
        assert len(router_rows) == 8
        assert (9900027061, True) in router_rows
        assert (2060770, False) in router_rows
        assert (7770001, False) in router_rows

        # OOS Amplifiers partition contains ONLY C2060770 with stock = 0
        amp_oos_comp = out_dir / cats_by_name["Amplifiers and Comparators"]["out_of_stock"]["components"]
        oos_rows = con.execute(
            f"SELECT lcsc, stock FROM read_parquet('{amp_oos_comp.as_posix()}')"
        ).fetchall()
        assert oos_rows == [("C2060770", 0)]
    finally:
        con.close()
