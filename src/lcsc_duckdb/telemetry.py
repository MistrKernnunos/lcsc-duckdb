"""Local-only, privacy-friendly search & usage telemetry for CLI and MCP.

Events are appended as newline-delimited JSON (JSONL) to ``$LCSC_DB_USAGE_LOG``
(default: ``~/.local/share/lcsc-duckdb/usage.jsonl``). This module never makes
network requests and never stores user identifiers, paths, or raw SQL literals.
Logging is disabled whenever ``LCSC_DB_TELEMETRY=0`` or ``DO_NOT_TRACK=1``.
"""

from __future__ import annotations

import json
import os
import re
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional, Sequence

VALID_EVENT_TYPES = frozenset(
    {
        "quick_search",
        "parametric_search",
        "preset_click",
        "part_view",
        "sql_query",
        "copy_export",
    }
)
VALID_SOURCES = frozenset({"cli", "mcp", "web"})

MAX_CATEGORY_LEN = 100
MAX_QUERY_LEN = 120
MAX_PRESET_LEN = 64
MAX_LCSC_LEN = 24
MAX_FILTERS = 12
MAX_FILTER_LEN = 80

_CTRL_RE = re.compile(r"[\x00-\x1f\x7f]+")
_KNOWN_TABLES = (
    "components",
    "component_attrs",
    "attrs",
    "lookup",
    "category_stats",
    "category_attr_stats",
    "meta",
    "v_in_stock",
    "v_basic",
    "v_preferred_or_basic",
)
_TABLE_PATTERNS = [(name, re.compile(rf"\b{re.escape(name)}\b", re.IGNORECASE)) for name in _KNOWN_TABLES]


def default_usage_log_path() -> Path:
    """Return the configured local JSONL usage log path."""
    env_path = os.environ.get("LCSC_DB_USAGE_LOG")
    if env_path:
        return Path(env_path).expanduser()
    return Path.home() / ".local" / "share" / "lcsc-duckdb" / "usage.jsonl"


def is_telemetry_enabled() -> bool:
    """Return False when opted out via LCSC_DB_TELEMETRY=0 or DO_NOT_TRACK=1."""
    dnt = os.environ.get("DO_NOT_TRACK", "").strip().lower()
    if dnt in ("1", "true", "yes", "on"):
        return False
    flag = os.environ.get("LCSC_DB_TELEMETRY", "").strip().lower()
    if flag in ("0", "false", "no", "off"):
        return False
    return True


def _clean_text(value: Optional[str], max_len: int) -> Optional[str]:
    if value is None:
        return None
    cleaned = _CTRL_RE.sub(" ", str(value)).strip()
    if not cleaned:
        return None
    return cleaned[:max_len]


def _clean_non_neg_int(value: Optional[int | float]) -> Optional[int]:
    if value is None or isinstance(value, bool):
        return None
    try:
        n = int(round(float(value)))
    except (TypeError, ValueError, OverflowError):
        return None
    return max(0, n)


def _clean_lcsc(value: Optional[str]) -> Optional[str]:
    cleaned = _clean_text(value, MAX_LCSC_LEN)
    if not cleaned:
        return None
    upper = cleaned.upper()
    if not re.fullmatch(r"C?\d{1,12}", upper):
        return upper[:MAX_LCSC_LEN]
    return upper if upper.startswith("C") else f"C{upper}"


def summarize_sql_query(sql: str) -> str:
    """Return a bounded, literal-free summary of a read-only SQL query."""
    cleaned = _CTRL_RE.sub(" ", sql or "").strip()
    if not cleaned:
        return "sql"
    # Strip string literals so arbitrary search values are not leaked in SQL summaries
    no_strings = re.sub(r"'(?:''|[^'])*'", "''", cleaned)
    found = [name for name, pat in _TABLE_PATTERNS if pat.search(no_strings)]
    if found:
        return f"sql:{','.join(found)}"[:MAX_QUERY_LEN]
    verb = no_strings.split(None, 1)[0].lower()
    if re.fullmatch(r"[a-z]{2,16}", verb):
        return f"sql:{verb}"[:MAX_QUERY_LEN]
    return "sql"


