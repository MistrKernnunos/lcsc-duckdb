"""Tests for local Python CLI & MCP usage telemetry (`lcsc_duckdb.telemetry`)."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from click.testing import CliRunner

from lcsc_duckdb.cli import cli
from lcsc_duckdb.ingest import build_duckdb_from_sqlite
from lcsc_duckdb.mcp_server import create_server
from lcsc_duckdb.search import AttrFilter
from lcsc_duckdb.telemetry import (
    aggregate_events,
    clear_usage_log,
    format_filter_descriptors,
    is_telemetry_enabled,
    load_events,
    record_event,
    sanitize_event,
    summarize_sql_query,
    summarize_usage,
)


def _make_mini_catalog_db(tmp_path: Path) -> Path:
    sqlite_path = tmp_path / "source.sqlite3"
    conn = sqlite3.connect(sqlite_path)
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
    conn.execute(
        """INSERT INTO jlc_components VALUES
           (25744, 1700000000, 1, 1, 'Resistors', 'Chip Resistor', '0402WGF1002TCE',
            '0402', 2, 'UNI-ROYAL', 'base', 0, 1700000000,
            '10kΩ 1% 0402 Chip Resistor', 'https://example.com/r.pdf', 500000,
            '1-99:0.0020', ?)""",
        (json.dumps({"Resistance": "10kΩ", "Tolerance": "±1%"}),),
    )
    conn.commit()
    conn.close()

    db_path = tmp_path / "catalog.duckdb"
    build_duckdb_from_sqlite(sqlite_path, db_path, source_label="test", workers=1)
    return db_path


def test_opt_out_env_vars(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    log_path = tmp_path / "usage.jsonl"
    monkeypatch.setenv("LCSC_DB_USAGE_LOG", str(log_path))
    monkeypatch.delenv("LCSC_DB_TELEMETRY", raising=False)
    monkeypatch.delenv("DO_NOT_TRACK", raising=False)

    assert is_telemetry_enabled() is True

    monkeypatch.setenv("LCSC_DB_TELEMETRY", "0")
    assert is_telemetry_enabled() is False
    assert record_event(event_type="quick_search", query_text="STM32") is False
    assert not log_path.exists()

    monkeypatch.delenv("LCSC_DB_TELEMETRY", raising=False)
    monkeypatch.setenv("DO_NOT_TRACK", "1")
    assert is_telemetry_enabled() is False
    assert record_event(event_type="quick_search", query_text="INA240") is False
    assert not log_path.exists()


def test_sanitize_and_sql_summary() -> None:
    ev = sanitize_event(
        event_type="parametric_search",
        source="cli",
        category="  Power Management\n\t",
        query_text="x" * 200,
        filters=[f"f{i}=1" for i in range(20)],
        lcsc_code="6186",
        result_count=-5,
        duration_ms=12.7,
    )
    assert ev is not None
    assert ev["category"] == "Power Management"
    assert len(ev["query_text"]) == 120
    assert len(ev["filters"]) == 12
    assert ev["lcsc_code"] == "C6186"
    assert ev["result_count"] == 0
    assert ev["duration_ms"] == 13
    assert sanitize_event(event_type="not_a_real_event") is None

    # SQL summary never leaks literal strings
    sql = "SELECT * FROM components JOIN component_attrs USING (lcsc) WHERE description ILIKE '%secret-project-123%'"
    summary = summarize_sql_query(sql)
    assert summary == "sql:components,component_attrs"
    assert "secret-project-123" not in summary


def test_format_filter_descriptors() -> None:
    filters = [
        AttrFilter(attr="common_mode_voltage_range", covers=["-1V", "12V"]),
        AttrFilter(attr="bandwidth", min="400kHz"),
        {"attr": "temperature_coefficient", "in": ["X7R", "C0G"]},
    ]
    desc = format_filter_descriptors(
        filters,
        subcategory="Current Sense Amplifiers",
        package="SOT-23-8",
        library_type="basic",
        max_price=1.5,
    )
    assert "common_mode_voltage_range:covers:-1V..12V" in desc
    assert "bandwidth:min:400kHz" in desc
    assert "temperature_coefficient:in:X7R,C0G" in desc
    assert "subcategory:Current Sense Amplifiers" in desc
    assert "pkg:SOT-23-8" in desc
    assert "library:basic" in desc
    assert "max_price:<=1.5" in desc


def test_record_never_raises_on_unwritable_path(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("LCSC_DB_TELEMETRY", raising=False)
    monkeypatch.delenv("DO_NOT_TRACK", raising=False)
    # Point log_path at a directory so opening it as a file raises IsADirectoryError
    bad_path = tmp_path / "a_directory"
    bad_path.mkdir()
    assert record_event(event_type="quick_search", query_text="test", log_path=bad_path) is False


def test_aggregation_and_window_filtering(tmp_path: Path) -> None:
    log_path = tmp_path / "usage.jsonl"
    now = datetime(2026, 12, 12, 12, 0, 0, tzinfo=timezone.utc)
    old_ts = (now - timedelta(days=45)).isoformat().replace("+00:00", "Z")
    recent_ts = (now - timedelta(days=1)).isoformat().replace("+00:00", "Z")
    today_ts = now.isoformat().replace("+00:00", "Z")

    lines = [
        json.dumps({
            "event_type": "quick_search",
            "source": "cli",
            "query_text": "STM32G4",
            "result_count": 12,
            "ts": recent_ts,
        }),
        json.dumps({
            "event_type": "quick_search",
            "source": "mcp",
            "query_text": "stm32g4",
            "result_count": 0,
            "ts": today_ts,
        }),
        json.dumps({
            "event_type": "parametric_search",
            "source": "cli",
            "category": "Power Management",
            "filters": ["output_voltage:eq:3.3V", "output_current:min:500mA"],
            "result_count": 0,
            "ts": today_ts,
        }),
        json.dumps({
            "event_type": "part_view",
            "source": "mcp",
            "category": "Power Management",
            "lcsc_code": "C6186",
            "result_count": 1,
            "ts": today_ts,
        }),
        # Outside 30-day window — should be excluded
        json.dumps({
            "event_type": "quick_search",
            "source": "cli",
            "query_text": "expired-query",
            "result_count": 0,
            "ts": old_ts,
        }),
        "not valid json at all",
    ]
    log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    events = load_events(log_path, days=30, now=now)
    assert len(events) == 4

    summary = aggregate_events(events, window_days=30)
    assert summary["total_events"] == 4
    assert summary["by_source"] == {"cli": 2, "mcp": 2}
    assert summary["by_event_type"] == {
        "parametric_search": 1,
        "part_view": 1,
        "quick_search": 2,
    }
    assert summary["top_queries"][0] == {"value": "stm32g4", "count": 2}
    assert summary["top_categories"][0] == {"value": "Power Management", "count": 2}
    assert {"value": "output_voltage:eq:3.3V", "count": 1} in summary["top_filters"]
    assert summary["top_parts"][0] == {"value": "C6186", "count": 1}
    assert len(summary["zero_result_searches"]) == 2

    # Clearing removes the file cleanly
    assert clear_usage_log(log_path) is True
    assert not log_path.exists()
    assert clear_usage_log(log_path) is False


def test_cli_and_mcp_logging_and_usage_command(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    db_path = _make_mini_catalog_db(tmp_path)
    log_path = tmp_path / "usage.jsonl"
    monkeypatch.setenv("LCSC_DB_USAGE_LOG", str(log_path))
    monkeypatch.delenv("LCSC_DB_TELEMETRY", raising=False)
    monkeypatch.delenv("DO_NOT_TRACK", raising=False)

    runner = CliRunner()
    # CLI search (matches), zero-result search, part, sql
    r1 = runner.invoke(cli, ["--db", str(db_path), "search", "-c", "Resistors", "-f", "resistance=10kΩ"])
    assert r1.exit_code == 0, r1.output
    r2 = runner.invoke(cli, ["--db", str(db_path), "search", "nonexistent-unicorn-ic"])
    assert r2.exit_code == 0, r2.output
    r3 = runner.invoke(cli, ["--db", str(db_path), "part", "C25744"])
    assert r3.exit_code == 0, r3.output
    r4 = runner.invoke(cli, ["--db", str(db_path), "sql", "SELECT count(*) AS n FROM components"])
    assert r4.exit_code == 0, r4.output

    # MCP tool calls also log with source="mcp"
    mcp = create_server(db_path=db_path)
    tools = {t.name: t for t in mcp._tool_manager.list_tools()}
    tools["search_parts"].fn(category="Resistors", filters=[{"attr": "resistance", "eq": "10kΩ"}])
    tools["get_part"].fn(lcsc="C25744")
    tools["query_sql"].fn(sql="SELECT lcsc FROM components LIMIT 1")

    # Verify JSON summary via `lcsc-db usage --json`
    u_json = runner.invoke(cli, ["usage", "--days", "30", "--json"])
    assert u_json.exit_code == 0, u_json.output
    data = json.loads(u_json.output)
    assert data["total_events"] == 7
    assert data["by_source"] == {"cli": 4, "mcp": 3}
    assert any(item["value"] == "Resistors" for item in data["top_categories"])
    assert any(item["value"] == "resistance:eq:10kΩ" for item in data["top_filters"])
    assert any(z.get("query_text") == "nonexistent-unicorn-ic" for z in data["zero_result_searches"])
    assert any(item["value"] == "C25744" and item["count"] == 2 for item in data["top_parts"])

    # Verify human-readable `lcsc-db usage`
    u_text = runner.invoke(cli, ["usage", "--days", "7"])
    assert u_text.exit_code == 0, u_text.output
    assert "Local usage (last 7 days): 7 events" in u_text.output
    assert "cli=4, mcp=3" in u_text.output
    assert "Zero-result searches:" in u_text.output
    assert "nonexistent-unicorn-ic" in u_text.output

    # Verify `lcsc-db usage --clear`
    u_clear = runner.invoke(cli, ["usage", "--clear"])
    assert u_clear.exit_code == 0
    assert "Cleared local usage log." in u_clear.output
    assert summarize_usage(log_path)["total_events"] == 0
