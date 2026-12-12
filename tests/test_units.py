"""Comprehensive tests for SI unit scaling, range extraction, and CLI filter parsing."""

from __future__ import annotations

import math

import pytest

from lcsc_duckdb.search import AttrFilter, parse_cli_filter
from lcsc_duckdb.units import (
    SI_PREFIXES,
    _parse_generic_numeric_or_range,
    extract_attribute_record,
    parse_si_value,
    slugify_attr,
)


# ---------------------------------------------------------------------------
# slugify_attr
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Resistance", "resistance"),
        ("Common Mode Voltage Range", "common_mode_voltage_range"),
        ("Power(Watts)", "power_watts"),
        ("  Vds (Drain-Source Voltage)  ", "vds_drain_source_voltage"),
        ("I/O Voltage", "i_o_voltage"),
        ("---", "unknown"),
        ("", "unknown"),
    ],
)
def test_slugify_attr(raw: str, expected: str):
    assert slugify_attr(raw) == expected


# ---------------------------------------------------------------------------
# Exhaustive SI prefix scaling across physical quantities
# ---------------------------------------------------------------------------

PREFIX_CASES = [
    ("f", 1e-15),
    ("p", 1e-12),
    ("n", 1e-9),
    ("u", 1e-6),
    ("\u00b5", 1e-6),  # micro sign µ
    ("\u03bc", 1e-6),  # Greek small letter mu μ
    ("m", 1e-3),
    ("k", 1e3),
    ("K", 1e3),
    ("M", 1e6),
    ("G", 1e9),
    ("T", 1e12),
]

QUANTITY_BASE_UNITS = [
    ("V", "voltage"),
    ("A", "current"),
    ("\u03a9", "resistance"),   # Greek Omega Ω
    ("\u2126", "resistance"),   # Ohm sign Ω
    ("ohm", "resistance"),
    ("Ohm", "resistance"),
    ("OHM", "resistance"),
    ("F", "capacitance"),
    ("H", "inductance"),
    ("Hz", "frequency"),
    ("hz", "frequency"),
    ("HZ", "frequency"),
    ("W", "power"),
    ("s", "time"),
    ("bps", "data_rate"),
]


@pytest.mark.parametrize(("prefix", "mult"), PREFIX_CASES)
@pytest.mark.parametrize(("base_unit", "expected_type"), QUANTITY_BASE_UNITS)
def test_si_prefix_matrix(prefix: str, mult: float, base_unit: str, expected_type: str):
    text = f"2.5{prefix}{base_unit}"
    val, ut = parse_si_value(text)
    assert ut == expected_type
    assert val == pytest.approx(2.5 * mult, rel=1e-9)