def format_filter_descriptors(
    filters: Optional[Sequence[Any]] = None,
    *,
    subcategory: Optional[str] = None,
    package: Optional[str] = None,
    manufacturer: Optional[str] = None,
    library_type: Optional[str] = None,
    max_price: Optional[float] = None,
) -> list[str]:
    """Build compact, bounded filter descriptors matching the web telemetry schema."""
    out: list[str] = []

    def _add(item: str) -> None:
        cleaned = _clean_text(item, MAX_FILTER_LEN)
        if cleaned and len(out) < MAX_FILTERS:
            out.append(cleaned)

    for f in filters or ():
        if isinstance(f, str):
            _add(f)
            continue
        if isinstance(f, dict):
            attr = str(f.get("attr") or "").strip()
            if not attr:
                continue
            if f.get("covers"):
                lo, hi = f["covers"][0], f["covers"][1]
                _add(f"{attr}:covers:{lo}..{hi}")
            if f.get("within"):
                lo, hi = f["within"][0], f["within"][1]
                _add(f"{attr}:within:{lo}..{hi}")
            if f.get("overlaps"):
                lo, hi = f["overlaps"][0], f["overlaps"][1]
                _add(f"{attr}:overlaps:{lo}..{hi}")
            if f.get("min") is not None:
                _add(f"{attr}:min:{f['min']}")
            if f.get("max") is not None:
                _add(f"{attr}:max:{f['max']}")
            if f.get("eq") is not None:
                _add(f"{attr}:eq:{f['eq']}")
            vals = f.get("in") or f.get("in_values")
            if vals:
                _add(f"{attr}:in:{','.join(str(v) for v in vals)}")
            if f.get("contains"):
                _add(f"{attr}:contains:{f['contains']}")
            continue
        # AttrFilter dataclass instance
        attr = str(getattr(f, "attr", "") or "").strip()
        if not attr:
            continue
        if getattr(f, "covers", None):
            lo, hi = f.covers[0], f.covers[1]
            _add(f"{attr}:covers:{lo}..{hi}")
        if getattr(f, "within", None):
            lo, hi = f.within[0], f.within[1]
            _add(f"{attr}:within:{lo}..{hi}")
        if getattr(f, "overlaps", None):
            lo, hi = f.overlaps[0], f.overlaps[1]
            _add(f"{attr}:overlaps:{lo}..{hi}")
        if getattr(f, "min", None) is not None:
            _add(f"{attr}:min:{f.min}")
        if getattr(f, "max", None) is not None:
            _add(f"{attr}:max:{f.max}")
        if getattr(f, "eq", None) is not None:
            _add(f"{attr}:eq:{f.eq}")
        if getattr(f, "in_values", None):
            _add(f"{attr}:in:{','.join(str(v) for v in f.in_values)}")
        if getattr(f, "contains", None):
            _add(f"{attr}:contains:{f.contains}")

    if subcategory:
        _add(f"subcategory:{subcategory}")
    if package:
        _add(f"pkg:{package}")
    if manufacturer:
        _add(f"mfr:{manufacturer}")
    if library_type and library_type != "all":
        _add(f"library:{library_type}")
    if max_price is not None:
        _add(f"max_price:<={max_price:g}")

    return out


def sanitize_event(
    *,
    event_type: str,
    source: str = "cli",
    category: Optional[str] = None,
    query_text: Optional[str] = None,
    filters: Optional[Sequence[str]] = None,
    preset_id: Optional[str] = None,
    lcsc_code: Optional[str] = None,
    result_count: Optional[int | float] = None,
    duration_ms: Optional[int | float] = None,
    ts: Optional[str] = None,
) -> Optional[dict[str, Any]]:
    """Validate and sanitize a single usage event into the canonical schema."""
    if event_type not in VALID_EVENT_TYPES:
        return None
    resolved_source = source if source in VALID_SOURCES else "cli"
    event: dict[str, Any] = {
        "event_type": event_type,
        "source": resolved_source,
        "ts": ts or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    cat = _clean_text(category, MAX_CATEGORY_LEN)
    if cat:
        event["category"] = cat
    q = _clean_text(query_text, MAX_QUERY_LEN)
    if q:
        event["query_text"] = q
    clean_filters: list[str] = []
    for item in filters or ():
        f = _clean_text(item, MAX_FILTER_LEN)
        if f and len(clean_filters) < MAX_FILTERS:
            clean_filters.append(f)
    if clean_filters:
        event["filters"] = clean_filters
    preset = _clean_text(preset_id, MAX_PRESET_LEN)
    if preset:
        event["preset_id"] = preset
    code = _clean_lcsc(lcsc_code)
    if code:
        event["lcsc_code"] = code
    rc = _clean_non_neg_int(result_count)
    if rc is not None:
        event["result_count"] = rc
    dur = _clean_non_neg_int(duration_ms)
    if dur is not None:
        event["duration_ms"] = dur
    return event


def record_event(
    *,
    event_type: str,
    source: str = "cli",
    category: Optional[str] = None,
    query_text: Optional[str] = None,
    filters: Optional[Sequence[str]] = None,
    preset_id: Optional[str] = None,
    lcsc_code: Optional[str] = None,
    result_count: Optional[int | float] = None,
    duration_ms: Optional[int | float] = None,
    log_path: Optional[Path] = None,
) -> bool:
    """Append one local usage event. Never raises and never makes network calls."""
    if not is_telemetry_enabled():
        return False
    event = sanitize_event(
        event_type=event_type,
        source=source,
        category=category,
        query_text=query_text,
        filters=filters,
        preset_id=preset_id,
        lcsc_code=lcsc_code,
        result_count=result_count,
        duration_ms=duration_ms,
    )
    if event is None:
        return False
    try:
        target = log_path or default_usage_log_path()
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(event, ensure_ascii=False) + "\n")
        return True
    except Exception:
        return False


