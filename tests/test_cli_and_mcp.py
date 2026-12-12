"""Tests for the `lcsc-db` Click CLI and the `lcsc-db-mcp` MCP server tools."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path

import duckdb
import pytest
from click.testing import CliRunner

from lcsc_duckdb.cli import cli
from lcsc_duckdb.ingest import build_duckdb_from_sqlite
from lcsc_duckdb.mcp_server import create_server


def _build_fixture_db(tmp_dir: Path) -> Path:
    sqlite_path = tmp_dir / "cli_mcp_src.sqlite3"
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
        (
            6186, 1700000000, 1, 1,
            "Power Management", "Voltage Regulators - Linear, Low Drop Out (LDO) Regulators",
            "AMS1117-3.3", "SOT-223", 4,
            "AMS", "base", 0, 1700000000,
            "3.3V 800mA LDO SOT-223",
            "https://datasheet.lcsc.com/ams1117.pdf", 420000,
            "1-9:0.15,10-99:0.10,100-999:0.06",
            json.dumps({
                "Output Voltage": "3.3V",
                "Output Current": "800mA",
                "Supply Voltage": "2.5V~15V",
            }),
        ),
        (
            2060769, 1700000000, 1, 1,
            "Amplifiers", "Current Sense Amplifiers",
            "INA240A1DR", "SOIC-8", 8,
            "Texas Instruments", "expand", 1, 1700000000,
            "-4V~80V 20V/V 400kHz Current Sense Amplifier SOIC-8",
            "https://datasheet.lcsc.com/ina240.pdf", 14442,
            "1-9:0.94,10-99:0.85,100-999:0.72",
            json.dumps({
                "Common Mode Voltage Range": "-4V~80V",
                "Bandwidth": "400kHz",
                "Gain": "20V/V",
            }),
        ),
        (
            6051860, 1700000000, 1, 1,
            "Amplifiers", "Current Sense Amplifiers",
            "INA241A3IDDFR", "SOT-23-8", 8,
            "Texas Instruments", "expand", 0, 1700000000,
            "-5V~110V 50V/V 1.1MHz Current Sense Amplifier SOT-23-8",
            "https://datasheet.lcsc.com/ina241.pdf", 5979,
            "1-9:3.47,10-99:3.10,100-999:2.60",
            json.dumps({
                "Common Mode Voltage Range": "-5V~110V",
                "Bandwidth": "1.1MHz",
                "Gain": "50V/V",
            }),
        ),
        (
            25744, 1700000000, 1, 1,
            "Resistors", "Chip Resistor - Surface Mount",
            "0402WGF1002TCE", "0402", 2,
            "UNI-ROYAL", "base", 0, 1700000000,
            "10kΩ ±1% 62.5mW 0402 Chip Resistor",
            "https://datasheet.lcsc.com/r10k.pdf", 950000,
            "1-99:0.0020,100-999:0.0012",
            json.dumps({
                "Resistance": "10kΩ",
                "Tolerance": "±1%",
                "Power(Watts)": "1/16W",
            }),
        ),
        (
            9900027061, 1700000000, 1, 1,
            "Interface ICs", "LIN Transceivers",
            "SIT1021TK", "TDFN-8-EP-3x3", 9,
            "SIT", "expand", 0, 1700000000,
            "5.5V~27V LIN Transceiver",
            "https://datasheet.lcsc.com/sit1021.pdf", 330,
            "1-9:0.5541",
            json.dumps({"Supply Voltage": "5.5V~27V"}),
        ),
        (
            8800001, 1700000000, 1, 1,
            "Sensors", "Temperature Sensors",
            "TMP-OOS", "SOT-23-3", 3,
            "TI", "expand", 0, 1690000000,
            "Out of stock temp sensor",
            "https://datasheet.lcsc.com/tmp.pdf", 0,
            "1-9:0.50",
            json.dumps({"Supply Voltage": "2.7V~5.5V"}),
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

    db_path = tmp_dir / "cli_mcp.duckdb"
    build_duckdb_from_sqlite(sqlite_path, db_path, source_label="cli-mcp-test", workers=1)
    return db_path


@pytest.fixture(scope="module")
def fixture_db_path(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return _build_fixture_db(tmp_path_factory.mktemp("cli_mcp_db"))


# ---------------------------------------------------------------------------
# Click CLI tests
# ---------------------------------------------------------------------------


def test_cli_stats_json_and_human(fixture_db_path: Path):
    runner = CliRunner()

    r_json = runner.invoke(cli, ["--db", str(fixture_db_path), "stats", "--json"])
    assert r_json.exit_code == 0, r_json.output
    data = json.loads(r_json.stdout)
    assert data["total_components"] == 6
    assert data["in_stock_components"] == 5
    assert data["basic_in_stock"] == 2

    r_human = runner.invoke(cli, ["--db", str(fixture_db_path), "stats"])
    assert r_human.exit_code == 0, r_human.output
    assert "Components:" in r_human.stdout
    assert "6 total" in r_human.stdout
    assert "5 in stock" in r_human.stdout


def test_cli_categories_json_and_human(fixture_db_path: Path):
    runner = CliRunner()

    # Default excludes out-of-stock-only Sensors category
    r_def = runner.invoke(cli, ["--db", str(fixture_db_path), "categories", "--json"])
    assert r_def.exit_code == 0, r_def.output
    cats = json.loads(r_def.stdout)
    assert "Sensors" not in {c["category"] for c in cats}

    # --all includes out-of-stock categories
    r_all = runner.invoke(cli, ["--db", str(fixture_db_path), "categories", "--all", "--json"])
    assert r_all.exit_code == 0, r_all.output
    assert "Sensors" in {c["category"] for c in json.loads(r_all.stdout)}

    # Query filter + human output
    r_q = runner.invoke(cli, ["--db", str(fixture_db_path), "categories", "Amplifiers"])
    assert r_q.exit_code == 0, r_q.output
    assert "Amplifiers and Comparators > Current Sense Amplifiers" in r_q.stdout


def test_cli_attrs_json_and_human(fixture_db_path: Path):
    runner = CliRunner()

    r_json = runner.invoke(
        cli,
        ["--db", str(fixture_db_path), "attrs", "-c", "Amplifiers", "-s", "Current Sense", "--json"],
    )
    assert r_json.exit_code == 0, r_json.output
    attrs = json.loads(r_json.stdout)
    slugs = {a["attr_slug"] for a in attrs}
    assert {"common_mode_voltage_range", "bandwidth", "gain"} <= slugs

    r_human = runner.invoke(
        cli,
        ["--db", str(fixture_db_path), "attrs", "voltage", "-c", "Amplifiers"],
    )
    assert r_human.exit_code == 0, r_human.output
    assert "common_mode_voltage_range" in r_human.stdout


def test_cli_search_options_and_invalid_filter(fixture_db_path: Path):
    runner = CliRunner()

    # Multi-filter + sort + qty + max-price JSON
    r = runner.invoke(
        cli,
        [
            "--db", str(fixture_db_path),
            "search",
            "-c", "Amplifiers",
            "-f", "common_mode_voltage_range:covers:-1V..12V",
            "-f", "bandwidth>=500kHz",
            "--qty", "100",
            "--max-price", "3.00",
            "--sort", "price_asc",
            "--json",
        ],
    )
    assert r.exit_code == 0, r.output
    res = json.loads(r.stdout)
    assert [p["lcsc"] for p in res["parts"]] == ["C6051860"]

    # Human-readable output with --library basic
    r_human = runner.invoke(
        cli,
        ["--db", str(fixture_db_path), "search", "--library", "basic", "--sort", "stock_desc"],
    )
    assert r_human.exit_code == 0, r_human.output
    assert "Matched 2 parts" in r_human.stdout
    assert "C25744" in r_human.stdout
    assert "C6186" in r_human.stdout

    # Invalid filter expression exits non-zero with ValueError
    r_bad = runner.invoke(
        cli,
        ["--db", str(fixture_db_path), "search", "-f", "bad_filter_no_op"],
    )
    assert r_bad.exit_code != 0
    assert isinstance(r_bad.exception, ValueError)


def test_cli_part_found_and_missing(fixture_db_path: Path):
    runner = CliRunner()

    # JSON lookup without leading 'C' (also BIGINT > 2**31 - 1)
    r_json = runner.invoke(cli, ["--db", str(fixture_db_path), "part", "9900027061", "--json"])
    assert r_json.exit_code == 0, r_json.output
    info = json.loads(r_json.stdout)
    assert info["lcsc"] == "C9900027061"
    assert info["lcsc_id"] == 9900027061

    # Human-readable lookup with range + scalar attributes
    r_human = runner.invoke(cli, ["--db", str(fixture_db_path), "part", "C2060769"])
    assert r_human.exit_code == 0, r_human.output
    assert "INA240A1DR" in r_human.stdout
    assert "Parsed attributes:" in r_human.stdout
    assert "common_mode_voltage_range" in r_human.stdout

    # Missing part -> exit code 1
    r_missing = runner.invoke(cli, ["--db", str(fixture_db_path), "part", "C999999999"])
    assert r_missing.exit_code == 1
    assert "not found" in r_missing.output


def test_cli_sql_json_human_truncation_and_rejection(fixture_db_path: Path):
    runner = CliRunner()

    r_json = runner.invoke(
        cli,
        [
            "--db", str(fixture_db_path),
            "sql",
            "SELECT lcsc, stock FROM components ORDER BY stock DESC",
            "--limit", "2",
            "--json",
        ],
    )
    assert r_json.exit_code == 0, r_json.output
    data = json.loads(r_json.stdout)
    assert data["row_count"] == 2
    assert data["truncated"] is True
    assert data["rows"][0]["lcsc"] == "C25744"

    # Human-readable table output
    r_human = runner.invoke(
        cli,
        ["--db", str(fixture_db_path), "sql", "SELECT lcsc, mfr_part FROM components WHERE lcsc = 'C6186'"],
    )
    assert r_human.exit_code == 0, r_human.output
    assert "lcsc\tmfr_part" in r_human.stdout
    assert "C6186\tAMS1117-3.3" in r_human.stdout

    # Empty result
    r_empty = runner.invoke(
        cli,
        ["--db", str(fixture_db_path), "sql", "SELECT lcsc FROM components WHERE stock < 0"],
    )
    assert r_empty.exit_code == 0, r_empty.output
    assert "(0 rows" in r_empty.stdout

    # Mutating SQL rejected
    r_bad = runner.invoke(
        cli,
        ["--db", str(fixture_db_path), "sql", "DROP TABLE components"],
    )
    assert r_bad.exit_code != 0
    assert isinstance(r_bad.exception, ValueError)


def test_cli_export_web_and_export_parquet(fixture_db_path: Path, tmp_path: Path):
    runner = CliRunner()

    web_dir = tmp_path / "web_out"
    r_web = runner.invoke(
        cli,
        [
            "--db", str(fixture_db_path),
            "export-web",
            str(web_dir),
            "--include-oos",
            "--prefix", "v/test",
        ],
    )
    assert r_web.exit_code == 0, r_web.output
    summary = json.loads(r_web.stdout)
    assert Path(summary["manifest"]).exists()
    assert summary["categories"] == 5
    assert summary["in_stock_categories"] == 4

    pq_dir = tmp_path / "pq_out"
    r_pq = runner.invoke(cli, ["--db", str(fixture_db_path), "export-parquet", str(pq_dir)])
    assert r_pq.exit_code == 0, r_pq.output
    written = json.loads(r_pq.stdout)
    assert Path(written["components"]).exists()
    assert Path(written["component_attrs"]).exists()


# ---------------------------------------------------------------------------
# MCP server direct tool tests
# ---------------------------------------------------------------------------


def test_mcp_tools_direct_and_sql_safety(fixture_db_path: Path):
    server = create_server(db_path=fixture_db_path)
    tools = server._tool_manager._tools

    # 1. catalog_stats
    st = json.loads(tools["catalog_stats"].fn())
    assert st["total_components"] == 6
    assert st["in_stock_components"] == 5
    assert st["basic_in_stock"] == 2

    # 2. list_categories
    cats_in_stock = json.loads(tools["list_categories"].fn(in_stock_only=True))
    assert "Sensors" not in {c["category"] for c in cats_in_stock}
    cats_all = json.loads(tools["list_categories"].fn(in_stock_only=False))
    assert "Sensors" in {c["category"] for c in cats_all}

    # 3. describe_attributes
    attrs = json.loads(tools["describe_attributes"].fn(category="Amplifiers", subcategory="Current Sense"))
    assert any(a["attr_slug"] == "common_mode_voltage_range" for a in attrs)

    # 4. search_parts with structured filters
    res = json.loads(
        tools["search_parts"].fn(
            category="Amplifiers",
            filters=[
                {"attr": "common_mode_voltage_range", "covers": ["-1V", "12V"]},
                {"attr": "bandwidth", "min": "300kHz"},
            ],
            sort_by="price_asc",
            price_qty=10,
        )
    )
    assert res["total_matches"] == 2
    assert [p["lcsc"] for p in res["parts"]] == ["C2060769", "C6051860"]

    # 5. get_part (found, BIGINT without C prefix, missing)
    part_ok = json.loads(tools["get_part"].fn("9900027061"))
    assert part_ok["lcsc"] == "C9900027061"
    assert part_ok["lcsc_id"] == 9900027061

    part_missing = json.loads(tools["get_part"].fn("C999999999"))
    assert "error" in part_missing

    # 6. query_sql valid query + truncation
    sql_ok = json.loads(
        tools["query_sql"].fn(
            "WITH x AS (SELECT lcsc, lcsc_id FROM components ORDER BY lcsc_id DESC) SELECT * FROM x",
            max_rows=2,
        )
    )
    assert sql_ok["row_count"] == 2
    assert sql_ok["truncated"] is True
    assert sql_ok["rows"][0]["lcsc_id"] == 9900027061

    # 7. query_sql enforces read-only sandbox through MCP
    for bad in [
        "DELETE FROM components",
        "DROP TABLE components",
        "PRAGMA database_list",
        "SELECT 1; SELECT 2",
        "ATTACH '/tmp/x.db' AS x",
    ]:
        with pytest.raises(ValueError):
            tools["query_sql"].fn(bad)

    for file_sql in [
        "SELECT * FROM read_csv('/etc/passwd')",
        "SELECT * FROM read_parquet('/tmp/x.parquet')",
        "SELECT * FROM read_json('/etc/hostname')",
    ]:
        with pytest.raises(duckdb.Error):
            tools["query_sql"].fn(file_sql)

    # 8. Also exercise async MCPServer.call_tool dispatcher on one tool
    call_result = asyncio.run(server.call_tool("get_part", {"lcsc": "C6186"}))
    raw_text = (
        call_result.content[0].text
        if hasattr(call_result, "content")
        else call_result[0].text
    )
    assert json.loads(raw_text)["mfr_part"] == "AMS1117-3.3"
