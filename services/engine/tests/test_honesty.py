"""The honesty pack: fill convention stress, era split with a random rule, month stability, expiry eras."""
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pytest

from engine.backtest import BacktestError, Bars, Execution, simulate
from engine.expiry import expiry_dates, index_of, session_flags, span_audit
from engine.honesty import era_split, fill_stress, honesty_pack, month_stability
from engine.trades import Trade

EX = Execution(point_value=1, contracts=1, cost_per_contract=0, slippage_points=0, intrabar="stop_first", capital=10_000)


def make(days: list[date], rows_per_day: list[list[tuple]]) -> Bars:
    ts, sess, o, h, l, c = [], [], [], [], [], []
    for i, (d, rows) in enumerate(zip(days, rows_per_day)):
        for m, (op, hi, lo, cl) in enumerate(rows):
            ts.append(int(datetime(d.year, d.month, d.day, 4, m * 5, tzinfo=timezone.utc).timestamp() * 1e6))
            sess.append(i); o.append(op); h.append(hi); l.append(lo); c.append(cl)
    f = lambda x: np.asarray(x, dtype=np.float64)
    return Bars(np.asarray(ts, dtype=np.int64), np.asarray(sess, dtype=np.int32), list(days), f(o), f(h), f(l), f(c))


def weekdays(start: date, n: int) -> list[date]:
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


SLOT = {"entry_time": "04:00", "tz": "UTC", "hold_bars": 3, "direction": "long",
        "stop_type": "points", "stop_value": 2, "target_type": "none", "target_value": 0, "intraday": True}


def run(b, p=SLOT, **kw):
    first, last = b.session_bounds()
    tr, _, _ = simulate("time_slot", p, b, EX, first, last, {}, **kw)
    return [d for _, d in tr]


# ------------------------------------------------------------------ fill convention
def test_stop_touched_inside_a_bar_fills_at_next_open():
    # Entry at 100, stop at 98. Bar 1 opens 99 and trades down to 97, bar 2 opens at 96.
    b = make([date(2024, 1, 2)], [[(100, 100.5, 99.5, 99), (99, 99, 97, 97.5), (96, 96.5, 95, 96), (96, 97, 95, 96), (96, 96, 96, 96)]])
    normal, late = run(b), run(b, stop_fill="next_open")
    assert normal[0]["exit"] == 98 and normal[0]["reason"] == "stop"
    assert late[0]["exit"] == 96 and late[0]["reason"] == "stop"
    assert late[0]["exit_ts"] > normal[0]["exit_ts"]


def test_gap_through_stop_is_the_same_under_both_rules():
    b = make([date(2024, 1, 2)], [[(100, 100.5, 99.5, 99.5), (95, 95.5, 94, 95), (95, 95, 95, 95), (95, 95, 95, 95)]])
    assert run(b)[0]["exit"] == run(b, stop_fill="next_open")[0]["exit"] == 95


def test_stop_in_last_bar_of_session_fills_at_its_close_not_overnight():
    p = dict(SLOT, hold_bars=10)
    b = make([date(2024, 1, 2), date(2024, 1, 3)],
             [[(100, 100.5, 99.5, 100), (100, 100, 97, 97.5)], [(80, 80, 80, 80), (80, 80, 80, 80)]])
    late = run(b, p, stop_fill="next_open")
    assert late[0]["exit"] == 97.5 and late[0]["session"] == "2024-01-02"


def test_unknown_stop_fill_is_refused():
    b = make([date(2024, 1, 2)], [[(100, 101, 99, 100)] * 4])
    with pytest.raises(BacktestError):
        run(b, stop_fill="later")


def test_fill_stress_reports_both_and_the_change():
    b = make([date(2024, 1, 2)], [[(100, 100.5, 99.5, 99), (99, 99, 97, 97.5), (96, 96.5, 95, 96), (96, 97, 95, 96), (96, 96, 96, 96)]])
    r = fill_stress("time_slot", SLOT, b, EX)
    assert r["stop_exits"] == 1
    assert r["trigger_fill"]["return_pct"] == pytest.approx(-0.02)
    assert r["next_open_fill"]["return_pct"] == pytest.approx(-0.04)
    assert r["return_change_pct"] == pytest.approx(-0.02)
    assert set(r["trigger_fill"]) >= {"total_trades", "win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct", "trades_per_day"}


