"""SI unit parsing, range extraction, and jlcparts attribute normalization."""

from __future__ import annotations

import math
import re
from contextlib import redirect_stderr, redirect_stdout
from dataclasses import dataclass
import io
from typing import Any, Optional

from jlcparts.datatables import normalizeAttribute

# SI prefix multipliers (case-sensitive where needed, plus common ASCII aliases)
SI_PREFIXES: dict[str, float] = {
    "f": 1e-15,
    "p": 1e-12,
    "n": 1e-9,
    "u": 1e-6,
    "µ": 1e-6,
    "μ": 1e-6,
    "m": 1e-3,
    "c": 1e-2,
    "k": 1e3,
    "K": 1e3,
    "M": 1e6,
    "G": 1e9,
    "T": 1e12,
}

# Map base unit symbol -> canonical unit_type matching jlcparts conventions
BASE_UNITS: dict[str, str] = {
    "V": "voltage",
    "v": "voltage",
    "A": "current",
    "Ω": "resistance",
    "Ω": "resistance",
    "ohm": "resistance",
    "Ohm": "resistance",
    "OHM": "resistance",
    "R": "resistance",
    "F": "capacitance",
    "H": "inductance",
    "Hz": "frequency",
    "hz": "frequency",
    "HZ": "frequency",
    "W": "power",
    "s": "time",
    "m": "length",
    "°C": "temperature",
    "℃": "temperature",
    "C": "temperature",
    "K": "kelvin",
    "%": "percentage",
    "ppm": "ppm",
    "dB": "decibel",
    "db": "decibel",
    "dBm": "decibel_milliwatt",
    "dbm": "decibel_milliwatt",
    "T": "magnetic_flux_density",
    "G": "magnetic_flux_density",  # Gauss -> 1e-4 T handled separately
    "N": "force",
    "g": "acceleration",
    "°": "angle",
    "deg": "angle",
    "bps": "data_rate",
    "V/us": "slew_rate",
    "V/µs": "slew_rate",
    "V/μs": "slew_rate",
    "V/ms": "slew_rate",
    "V/ns": "slew_rate",
    "V/V": "ratio",
}

# Ordered longest-first regex for unit suffixes
_UNIT_PATTERN = (
    r"(?:"
    r"V/[uµμmn]s|V/V|"
    r"dBm|dbm|dB|db|PPM|ppm|"
    r"[fpnuµμmkKMGT]?(?:Hz|hz|HZ|Ohm|ohm|OHM|Ω|Ω|bps)|"
    r"[fpnuµμmkKMGT]?[VAFHWsm]|"
    r"cm|mm|um|µm|μm|nm|in|mil|"
    r"°C|℃|%|°|deg|R"
    r")"
)

_NUM_RE = r"[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?"
_VALUE_RE = re.compile(rf"^\s*(?P<num>{_NUM_RE})\s*(?P<unit>{_UNIT_PATTERN})?\s*$")
_RANGE_RE = re.compile(
    rf"^\s*(?P<a_num>{_NUM_RE})\s*(?P<a_unit>{_UNIT_PATTERN})?\s*"
    rf"(?:~|\.\.|\bto\b|(?<=\S)\s+-\s+)\s*"
    rf"(?P<b_num>{_NUM_RE})\s*(?P<b_unit>{_UNIT_PATTERN})?\s*$",
    re.IGNORECASE,
)
_PLUSMINUS_RE = re.compile(
    rf"^\s*(?:±|\+/-)\s*(?P<num>{_NUM_RE})\s*(?P<unit>{_UNIT_PATTERN})?\s*$"
)
_FRAC_WATT_RE = re.compile(r"^\s*(\d+)\s*/\s*(\d+)\s*W\s*$", re.IGNORECASE)

_NON_NUMERIC_TYPES = {"string", "identifier", "null", "temperature_coefficient_code"}


@dataclass(frozen=True, slots=True)
class ParsedAttribute:
    attr_name: str
    attr_slug: str
    raw_name: str
    raw_value: str
    unit_type: str
    val_num: Optional[float]
    val_min: Optional[float]
    val_max: Optional[float]
    val_text: Optional[str]