@pytest.mark.parametrize(
    ("text", "expected_val", "expected_type"),
    [
        # Base units without prefix
        ("3.3V", 3.3, "voltage"),
        ("-12V", -12.0, "voltage"),
        ("+5.5V", 5.5, "voltage"),
        ("2A", 2.0, "current"),
        ("47R", 47.0, "resistance"),
        ("100\u03a9", 100.0, "resistance"),
        ("1F", 1.0, "capacitance"),
        ("1H", 1.0, "inductance"),
        ("60Hz", 60.0, "frequency"),
        ("5W", 5.0, "power"),
        ("10s", 10.0, "time"),
        ("2.5m", 2.5, "length"),
        # Fractional wattage
        ("1/16W", 1 / 16, "power"),
        ("1/10W", 0.1, "power"),
        ("1/8W", 0.125, "power"),
        ("1/4W", 0.25, "power"),
        ("1 / 2 W", 0.5, "power"),
        # Length units including cm, um, mil, in
        ("2.54cm", 0.0254, "length"),
        ("1.2mm", 1.2e-3, "length"),
        ("50um", 50e-6, "length"),
        ("50\u00b5m", 50e-6, "length"),
        ("50\u03bcm", 50e-6, "length"),
        ("850nm", 850e-9, "length"),
        ("100mil", 2.54e-3, "length"),
        ("1in", 0.0254, "length"),
        # Temperature
        ("-40\u00b0C", -40.0, "temperature"),
        ("+125\u00b0C", 125.0, "temperature"),
        ("-55\u2103", -55.0, "temperature"),
        ("150\u2103", 150.0, "temperature"),
        ("0\u00b0C", 0.0, "temperature"),
        # Percentage & ppm
        ("1%", 1.0, "percentage"),
        ("0.5%", 0.5, "percentage"),
        ("100ppm", 100.0, "ppm"),
        ("25ppm", 25.0, "ppm"),
        # Compound & special units
        ("8V/us", 8e6, "slew_rate"),
        ("8V/\u00b5s", 8e6, "slew_rate"),
        ("8V/\u03bcs", 8e6, "slew_rate"),
        ("5V/ms", 5e3, "slew_rate"),
        ("2V/ns", 2e9, "slew_rate"),
        ("50V/V", 50.0, "ratio"),
        ("110dB", 110.0, "decibel"),
        ("60db", 60.0, "decibel"),
        ("-10dBm", -10.0, "decibel_milliwatt"),
        ("20dbm", 20.0, "decibel_milliwatt"),
        ("90\u00b0", 90.0, "angle"),
        ("45deg", 45.0, "angle"),
        # Scientific notation & spaces
        ("1e-6F", 1e-6, "capacitance"),
        ("2.5E3Hz", 2500.0, "frequency"),
        ("  10 k\u03a9  ", 10_000.0, "resistance"),
        ("0.1uF", 1e-7, "capacitance"),
        (".5A", 0.5, "current"),
        # Trailing annotations stripped
        ("100nF@1kHz", 1e-7, "capacitance"),
        ("1.5mm (Max)", 1.5e-3, "length"),
        ("3.3V(Typ)", 3.3, "voltage"),
        ("500mA @ 25\u00b0C", 0.5, "current"),
    ],
)
def test_parse_si_value_special_and_compound(text: str, expected_val: float, expected_type: str):
    val, ut = parse_si_value(text)
    assert ut == expected_type
    assert val == pytest.approx(expected_val, rel=1e-9)


@pytest.mark.parametrize(
    ("text", "expected_unit_type", "expected_val"),
    [
        ("10k", "resistance", 10_000.0),
        ("4.7u", "capacitance", 4.7e-6),
        ("100n", "capacitance", 1e-7),
        ("22p", "capacitance", 22e-12),
        ("500m", "current", 0.5),
        ("2.4G", "frequency", 2.4e9),
        ("100m", "length", 100.0),  # 'm' for length is meters, NOT milli
        ("100m", None, 100.0),      # 'm' with no expected unit is meters
        ("42", "voltage", 42.0),    # plain number inherits expected_unit_type
        ("3.14", None, 3.14),
    ],
)
def test_parse_si_value_bare_prefix_and_context(
    text: str, expected_unit_type: str | None, expected_val: float
):
    val, ut = parse_si_value(text, expected_unit_type=expected_unit_type)
    assert val == pytest.approx(expected_val, rel=1e-9)
    if expected_unit_type is not None:
        assert ut == expected_unit_type


def test_parse_si_value_numeric_and_invalid_inputs():
    # Direct numeric passthrough
    assert parse_si_value(5, expected_unit_type="voltage") == (5.0, "voltage")
    assert parse_si_value(-3.3) == (-3.3, None)
    assert parse_si_value(0) == (0.0, None)

    # Non-finite numbers and booleans
    assert parse_si_value(float("nan"), "voltage") == (None, "voltage")
    assert parse_si_value(float("inf"), "voltage") == (None, "voltage")
    assert parse_si_value(float("-inf"), "voltage") == (None, "voltage")
    assert parse_si_value(True, "voltage") == (None, "voltage")
    assert parse_si_value(False, "voltage") == (None, "voltage")

    # Empty / null / categorical / invalid strings
    for bad in [None, "", "   ", "-", "--", "N/A", "null", "None", "Active", "X7R", "SOT-23-5", "10xyz", "k\u03a9"]:
        val, ut = parse_si_value(bad, expected_unit_type="voltage")
        assert val is None
        assert ut == "voltage"

    # Bare 'C' is NOT accepted without degree symbol (by design in _UNIT_PATTERN)
    assert parse_si_value("-40C")[0] is None
    assert parse_si_value("125C")[0] is None