# ------------------------------------------------------------------ era split
def noise_days(n: int, seed: int, jump: float = 0.0) -> Bars:
    """Random walk sessions of 12 bars. jump: a rise inside the bar that opens at 04:05 (the second bar), every day."""
    rng = np.random.default_rng(seed)
    days = weekdays(date(2023, 1, 2), n)
    rows, px = [], 1000.0
    for _ in days:
        r = []
        for m in range(12):
            op = px
            cl = op + rng.normal(0, 2) + (jump if m == 1 else 0)
            r.append((op, max(op, cl) + 0.5, min(op, cl) - 0.5, cl))
            px = cl
        rows.append(r)
    return make(days, rows)


EDGE = {"entry_time": "04:05", "tz": "UTC", "hold_bars": 1, "direction": "long",
        "stop_type": "none", "stop_value": 0, "target_type": "none", "target_value": 0, "intraday": True}


def test_a_real_edge_beats_the_random_rule_in_confirmation():
    b = noise_days(200, 1, jump=3.0)
    r = era_split("time_slot", EDGE, b, EX, b.session_date[120], runs=200, seed=3)
    dev, conf = r["eras"]
    assert dev["sessions"] == 120 and conf["sessions"] == 80
    assert dev["metrics"]["total_trades"] == 120 and conf["metrics"]["total_trades"] == 80
    assert conf["t_stat"] > conf["random"]["t_95th"]
    assert r["status"] == "pass"


def test_noise_does_not_pass_and_runs_repeat_with_the_seed():
    b = noise_days(200, 2)
    r1 = era_split("time_slot", EDGE, b, EX, b.session_date[120], runs=100, seed=5)
    r2 = era_split("time_slot", EDGE, b, EX, b.session_date[120], runs=100, seed=5)
    assert r1 == r2
    assert r1["status"] in ("fail", "not_measured") or r1["eras"][1]["random"]["p_value"] >= 0.01


def test_an_edge_only_in_development_fails():
    early, late = noise_days(120, 4, jump=3.0), noise_days(80, 5)
    days = weekdays(date(2023, 1, 2), 200)
    rows = []
    for bb in (early, late):
        for s in range(len(bb.session_date)):
            idx = np.flatnonzero(bb.session == s)
            rows.append([(bb.o[i], bb.h[i], bb.l[i], bb.c[i]) for i in idx])
    b = make(days, rows)
    r = era_split("time_slot", EDGE, b, EX, b.session_date[120], runs=100)
    assert r["eras"][0]["t_stat"] > 3
    assert r["status"] == "fail"


def test_confirm_start_must_be_inside_the_days():
    b = noise_days(40, 1)
    with pytest.raises(BacktestError):
        era_split("time_slot", EDGE, b, EX, b.session_date[0])
    with pytest.raises(BacktestError):
        era_split("time_slot", EDGE, b, EX, b.session_date[-1] + timedelta(days=5))


# ------------------------------------------------------------------ month by month
def test_month_stability_counts_months_and_losing_runs():
    t = lambda d, p: Trade(day=d, ts=d.isoformat(), pnl=p)
    trades = [t(date(2024, 1, 5), 10), t(date(2024, 1, 9), -4), t(date(2024, 2, 1), -3), t(date(2024, 3, 4), -1),
              t(date(2024, 5, 2), -2)]
    r = month_stability(trades, date(2024, 1, 1), date(2024, 5, 31))
    assert [m["month"] for m in r["months"]] == ["2024-01", "2024-02", "2024-03", "2024-04", "2024-05"]
    assert r["months"][0] == {"month": "2024-01", "trades": 2, "pnl": 6.0, "win_rate": 50.0}
    assert r["months"][3]["trades"] == 0
    assert r["months_traded"] == 4
    assert r["positive_months_pct"] == 25.0
    assert r["longest_losing_run_months"] == 2     # Feb and Mar; the empty April breaks the run