def slugify_attr(name: str) -> str:
    """Convert an attribute label to a clean snake_case identifier."""
    s = re.sub(r"[^a-zA-Z0-9]+", "_", name.strip().lower()).strip("_")
    return s or "unknown"


def _parse_unit_token(unit_str: Optional[str], expected_unit_type: Optional[str] = None) -> tuple[float, Optional[str]]:
    """Return (multiplier_to_SI, unit_type) for a unit suffix."""
    if not unit_str:
        return 1.0, expected_unit_type

    u = unit_str.strip()

    # Special compound / non-SI units
    if u in ("V/us", "V/µs", "V/μs"):
        return 1e6, "slew_rate"  # V/s
    if u == "V/ms":
        return 1e3, "slew_rate"
    if u == "V/ns":
        return 1e9, "slew_rate"
    if u == "V/V":
        return 1.0, "ratio"
    if u == "mil":
        return 25.4e-6, "length"
    if u == "in":
        return 0.0254, "length"
    if u in ("°C", "℃"):
        return 1.0, "temperature"
    if u == "%":
        return 1.0, "percentage"
    if u.lower() == "ppm":
        return 1.0, "ppm"
    if u.lower() == "dbm":
        return 1.0, "decibel_milliwatt"
    if u.lower() == "db":
        return 1.0, "decibel"
    if u in ("°", "deg"):
        return 1.0, "angle"

    # Exact base unit match without prefix (e.g. "m" = meters, "s" = seconds, "V", "Hz", "R")
    # Handle ambiguous "m" vs "mm": "m" is meters if length or standalone.
    if u in ("Hz", "hz", "HZ"):
        return 1.0, "frequency"
    if u in ("Ω", "Ω", "Ohm", "ohm", "OHM", "R"):
        return 1.0, "resistance"
    if u == "bps":
        return 1.0, "data_rate"
    if u in ("V", "A", "F", "H", "W", "s", "m", "T", "N"):
        return 1.0, BASE_UNITS[u]

    # Prefix + base unit (e.g., kΩ, uF, mm, MHz, mA, nH, mW, ns)
    prefix = u[0]
    rest = u[1:]
    if prefix in SI_PREFIXES and rest:
        mult = SI_PREFIXES[prefix]
        if rest in ("Hz", "hz", "HZ"):
            return mult, "frequency"
        if rest in ("Ω", "Ω", "Ohm", "ohm", "OHM"):
            return mult, "resistance"
        if rest == "bps":
            return mult, "data_rate"
        if rest in ("V", "A", "F", "H", "W", "s", "m", "T", "N"):
            return mult, BASE_UNITS[rest]

    # Bare SI prefix when expected_unit_type is known (e.g. "10k" for resistance, "100n" for capacitance)
    if len(u) == 1 and u in SI_PREFIXES and expected_unit_type:
        return SI_PREFIXES[u], expected_unit_type

    return 1.0, expected_unit_type