# ---------------------------------------------------------------------------
# Range parsing & extract_attribute_record
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected_type", "expected_lo", "expected_hi"),
    [
        ("-40\u00b0C~+125\u00b0C", "temperature", -40.0, 125.0),
        ("-40\u2103~+125\u2103", "temperature", -40.0, 125.0),
        ("-55\u00b0C~+155\u00b0C", "temperature", -55.0, 155.0),
        ("-4V~80V", "voltage", -4.0, 80.0),
        ("-5V~110V", "voltage", -5.0, 110.0),
        ("2.5V~5.5V", "voltage", 2.5, 5.5),
        ("1.8V ~ 5.5V", "voltage", 1.8, 5.5),
        ("5V..9V", "voltage", 5.0, 9.0),
        ("5V to 9V", "voltage", 5.0, 9.0),
        ("2.5V - 5.5V", "voltage", 2.5, 5.5),
        ("0.5~1.5mm", "length", 0.5e-3, 1.5e-3),
        ("500mV~5.5V", "voltage", 0.5, 5.5),
        ("100uA~2A", "current", 1e-4, 2.0),
        ("12V~-1V", "voltage", -1.0, 12.0),  # reversed bounds normalized
        ("1.8V~5.5V (Typ)", "voltage", 1.8, 5.5),
        ("2.7V~5.5V@25\u00b0C", "voltage", 2.7, 5.5),
    ],
)
def test_range_parsing_variants(raw: str, expected_type: str, expected_lo: float, expected_hi: float):
    parsed = _parse_generic_numeric_or_range(raw)
    assert parsed is not None
    utype, val_num, lo, hi = parsed
    assert utype == expected_type
    assert val_num is None
    assert lo == pytest.approx(expected_lo, rel=1e-9)
    assert hi == pytest.approx(expected_hi, rel=1e-9)

    rec = extract_attribute_record("Custom Range", raw)
    assert rec is not None
    assert rec.unit_type == expected_type
    assert rec.val_num is None
    assert rec.val_min == pytest.approx(expected_lo, rel=1e-9)
    assert rec.val_max == pytest.approx(expected_hi, rel=1e-9)


@pytest.mark.parametrize(
    ("raw", "expected_type", "expected_abs"),
    [
        ("\u00b150uV", "voltage", 50e-6),
        ("\u00b12%", "percentage", 2.0),
        ("\u00b10.1%", "percentage", 0.1),
        ("+/-5V", "voltage", 5.0),
        ("\u00b125ppm", "ppm", 25.0),
    ],
)
def test_plusminus_tolerance_parsing(raw: str, expected_type: str, expected_abs: float):
    parsed = _parse_generic_numeric_or_range(raw)
    assert parsed is not None
    utype, val_num, lo, hi = parsed
    assert utype == expected_type
    assert val_num is None
    assert lo == pytest.approx(-expected_abs, rel=1e-9)
    assert hi == pytest.approx(expected_abs, rel=1e-9)


@pytest.mark.parametrize(
    ("raw_name", "raw_value", "expected_type", "expected_val"),
    [
        ("Output Current", "500mA", "current", 0.5),
        ("Resistance", "10k\u03a9", "resistance", 10_000.0),
        ("Capacitance", "100nF", "capacitance", 1e-7),
        ("Capacitance", "0.1uF", "capacitance", 1e-7),
        ("Power(Watts)", "1/16W", "power", 0.0625),
        ("Gain", "50V/V", "ratio", 50.0),
        ("Slew Rate", "8V/us", "slew_rate", 8e6),
    ],
)
def test_extract_attribute_record_scalars(
    raw_name: str, raw_value: str, expected_type: str, expected_val: float
):
    rec = extract_attribute_record(raw_name, raw_value)
    assert rec is not None
    assert rec.unit_type == expected_type
    assert rec.val_min == pytest.approx(expected_val, rel=1e-9)
    assert rec.val_max == pytest.approx(expected_val, rel=1e-9)
    assert rec.val_num == pytest.approx(expected_val, rel=1e-9)


@pytest.mark.parametrize(
    "raw_value",
    [
        "Active",
        "X7R",
        "C0G",
        "SOT-23-5",
        "QFN-24-EP(4x4)",
        "Top and Bottom Contact",
        "1-4",
        "1:2",
        "2C",
    ],
)
def test_non_numeric_categorical_strings_not_misparsed(raw_value: str):
    assert _parse_generic_numeric_or_range(raw_value) is None
    rec = extract_attribute_record("Package Or Status", raw_value)
    assert rec is not None
    assert rec.val_num is None
    assert rec.val_min is None
    assert rec.val_max is None
    assert rec.val_text == raw_value