# ------------------------------------------------------------------ the pack
def test_pack_never_reads_the_held_back_days():
    b = noise_days(160, 7, jump=1.0)
    is_end = b.session_date[119]
    wild = Bars(b.ts, b.session, b.session_date, b.o.copy(), b.h.copy(), b.l.copy(), b.c.copy())
    after = b.session >= 120
    for a in (wild.o, wild.h, wild.l, wild.c):
        a[after] *= 3
    r1 = honesty_pack("time_slot", EDGE, b, EX, is_end, b.session_date[80], runs=50)
    r2 = honesty_pack("time_slot", EDGE, wild, EX, is_end, b.session_date[80], runs=50)
    assert r1 == r2
    assert r1["in_sample"]["last"] == is_end.isoformat() and r1["held_back_read"] is False
    assert r1["expiry_audit"] is None


def test_pack_takes_one_version_only():
    b = noise_days(40, 1)
    with pytest.raises(BacktestError):
        honesty_pack("time_slot", dict(EDGE, hold_bars=[1, 2]), b, EX, b.session_date[-1], b.session_date[20])


def test_pack_audits_expiry_eras_for_nifty():
    b = noise_days(40, 1)
    r = honesty_pack("time_slot", EDGE, b, EX, b.session_date[-1], b.session_date[20], symbol="NIFTY", runs=20)
    assert r["expiry_audit"]["index"] == "NIFTY" and r["expiry_audit"]["status"] == "pass"


# ------------------------------------------------------------------ expiry eras
def test_index_names():
    assert index_of("NIFTY") == index_of("niftyfut") == index_of("NIFTY_FUT") == index_of("NIFTY50") == "NIFTY"
    assert index_of("SENSEX") == index_of("SENSEXFUT") == "SENSEX"
    assert index_of("BANKNIFTY") is None and index_of("SENSEX50") is None and index_of("MNQ") is None


def test_span_across_the_2025_change_is_mixed_and_a_weekday_is_refused():
    r = span_audit("NIFTY", date(2025, 6, 1), date(2025, 10, 31))
    assert r["mixed_weekdays"] and r["status"] == "warn"
    assert [e["weekly_expiry"] for e in r["eras"]] == ["thursday", "tuesday"]
    r = span_audit("NIFTY", date(2025, 6, 1), date(2025, 10, 31), weekday="thursday")
    assert r["status"] == "refused"
    assert span_audit("NIFTY", date(2021, 1, 1), date(2023, 12, 31), weekday="thursday")["status"] == "pass"
    assert span_audit("NIFTY", date(2021, 1, 1), date(2023, 12, 31), weekday="tuesday")["status"] == "refused"


def test_sensex_eras_and_uncovered_days():
    r = span_audit("SENSEX", date(2023, 1, 2), date(2026, 3, 31))
    assert [e["weekly_expiry"] for e in r["eras"]] == ["friday", "tuesday", "thursday"]
    assert r["not_covered"] == [{"first": "2023-01-02", "last": "2023-05-14"}]


def test_expiry_dates_move_to_the_session_before_a_missing_day():
    days = weekdays(date(2025, 8, 18), 15)               # 18 Aug to 5 Sep 2025
    days.remove(date(2025, 8, 28))                       # a Thursday missing from the data
    ex = expiry_dates("NIFTY", days)
    assert ex["weekly"] == [date(2025, 8, 21), date(2025, 8, 27), date(2025, 9, 2)]
    assert ex["moved"] == [{"nominal": "2025-08-28", "session": "2025-08-27"}]
    assert date(2025, 8, 27) in ex["monthly"]            # last Thursday of August, moved
    flags = {f["session"]: f for f in session_flags("NIFTY", days)}
    assert flags["2025-09-01"]["day_before_expiry"] and flags["2025-09-02"]["era"] == "nifty_tuesday"


def test_unknown_index_is_refused():
    with pytest.raises(ValueError):
        span_audit("BANKNIFTY", date(2024, 1, 1), date(2024, 2, 1))


