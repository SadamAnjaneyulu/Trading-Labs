import numpy as np
import pytest

from engine.backtest import Bars, BacktestError, Execution, expand_grid, signals, simulate

EX = Execution(point_value=1, contracts=1, cost_per_contract=0, slippage_points=0, intrabar="stop_first", capital=1000)
P = {"length": 4, "mult": 2.0, "direction": "both", "stop_type": "points", "stop_value": 50.0,
     "target_type": "mid", "target_value": 0.0, "intraday": True}
# Four quiet bars: average 1000, sd 10, so the bands are 980 and 1020.
QUIET = [(1000, 1010, 990, 990), (990, 1010, 990, 1010), (1010, 1010, 990, 990), (990, 1010, 990, 1010)]


def bars(rows):
    o, h, l, c = (np.array(x, dtype=float) for x in zip(*(QUIET + rows)))
    n = len(c)
    return Bars(np.arange(n, dtype=np.int64) * 300_000_000, np.zeros(n, dtype=np.int32), [__import__("datetime").date(2024, 1, 1)], o, h, l, c)


def run(rows, **over):
    b = bars(rows)
    first, last = b.session_bounds()
    trades, reasons, _ = simulate("band_fade", {**P, **over}, b, EX, first, last)
    return [t[1] for t in trades], reasons


def test_short_fills_at_the_upper_band_and_takes_profit_at_the_average():
    t, _ = run([(1000, 1025, 999, 1018), (1018, 1019, 995, 996)])
    assert (t[0]["side"], t[0]["entry"], t[0]["exit"], t[0]["reason"]) == ("short", 1020, 1000, "target")


def test_long_stop_is_50_points_beyond_the_lower_band():
    t, _ = run([(1000, 1001, 975, 978), (978, 979, 900, 905)])
    assert (t[0]["side"], t[0]["entry"], t[0]["exit"], t[0]["reason"]) == ("long", 980, 930, "stop")


def test_target_on_the_entry_bar_counts_only_if_it_closed_there():
    # The low of 995 may have come before the touch of 1020.
    t, _ = run([(1000, 1025, 995, 1018), (1018, 1019, 1015, 1016)])
    assert t[0]["reason"] == "session_end"
    t, _ = run([(1010, 1025, 995, 996), (996, 997, 995, 996)])
    assert (t[0]["reason"], t[0]["exit"]) == ("target", 1000)


def test_levels_use_only_the_bars_before():
    a = bars([(1000, 1025, 999, 1018), (1018, 1019, 995, 996)])
    b = bars([(1000, 1025, 999, 2000), (1018, 1019, 995, 996)])
    first, last = a.session_bounds()
    assert signals("band_fade", P, a, first, last)[0][4] == signals("band_fade", P, b, first, last)[0][4] == -1


def test_no_order_past_the_stop_or_through_both_bands():
    assert run([(1090, 1095, 1085, 1090)])[0] == []
    assert run([(1000, 1030, 970, 1000)])[0] == []


def test_mid_target_is_only_for_bands():
    assert expand_grid("band_fade", P)
    with pytest.raises(BacktestError):
        expand_grid("ma_cross", {"fast": 2, "slow": 5, "direction": "both", "stop_type": "none", "stop_value": 0,
                                 "target_type": "mid", "target_value": 0, "intraday": False})


def test_the_gated_checks_run_it_and_find_no_look_ahead():
    from datetime import date, timedelta

    from engine.checks import run_checks

    rng = np.random.default_rng(1)
    sessions, per = 90, 75
    n = sessions * per
    c = 1000 + np.cumsum(rng.normal(0, 3, n))
    o = np.r_[c[0], c[:-1]]
    h, l = np.maximum(o, c) + rng.uniform(0, 3, n), np.minimum(o, c) - rng.uniform(0, 3, n)
    days = [date(2024, 1, 1) + timedelta(days=i) for i in range(sessions)]
    ts = np.arange(n, dtype=np.int64) * 300_000_000 + np.repeat(np.arange(sessions), per) * 86_400_000_000
    b = Bars(ts, np.repeat(np.arange(sessions, dtype=np.int32), per), days, o, h, l, c)
    r = run_checks("band_fade", {**P, "length": 20, "stop_value": 15.0}, b, EX, days[59],
                   rule=[{"metric": "return_pct", "op": ">", "value": -1e9}], limits={}, go_past=["backtest"])
    by_key = {s["key"]: s["status"] for s in r["steps"]}
    assert by_key["lookahead"] == "pass"
    assert r["report"]["metrics"]["total_trades"] > 20