def _parse_ts(ts_str: Any) -> Optional[datetime]:
    if not isinstance(ts_str, str) or not ts_str:
        return None
    try:
        dt = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def load_events(
    log_path: Optional[Path] = None,
    *,
    days: int = 30,
    now: Optional[datetime] = None,
) -> list[dict[str, Any]]:
    """Read local JSONL events within the last `days` days."""
    target = log_path or default_usage_log_path()
    if not target.exists():
        return []
    window_days = max(1, min(int(days), 3650))
    ref = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    cutoff = ref - timedelta(days=window_days)

    events: list[dict[str, Any]] = []
    try:
        with target.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    raw = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(raw, dict):
                    continue
                if raw.get("event_type") not in VALID_EVENT_TYPES:
                    continue
                dt = _parse_ts(raw.get("ts"))
                if dt is None or dt < cutoff:
                    continue
                events.append(raw)
    except OSError:
        return []
    return events


def aggregate_events(
    events: Sequence[dict[str, Any]],
    *,
    window_days: int = 30,
    top_n: int = 15,
) -> dict[str, Any]:
    """Aggregate usage events into a summary matching the web analytics schema."""
    by_event_type: Counter[str] = Counter()
    by_source: Counter[str] = Counter()
    queries: Counter[str] = Counter()
    categories: Counter[str] = Counter()
    filters_counter: Counter[str] = Counter()
    presets: Counter[str] = Counter()
    parts: Counter[str] = Counter()
    daily: Counter[str] = Counter()
    zero_groups: dict[tuple[Any, ...], dict[str, Any]] = {}

    for ev in events:
        etype = str(ev.get("event_type", ""))
        if etype not in VALID_EVENT_TYPES:
            continue
        by_event_type[etype] += 1
        by_source[str(ev.get("source") or "cli")] += 1

        ts_str = str(ev.get("ts") or "")
        if len(ts_str) >= 10:
            daily[ts_str[:10]] += 1

        q = ev.get("query_text")
        if isinstance(q, str) and q.strip() and etype != "copy_export":
            queries[q.strip().lower()] += 1

        cat = ev.get("category")
        if isinstance(cat, str) and cat.strip():
            categories[cat.strip()] += 1

        ev_filters = ev.get("filters")
        clean_filters: list[str] = []
        if isinstance(ev_filters, list):
            for f in ev_filters:
                if isinstance(f, str) and f.strip():
                    clean_filters.append(f.strip())
                    filters_counter[f.strip()] += 1

        preset = ev.get("preset_id")
        if isinstance(preset, str) and preset.strip():
            presets[preset.strip()] += 1

        code = ev.get("lcsc_code")
        if isinstance(code, str) and code.strip():
            parts[code.strip().upper()] += 1

        rc = ev.get("result_count")
        if etype in ("quick_search", "parametric_search") and rc == 0:
            key = (
                etype,
                cat.strip() if isinstance(cat, str) and cat.strip() else None,
                q.strip().lower() if isinstance(q, str) and q.strip() else None,
                tuple(clean_filters),
            )
            entry = zero_groups.get(key)
            if entry is None:
                entry = {
                    "event_type": etype,
                    "count": 0,
                    "last_seen": ts_str,
                }
                if key[1]:
                    entry["category"] = key[1]
                if key[2]:
                    entry["query_text"] = key[2]
                if clean_filters:
                    entry["filters"] = list(clean_filters)
                zero_groups[key] = entry
            entry["count"] += 1
            if ts_str > entry["last_seen"]:
                entry["last_seen"] = ts_str

    def _top(counter: Counter[str]) -> list[dict[str, Any]]:
        return [{"value": k, "count": v} for k, v in counter.most_common(top_n)]

    zero_list = sorted(
        zero_groups.values(),
        key=lambda item: (-item["count"], item["last_seen"]),
    )[:top_n]

    return {
        "total_events": sum(by_event_type.values()),
        "window_days": window_days,
        "by_source": dict(sorted(by_source.items())),
        "by_event_type": dict(sorted(by_event_type.items())),
        "top_queries": _top(queries),
        "top_categories": _top(categories),
        "top_filters": _top(filters_counter),
        "top_presets": _top(presets),
        "top_parts": _top(parts),
        "zero_result_searches": zero_list,
        "daily_counts": [{"date": d, "count": c} for d, c in sorted(daily.items())],
    }


def summarize_usage(
    log_path: Optional[Path] = None,
    *,
    days: int = 30,
    now: Optional[datetime] = None,
) -> dict[str, Any]:
    """Load and aggregate local usage events."""
    target = log_path or default_usage_log_path()
    window_days = max(1, min(int(days), 3650))
    events = load_events(target, days=window_days, now=now)
    summary = aggregate_events(events, window_days=window_days)
    summary["log_path"] = str(target)
    summary["telemetry_enabled"] = is_telemetry_enabled()
    return summary


def clear_usage_log(log_path: Optional[Path] = None) -> bool:
    """Remove the local usage log file if it exists."""
    target = log_path or default_usage_log_path()
    try:
        if target.exists():
            target.unlink()
            return True
    except OSError:
        return False
    return False