@pytest.mark.parametrize("empty_val", [None, "", "   ", "-", "--"])
def test_extract_attribute_record_skips_empty(empty_val):
    assert extract_attribute_record("Resistance", empty_val) is None


# ---------------------------------------------------------------------------
# parse_cli_filter & AttrFilter.from_dict
# ---------------------------------------------------------------------------


def test_parse_cli_filter_all_operators():
    f = parse_cli_filter("common_mode_voltage_range:covers:-1V..12V")
    assert f == AttrFilter(attr="common_mode_voltage_range", covers=["-1V", "12V"])

    f = parse_cli_filter("supply_voltage:within:2.7V,5.5V")
    assert f == AttrFilter(attr="supply_voltage", within=["2.7V", "5.5V"])

    f = parse_cli_filter("operating_temperature:overlaps:-40°C..85°C")
    assert f == AttrFilter(attr="operating_temperature", overlaps=["-40°C", "85°C"])

    f = parse_cli_filter("temperature_coefficient:in:X7R, C0G, NP0")
    assert f == AttrFilter(attr="temperature_coefficient", in_values=["X7R", "C0G", "NP0"])

    f = parse_cli_filter("contact_type:contains:Top")
    assert f == AttrFilter(attr="contact_type", contains="Top")

    f = parse_cli_filter("contact_type~Bottom")
    assert f == AttrFilter(attr="contact_type", contains="Bottom")

    f = parse_cli_filter("bandwidth>=500kHz")
    assert f == AttrFilter(attr="bandwidth", min="500kHz")

    f = parse_cli_filter("height<=1.0mm")
    assert f == AttrFilter(attr="height", max="1.0mm")

    f = parse_cli_filter("resistance=10kΩ")
    assert f == AttrFilter(attr="resistance", eq="10kΩ")

    f = parse_cli_filter("supply_voltage:val_min_le:3.3V")
    assert f == AttrFilter(attr="supply_voltage", val_min_le="3.3V")

    f = parse_cli_filter("supply_voltage:val_max_ge:12V")
    assert f == AttrFilter(attr="supply_voltage", val_max_ge="12V")

    f = parse_cli_filter("output_current:MIN:500mA")
    assert f == AttrFilter(attr="output_current", min="500mA")


@pytest.mark.parametrize(
    "bad_expr",
    [
        "",
        "resistance",
        "supply_voltage:covers:3.3V",       # missing upper bound
        "supply_voltage:within:onlyone",    # missing upper bound
        "supply_voltage:overlaps:5V",       # missing upper bound
        "resistance>10k",                   # unsupported strict '>'
        "resistance<10k",                   # unsupported strict '<'
        ":eq:10k",                          # missing attr name
    ],
)
def test_parse_cli_filter_invalid_expressions(bad_expr: str):
    with pytest.raises(ValueError):
        parse_cli_filter(bad_expr)


def test_attr_filter_from_dict():
    d = {
        "attr": "resistance",
        "eq": "10kΩ",
        "tol_pct": 1.0,
        "in": ["10kΩ"],
        "unit_type": "resistance",
    }
    flt = AttrFilter.from_dict(d)
    assert flt.attr == "resistance"
    assert flt.eq == "10kΩ"
    assert flt.tol_pct == 1.0
    assert flt.in_values == ["10kΩ"]
    assert flt.unit_type == "resistance"
    assert set(SI_PREFIXES.keys()) >= {"f", "p", "n", "u", "\u00b5", "\u03bc", "m", "k", "K", "M", "G", "T"}
    assert not math.isnan(SI_PREFIXES["k"])


def test_supply_voltage_range_preserves_lower_bound_and_uppercase_ppm():
    # Regression: jlcparts normalizeAttribute("Supply Voltage", "2.5V~15V") returns only 15.0;
    # extract_attribute_record must retain both ends of the range.
    rec = extract_attribute_record("Supply Voltage", "2.5V~15V")
    assert rec is not None
    assert rec.unit_type == "voltage"
    assert rec.val_num is None
    assert rec.val_min == pytest.approx(2.5)
    assert rec.val_max == pytest.approx(15.0)

    rec_neg = extract_attribute_record("Supply Voltage", "-4V~80V")
    assert rec_neg is not None
    assert rec_neg.val_min == pytest.approx(-4.0)
    assert rec_neg.val_max == pytest.approx(80.0)

    val, utype = parse_si_value("25PPM")
    assert val == pytest.approx(25.0)
    assert utype == "ppm"