def parse_si_value(
    value: Any,
    expected_unit_type: Optional[str] = None,
) -> tuple[Optional[float], Optional[str]]:
    """Parse a number or SI string like '10kΩ', '100nF', '1.5mm', '-4V' into (float_si, unit_type)."""
    if value is None:
        return None, expected_unit_type
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        f = float(value)
        if math.isnan(f) or math.isinf(f):
            return None, expected_unit_type
        return f, expected_unit_type

    text = str(value).strip()
    if not text or text in ("-", "--", "N/A", "null", "None"):
        return None, expected_unit_type

    # Fractional wattage like "1/16W"
    mf = _FRAC_WATT_RE.match(text)
    if mf:
        return float(mf.group(1)) / float(mf.group(2)), "power"

    # Bare SI shorthand like "10k" or "4.7u" or "100n" when expected unit is given
    m_bare = re.match(rf"^\s*(?P<num>{_NUM_RE})\s*(?P<prefix>[fpnuµμmkKMGT])\s*$", text)
    if m_bare and expected_unit_type and expected_unit_type != "length":
        num = float(m_bare.group("num"))
        mult = SI_PREFIXES[m_bare.group("prefix")]
        return num * mult, expected_unit_type

    # Strip trailing test-condition annotation like "@1kHz" or "(Typ)"
    cleaned = re.split(r"[@(]", text, maxsplit=1)[0].strip()

    m = _VALUE_RE.match(cleaned)
    if not m:
        return None, expected_unit_type

    num = float(m.group("num"))
    unit_tok = m.group("unit")
    if unit_tok is None:
        return num, expected_unit_type

    # Disambiguate bare 'C' as Celsius only if expected temperature or has degree sign
    if unit_tok == "C" and expected_unit_type != "temperature":
        return None, expected_unit_type

    mult, utype = _parse_unit_token(unit_tok, expected_unit_type)
    if utype is None:
        return None, expected_unit_type
    return num * mult, utype


def _parse_generic_numeric_or_range(
    raw_value: str,
) -> Optional[tuple[str, Optional[float], float, float]]:
    """Fallback parser for strings jlcparts left unparsed (e.g. '-4V~80V', '1.2mm', '±50uV').

    Returns (unit_type, val_num, val_min, val_max) or None.
    """
    text = str(raw_value).strip()
    if not text or text in ("-", "--", "N/A"):
        return None

    # Take primary clause before '@' or '('
    primary = re.split(r"[@]", text, maxsplit=1)[0].strip()
    # Strip parenthetical notes like "1.5mm (Max)"
    primary = re.sub(r"\([^)]*\)", "", primary).strip()

    # 1. Range: "-4V~80V", "2.7V~5.5V", "-40℃~+125℃", "0.5~1.5mm"
    mr = _RANGE_RE.match(primary)
    if mr:
        a_unit = mr.group("a_unit")
        b_unit = mr.group("b_unit")
        # Require at least one explicit unit so we don't misparse part numbers/ratios like "1-4"
        if a_unit or b_unit:
            b_mult, b_type = _parse_unit_token(b_unit or a_unit)
            a_mult, a_type = _parse_unit_token(a_unit or b_unit, b_type)
            utype = a_type or b_type
            if utype and (a_type == b_type or not a_unit or not b_unit):
                a_val = float(mr.group("a_num")) * a_mult
                b_val = float(mr.group("b_num")) * b_mult
                lo, hi = (a_val, b_val) if a_val <= b_val else (b_val, a_val)
                return utype, None, lo, hi

    # 2. Symmetric tolerance/range: "±50uV", "±2%", "+/-5V"
    mp = _PLUSMINUS_RE.match(primary)
    if mp and mp.group("unit"):
        mult, utype = _parse_unit_token(mp.group("unit"))
        if utype:
            v = abs(float(mp.group("num")) * mult)
            return utype, None, -v, v

    # 3. Single scalar with explicit unit: "10kΩ", "1.0mm", "8V/us", "110dB"
    mf = _FRAC_WATT_RE.match(primary)
    if mf:
        v = float(mf.group(1)) / float(mf.group(2))
        return "power", v, v, v

    mv = _VALUE_RE.match(primary)
    if mv and mv.group("unit"):
        unit_tok = mv.group("unit")
        # Avoid false positives on single-letter package/grade codes like "1A" or "2C" unless clearly a unit
        if unit_tok == "C":
            return None
        mult, utype = _parse_unit_token(unit_tok)
        if utype:
            v = float(mv.group("num")) * mult
            return utype, v, v, v

    return None


def _is_valid_number(v: Any) -> bool:
    return (
        isinstance(v, (int, float))
        and not isinstance(v, bool)
        and not math.isnan(v)
        and not math.isinf(v)
    )


