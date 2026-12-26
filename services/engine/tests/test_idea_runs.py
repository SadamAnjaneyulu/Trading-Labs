"""The Actions runner on a small local lake: an option buy and an index template, held back days left shut."""
import io
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa
import pyarrow.parquet as pq

from engine.idea_runs import run
from engine.lake import BARS_SCHEMA, OPTIONS_SCHEMA, Lake

DAYS = [date(2024, 11, 13), date(2024, 11, 14), date(2024, 11, 18), date(2024, 11, 19)]


def minute_rows(day, prices):
    start = datetime(day.year, day.month, day.day, 3, 45, tzinfo=timezone.utc)
    return [(start + timedelta(minutes=i), day, *p) for i, p in enumerate(prices)]


def index_day(base):
    """Range base-1..base+2 in the first 5 minutes, a close above it at minute 9, then flat to the close."""
    first = [(base, base + 1, base - 1, base), (base, base + 2, base, base + 1)] + [(base + 1, base + 1, base, base + 1)] * 3
    rise = [(base + 1, base + 3, base + 1, base + 2)] * 4 + [(base + 2, base + 3, base + 2, base + 3)]
    return first + rise + [(base + 3, base + 3, base + 3, base + 3)] * 365


def build(tmp_path):
    lake = Lake(str(tmp_path))
    rows = []
    for i, d in enumerate(DAYS):
        rows += minute_rows(d, index_day(100 + 5 * i))
    ts, sd, o, h, l, c = zip(*rows)
    t = pa.table({"ts": list(ts), "session_date": list(sd), "open": list(o), "high": list(h), "low": list(l), "close": list(c),
                  "volume": [1.0] * len(ts), "open_interest": [None] * len(ts)}, schema=BARS_SCHEMA)
    lake.write_bars(t, "nse", "NIFTY", "1m")
    for d in DAYS:
        start = datetime(d.year, d.month, d.day, 3, 45, tzinfo=timezone.utc)
        n = 375
        o = pa.table({
            "ts": [start + timedelta(minutes=m) for m in range(n)] * 2, "expiry": [d] * (2 * n), "strike": [103.0] * (2 * n),
            "right": pa.array(["C"] * n + ["P"] * n).dictionary_encode().cast(pa.dictionary(pa.int8(), pa.string())),
            "open": [10.0] * (2 * n), "high": [10.0] * (2 * n), "low": [10.0] * (2 * n), "close": [10.0] * (2 * n),
            "volume": [1.0] * (2 * n), "open_interest": [1.0] * (2 * n), "iv": [None] * (2 * n), "underlying_price": [None] * (2 * n),
        }, schema=OPTIONS_SCHEMA)
        buf = io.BytesIO()
        pq.write_table(o, buf)
        lake.store.put(f"options/market=nse/underlying=NIFTY/expiry={d.isoformat()}/data.parquet", buf.getvalue())
    return lake


def test_both_kinds_leave_the_held_back_days_shut(tmp_path):
    lake = build(tmp_path)
    spec = {"jobs": [
        {"name": "option", "kind": "option_orb", "rule": {"held_back_from": "2024-11-18", "slippage_points": 0}},
        {"name": "index", "kind": "index", "market": "nse", "symbol": "NIFTY", "minutes": 5, "template": "opening_range_breakout",
         "params": {"range_bars": 1, "direction": "both", "stop_type": "range", "stop_value": 0, "target_type": "r", "target_value": 1.5,
                    "intraday": True, "gap_filter": "with_gap"},
         "execution": {"point_value": 65, "cost_per_contract": 0, "slippage_points": 0}, "held_back_from": "2024-11-18"},
    ]}
    out = run(lake, spec)["jobs"]
    assert all(j["ok"] for j in out), out
    opt, idx = out
    assert opt["built_on"]["sessions"] == 2 and opt["held_back"] == {"read": False}
    # A flat premium: each trade loses only the charges.
    assert opt["built_on"]["metrics"]["total_trades"] == 2 and opt["built_on"]["metrics"]["win_rate"] == 0
    assert idx["built_on"]["last"] == "2024-11-14" and idx["held_back"] == {"read": False}
    # Only the second day opens above the first day's close, so only it can trade with the gap.
    assert idx["built_on"]["metrics"]["total_trades"] == 1
