import io
import math
from datetime import date, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import option_selling as study
from engine.lake import Lake


def bs(F, K, var, call):
    """Black's price with total variance var (no discounting)."""
    if var <= 0:
        return max(F - K, 0.0) if call else max(K - F, 0.0)
    sd = math.sqrt(var)
    d1 = (math.log(F / K) + var / 2) / sd
    N = lambda x: 0.5 * (1 + math.erf(x / math.sqrt(2)))
    c = F * N(d1) - K * N(d1 - sd)
    return c if call else c - (F - K)


def made_up(seed=1):
    rng = np.random.default_rng(seed)
    days, d = [], date(2014, 12, 29)
    while d < date(2018, 6, 1):
        if d.weekday() < 5:
            days.append(d)
        d += timedelta(days=1)
    thursdays = [x for x in days if x.weekday() == 3]
    monthly = {max(x for x in thursdays if (x.year, x.month) == ym) for ym in {(x.year, x.month) for x in thursdays}}
    vol = 0.01
    price, rows = 10000.0, []
    for i, day in enumerate(days):
        price *= math.exp(vol * rng.standard_normal())
        o, c = price * (1 + 0.001 * rng.standard_normal()), price
        h, l = max(o, c) * 1.0005, min(o, c) * 0.9995
        for e in sorted(x for x in monthly if x >= day)[:2]:
            rows.append({"session_date": day, "instrument": "future", "symbol": "NIFTY", "expiry": e,
                         "option_type": "", "strike": None, "open": o, "high": h, "low": l, "close": c,
                         "settle": c, "volume": 100.0, "open_interest": 1000.0, "change_in_oi": 0.0})
        for e in sorted(set([x for x in thursdays if x >= day][:2]) | set(sorted(x for x in monthly if x >= day)[:2])):
            left = days.index(e) - i
            for k in range(-20, 21):
                K = round(price / 100) * 100.0 + 100 * k
                for right in ("CE", "PE"):
                    p = max(bs(price, K, 1.2 * vol ** 2 * left, right == "CE"), 0.05)
                    rows.append({"session_date": day, "instrument": "option", "symbol": "NIFTY", "expiry": e,
                                 "option_type": right, "strike": K, "open": p, "high": p, "low": p, "close": p,
                                 "settle": p, "volume": 10.0,
                                 "open_interest": float(rng.integers(100, 5000)), "change_in_oi": 0.0})
    return rows


def store(tmp_path, rows) -> Lake:
    lake = Lake(str(tmp_path))
    for year in range(2014, 2025):
        part = [r for r in rows if r["session_date"].year == year] or [rows[0] | {"session_date": date(2000, 1, 1)}]
        sink = io.BytesIO()
        pq.write_table(pa.Table.from_pylist(part), sink)
        lake.store.put(f"nse/fo_index/year={year}/data.parquet", sink.getvalue())
    return lake


def test_final_price_and_payoff():
    # settle prices are ignored: they are not intrinsic values in NSE's files
    chain = {9900.0: {"C": (150.0, 999.0, 1), "P": (0.05, 1.0, 1)}, 10100.0: {"C": (0.05, 7.0, 1), "P": (50.0, 0.0, 1)},
             10200.0: {"C": (0.05, 3.0, 0), "P": (150.0, 0.0, 1)}}
    assert study.final_price(chain) == pytest.approx(10050.0)
    entry = {9800.0: {"C": (260.0, 0, 1), "P": (10.0, 0, 1)}, 10000.0: {"C": (100.0, 0, 1), "P": (100.0, 0, 1)},
             10200.0: {"C": (20.0, 0, 1), "P": (220.0, 0, 1)}, 10400.0: {"C": (5.0, 0, 1), "P": (405.0, 0, 1)},
             9600.0: {"C": (402.0, 0, 1), "P": (2.0, 0, 1)}}
    F, straddle = study.forward(entry)
    assert (F, straddle) == (10000.0, 200.0)
    t = study.trade(entry, F, (200 / 10000) ** 2, 1.0, "condor", final=10300.0)
    # short 10200 call and 9800 put, long 10400 call and 9600 put: credit 20 + 10 - 5 - 2 = 23, call loses 100
    assert t["gross"] == pytest.approx(23 - 100)
    assert t["margin"] == 200.0 and t["long_itm"] == 0.0
    s = study.trade(entry, F, (200 / 10000) ** 2, 1.0, "strangle", final=10300.0)
    assert s["gross"] == pytest.approx(30 - 100)


def test_untraded_strikes_are_not_used():
    entry = {10000.0: {"C": (100.0, 0, 1), "P": (100.0, 0, 1)}, 10200.0: {"C": (20.0, 0, 0), "P": (220.0, 0, 1)},
             10300.0: {"C": (9.0, 0, 3), "P": (310.0, 0, 1)}, 9800.0: {"C": (260.0, 0, 1), "P": (10.0, 0, 1)}}
    assert study.pick(entry, "C", 10200.0, above=10000.0)[0] == 10300.0


def test_holm():
    assert study.holm([0.01, 0.04, 0.03]) == pytest.approx([0.03, 0.06, 0.06])


def test_whole_run_on_made_up_data(tmp_path):
    lake = store(tmp_path, made_up())
    out = study.run(lake, "run")
    sh = out["shape"]["NIFTY"]
    assert sh["weekly"]["usable"] > 50 and sh["monthly"]["usable"] > 10
    # implied carries a 20% premium over the true variance, so the filter is on most of the time
    assert sh["weekly"]["filter_on_share"] > 0.5
    assert len(out["combinations"]) == 96
    nifty = [c for c in out["combinations"] if c["combo"].startswith("NIFTY weekly strangle, short strikes 1 ")]
    assert nifty and nifty[0]["metrics"]["total_trades"] > 0


def test_nothing_after_the_cut_is_read(tmp_path):
    rows = made_up()
    late = rows[-1] | {"session_date": date(2024, 11, 20), "expiry": date(2024, 11, 21)}
    t = pa.Table.from_pylist([late])
    sink = io.BytesIO()
    pq.write_table(t, sink)
    assert study.read_year(sink.getvalue(), "NIFTY").num_rows == 0