def extract_attribute_record(raw_name: str, raw_value: Any) -> Optional[ParsedAttribute]:
    """Normalize one LCSC/JLCPCB attribute using jlcparts + SI range fallback."""
    if raw_value is None:
        return None
    raw_str = str(raw_value).strip()
    if not raw_str or raw_str in ("-", "--"):
        return None

    try:
        sink = io.StringIO()
        with redirect_stdout(sink), redirect_stderr(sink):
            norm_name, norm_obj = normalizeAttribute(raw_name, raw_str)
    except Exception:
        norm_name = raw_name.strip()
        norm_obj = {
            "format": "${default}",
            "primary": "default",
            "values": {"default": [raw_str, "string"]},
        }

    slug = slugify_attr(norm_name)
    values = norm_obj.get("values") if isinstance(norm_obj, dict) else None
    primary_key = norm_obj.get("primary") or norm_obj.get("default") if isinstance(norm_obj, dict) else None

    # Determine primary unit type from jlcparts output
    primary_unit_type: Optional[str] = None
    if isinstance(values, dict) and values:
        if primary_key and primary_key in values and isinstance(values[primary_key], (list, tuple)) and len(values[primary_key]) >= 2:
            primary_unit_type = str(values[primary_key][1])
        else:
            first_val = next(iter(values.values()))
            if isinstance(first_val, (list, tuple)) and len(first_val) >= 2:
                primary_unit_type = str(first_val[1])

    # Collect numeric values matching the primary unit type (avoids mixing @frequency into voltage, etc.)
    nums: list[float] = []
    texts: list[str] = []
    if isinstance(values, dict):
        for _k, entry in values.items():
            if not isinstance(entry, (list, tuple)) or len(entry) < 2:
                continue
            val, utype = entry[0], str(entry[1])
            if utype in _NON_NUMERIC_TYPES:
                if val not in (None, "", "-", "--", "NaN"):
                    texts.append(str(val).strip())
            elif _is_valid_number(val):
                if primary_unit_type is None or primary_unit_type in _NON_NUMERIC_TYPES or utype == primary_unit_type:
                    nums.append(float(val))
                    if primary_unit_type is None or primary_unit_type in _NON_NUMERIC_TYPES:
                        primary_unit_type = utype

    if nums:
        lo = min(nums)
        hi = max(nums)
        val_num: Optional[float] = nums[0] if len(nums) == 1 else None
        # jlcparts sometimes returns only one endpoint for range strings (e.g. "2.5V~15V" -> 15.0).
        # Prefer our range parser when it detects a genuine [lo, hi] interval on the same unit type.
        if len(nums) == 1:
            generic_range = _parse_generic_numeric_or_range(raw_str)
            if (
                generic_range is not None
                and generic_range[1] is None
                and generic_range[2] < generic_range[3]
                and (primary_unit_type in (None, "number", generic_range[0]))
            ):
                primary_unit_type = generic_range[0]
                val_num = None
                lo, hi = generic_range[2], generic_range[3]
        val_text = ", ".join(dict.fromkeys(texts)) if texts else None
        return ParsedAttribute(
            attr_name=norm_name,
            attr_slug=slug,
            raw_name=raw_name,
            raw_value=raw_str,
            unit_type=primary_unit_type or "number",
            val_num=val_num,
            val_min=lo,
            val_max=hi,
            val_text=val_text,
        )

    # jlcparts fell back to string/identifier — try our generic SI range/scalar parser
    generic = _parse_generic_numeric_or_range(raw_str)
    if generic is not None:
        utype, val_num, lo, hi = generic
        return ParsedAttribute(
            attr_name=norm_name,
            attr_slug=slug,
            raw_name=raw_name,
            raw_value=raw_str,
            unit_type=utype,
            val_num=val_num,
            val_min=lo,
            val_max=hi,
            val_text=raw_str,
        )

    val_text = ", ".join(dict.fromkeys(texts)) if texts else raw_str
    return ParsedAttribute(
        attr_name=norm_name,
        attr_slug=slug,
        raw_name=raw_name,
        raw_value=raw_str,
        unit_type=primary_unit_type or "string",
        val_num=None,
        val_min=None,
        val_max=None,
        val_text=val_text,
    )