def test_a_position_held_across_confirm_start_is_split_there():
    # Overnight trades of 15 bars (more than a session), so some cross the cut between eras.
    b = noise_days(60, 9, jump=1.0)
    p = dict(EDGE, hold_bars=15, intraday=False)
    first, last = b.session_bounds()
    full = [t.pnl for t, _ in simulate("time_slot", p, b, EX, first, last, {})[0]]
    cut = b.session_date[30]
    r = era_split("time_slot", p, b, EX, cut, runs=20)
    dev, conf = r["eras"]
    assert dev["last"] < cut.isoformat() <= conf["first"]
    assert dev["metrics"]["net_pnl"] + conf["metrics"]["net_pnl"] == pytest.approx(sum(full))
    # the crossing trade adds a part to each era
    assert dev["metrics"]["total_trades"] + conf["metrics"]["total_trades"] == len(full) + 1


def test_random_rule_exits_at_the_open_like_a_time_exit():
    # Prices rise only inside bars and every bar opens at the last close: an exit at the next open earns one bar,
    # an exit at that bar's close two. The random rule must earn what the real rule's fill would.
    days = weekdays(date(2023, 1, 2), 80)
    rng = np.random.default_rng(0)
    rows, px = [], 100.0
    for _ in days:
        r = []
        for m in range(12):
            op = px
            cl = op + 1 + rng.normal(0, 0.01)
            r.append((op, cl + 0.01, op - 0.01, cl))
            px = cl
        rows.append(r)
    b = make(days, rows)
    r = era_split("time_slot", EDGE, b, EX, b.session_date[40], runs=50)
    conf = r["eras"][1]
    assert conf["metrics"]["net_pnl"] == pytest.approx(40, rel=0.02)          # one bar of +1 per trade
    assert conf["random"]["t_median"] == pytest.approx(conf["t_stat"], rel=0.5)


def test_an_expiry_on_the_last_day_asked_about_is_moved_back():
    days = [date(2025, 8, 25), date(2025, 8, 26), date(2025, 8, 27)]
    ex = expiry_dates("NIFTY", days, last=date(2025, 8, 28))
    assert ex["weekly"] == [date(2025, 8, 27)] and ex["monthly"] == [date(2025, 8, 27)]
    assert expiry_dates("NIFTY", days)["weekly"] == []


def test_other_nifty_indices_are_not_nifty():
    assert index_of("NIFTYIT") is None and index_of("NIFTYINFRA") is None and index_of("SENSEXI2") is None
    assert index_of("NIFTY_FUT_2025-01-30") == "NIFTY" and index_of("NIFTY-I") == "NIFTY"


def test_carried_part_and_its_random_counterpart_pay_the_same_costs():
    # A flat market with a commission: every real trade, carried or not, loses exactly what its counterpart does.
    days = weekdays(date(2023, 1, 2), 60)
    b = make(days, [[(100, 100, 100, 100)] * 12 for _ in days])
    ex = Execution(point_value=1, contracts=1, cost_per_contract=2, slippage_points=0, intrabar="stop_first", capital=10_000)
    p = dict(EDGE, hold_bars=15, intraday=False)
    r = era_split("time_slot", p, b, ex, b.session_date[30], runs=20)
    for era in r["eras"]:
        trades = era["metrics"]["total_trades"]
        assert trades > 0
        assert era["metrics"]["net_pnl"] == pytest.approx(-2 * trades + (2 if era["era"] == "confirmation" else 0))


def test_random_runs_with_no_spread_still_count():
    # Prices move only in the bar the rule trades; a random run that never hits it makes 0 on every trade.
    days = weekdays(date(2023, 1, 2), 26)
    rng = np.random.default_rng(1)
    rows = []
    for _ in days:
        r, px = [], 100.0
        for m in range(12):
            cl = px + (1 + rng.normal(0, 0.1) if m == 1 else 0)
            r.append((px, max(px, cl), min(px, cl), cl))
            px = cl
        rows.append(r)
    b = make(days, rows)
    r = era_split("time_slot", EDGE, b, EX, b.session_date[23], runs=50)
    rnd = r["eras"][1]["random"]
    assert rnd["runs"] == 50 and rnd["no_spread_runs"] > 0
