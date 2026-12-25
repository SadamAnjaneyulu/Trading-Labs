"""The gated tests: in order, stopping at the first fail, held back days opened only on a clean pass."""
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pytest

from engine.backtest import BacktestError, Bars, run_backtest
from engine.checks import STEPS, _by_hour, _exam, _head, _shuffled_dates, _trades, _without_best_days, Sessions, plan_window, run_checks, run_code_checks, run_code_exam, run_exam
from engine.trades import Trade
from test_golden import EX, random_walk

PARAMS = {"fast": 5, "slow": 20, "direction": "both", "stop_type": "none", "stop_value": 0, "target_type": "none",
          "target_value": 0, "intraday": True}
RULE = [{"metric": "return_pct", "op": ">", "value": 0}, {"metric": "profit_factor", "op": ">", "value": 1}]
NO_LIMITS = {"dsr": None, "pbo": None, "wfe": None, "null": None, "top5": None}
ANYTHING = [{"metric": "total_trades", "op": ">=", "value": 0}]


def bars():
    return random_walk(4, sessions=80, per=20)


def states(r):
    return [s["status"] for s in r["steps"]]


def run(b, rule=RULE, limits=NO_LIMITS, params=PARAMS, ex=EX, **kw):
    return run_checks("ma_cross", params, b, ex, b.session_date[59], rule=rule, limits=limits, **kw)


def test_a_failed_backtest_runs_nothing_after_it_and_keeps_the_held_back_days_closed():
    b = bars()
    r = run(b, rule=[{"metric": "return_pct", "op": ">", "value": 1e9}])
    assert [s["key"] for s in r["steps"]] == list(STEPS)
    assert states(r) == ["fail"] + ["not_run"] * 5
    assert r["opened_held_back"] is False and "metrics" not in r["steps"][-1]
    # The report is still complete: every metric, deflated Sharpe and regimes.
    assert r["report"]["metrics"]["total_trades"] > 0 and r["report"]["dsr"] is not None and r["report"]["regimes"]["rows"]


def test_all_steps_passing_opens_the_held_back_days():
    b = bars()
    r = run(b, rule=ANYTHING)
    assert states(r) == ["pass"] * 6, r["steps"]
    assert r["opened_held_back"] is True and r["steps"][-1]["metrics"]["total_trades"] > 0


def test_in_sample_numbers_do_not_change_with_the_held_back_bars():
    b = bars()
    a = run(b, rule=ANYTHING)
    moved = b.__class__(b.ts, b.session, b.session_date, *(np.where(b.session >= 60, x * 1.5, x) for x in (b.o, b.h, b.l, b.c)))
    c = run(moved, rule=ANYTHING)
    assert a["report"] == c["report"] and a["steps"][:5] == c["steps"][:5]


def test_the_report_matches_a_plain_backtest_of_the_same_days():
    b = bars()
    plain = run_backtest("ma_cross", PARAMS, _head(b, 60), EX)["rows"][0]["metrics"]
    assert run(b)["report"]["metrics"] == {k: plain[k] for k in run(b)["report"]["metrics"]}


def test_an_unmet_limit_stops_before_walk_forward():
    r = run(bars(), rule=ANYTHING, limits=NO_LIMITS | {"dsr": 1.01})
    assert states(r) == ["pass", "pass", "fail", "not_run", "not_run", "not_run"]


def test_a_grid_reports_overfitting_and_counts_every_version_as_a_try():
    b = bars()
    r = run(b, rule=ANYTHING, params=PARAMS | {"fast": [3, 5, 8]}, limits=NO_LIMITS | {"pbo": 1.0, "null": 0}, prior_trials=7)
    assert r["combinations"] == 3 and r["report"]["n_trials"] == 10 and 0 <= r["report"]["pbo"] <= 1
    assert {c["name"] for c in r["steps"][2]["checks"]} == {"dsr", "pbo", "top5", "null"}
    assert r["steps"][2]["status"] == "pass"


def test_one_version_has_no_overfitting_probability_and_says_why():
    r = run(bars(), rule=ANYTHING)
    assert r["report"]["pbo"] is None and "one version" in r["report"]["pbo_note"]
    assert "pbo" not in {c["name"] for c in r["steps"][2]["checks"]}


def test_a_limit_that_cannot_be_measured_keeps_the_held_back_days_closed():
    b = bars()
    # Two versions but 25 in sample sessions: too few to measure overfitting.
    r = run_checks("ma_cross", PARAMS | {"fast": [3, 5]}, b, EX, b.session_date[24], rule=ANYTHING,
                   limits=NO_LIMITS | {"pbo": 0.2})
    assert states(r)[2] == "not_measured" and states(r)[3] == "pass" and states(r)[5] == "not_run"
    assert r["opened_held_back"] is False


def test_doubled_costs_are_judged_by_the_same_rule():
    b, ex = bars(), replace(EX, cost_per_contract=3)
    net = run(b, rule=ANYTHING, ex=ex)["report"]["metrics"]["return_pct"]
    # The plain backtest meets this exactly; with costs doubled it makes less.
    r = run(b, rule=[{"metric": "return_pct", "op": ">=", "value": net}], ex=ex)
    assert states(r)[0] == "pass" and states(r)[4] == "fail" and states(r)[5] == "not_run"


def test_look_ahead_is_caught(monkeypatch):
    import engine.backtest as bt
    real = bt.signals

    def peeking(template, p, b, first, last, cache=None):
        entry, exit_, stop = real(template, p, b, first, last, cache)
        # Trade only when the very last close of the data is above the first: it changes when later bars are cut.
        return entry * (1 if b.c[-1] > b.c[0] else -1), exit_, stop

    monkeypatch.setattr(bt, "signals", peeking)
    b = next(x for x in (random_walk(s, sessions=80, per=20) for s in range(40))
             if len({bool(x.c[n - 1] > x.c[0]) for n in (400, 800, 1200)}) > 1)
    r = run(b, rule=ANYTHING)
    assert states(r)[:3] == ["pass", "fail", "not_run"]
    assert r["steps"][1]["checks"][0]["value"] > 0


def test_no_rule_and_bad_split_are_refused():
    b = bars()
    with pytest.raises(BacktestError):
        run(b, rule=[])
    with pytest.raises(BacktestError):
        run_checks("ma_cross", PARAMS, b, EX, b.session_date[-1], rule=RULE, limits=NO_LIMITS)
    with pytest.raises(BacktestError):
        run(b, combination=2)


def test_percent_fee_is_charged_on_both_fills():
    b = bars()
    free = run_backtest("ma_cross", PARAMS, b, EX)["rows"][0]
    paid = run_backtest("ma_cross", PARAMS, b, replace(EX, fee_pct=0.1))["rows"][0]
    lost = free["metrics"]["net_pnl"] - paid["metrics"]["net_pnl"]
    price, mult = float(np.median(b.c)), EX.point_value * EX.contracts
    assert np.isclose(lost, paid["metrics"]["total_trades"] * 2 * price * mult * 0.001, rtol=0.2)


def test_going_past_a_failed_step_runs_the_rest_and_keeps_the_fail():
    b = bars()
    r = run(b, rule=ANYTHING, limits=NO_LIMITS | {"dsr": 1.01}, go_past=("overfitting",))
    assert states(r) == ["pass", "pass", "fail", "pass", "pass", "not_run"] and r["go_past"] == ["overfitting"]
    assert r["opened_held_back"] is False, "going past a step must not open the held back days by itself"


def test_held_back_days_open_after_a_fail_only_when_asked_by_name():
    b = bars()
    r = run(b, rule=ANYTHING, limits=NO_LIMITS | {"dsr": 1.01}, go_past=("overfitting", "held_back"))
    assert states(r) == ["pass", "pass", "fail", "pass", "pass", "pass"] and r["opened_held_back"] is True


def test_a_position_open_at_the_cutoff_is_not_counted_twice():
    b = bars()
    params = PARAMS | {"intraday": False}   # ma_cross with no stop always holds something, so one trade spans the cutoff
    r = run(b, rule=ANYTHING, params=params)
    held, before = r["steps"][-1]["metrics"], r["report"]["metrics"]
    whole = run_backtest("ma_cross", params, b, EX)["rows"][0]["metrics"]
    assert held["total_trades"] > 0 and before["return_pct"] + held["return_pct"] == pytest.approx(whole["return_pct"], abs=1e-9)
    assert "cutoff" in r["steps"][-1]["note"]


def as_csv(trades):
    return "\n".join(f"{t.ts},{t.pnl!r}" for t, _ in trades)


def entries(trades):
    return [d["entry_ts"] for _, d in trades]


@pytest.mark.parametrize("intraday", [True, False])
def test_code_with_the_same_trades_gets_the_same_verdict_as_a_template(intraday):
    b, p = bars(), PARAMS | {"intraday": intraday}
    dev = _head(b, 60)
    hard = replace(EX, cost_per_contract=EX.cost_per_contract * 2, slippage_points=EX.slippage_points * 2)
    a = run(b, rule=ANYTHING, params=p)
    kw = dict(rule=ANYTHING, limits=NO_LIMITS)
    mine, whole = _trades("ma_cross", p, dev, EX), _trades("ma_cross", p, b, EX)
    base, stressed = as_csv(mine), as_csv(_trades("ma_cross", p, dev, hard))
    kw["entries"] = entries(mine)
    waiting = run_code_checks(p, base, stressed, 0, 10, b, EX, b.session_date[59], **kw)
    assert states(waiting) == ["pass"] * 5 + ["not_run"] and waiting["held_back_due"] and not waiting["opened_held_back"]
    c = run_code_checks(p, base, stressed, 0, 10, b, EX, b.session_date[59], held_csv=as_csv(whole), held_entries=entries(whole), **kw)
    assert c["report"]["metrics"] == pytest.approx(a["report"]["metrics"])
    assert c["steps"][-1]["metrics"] == pytest.approx(a["steps"][-1]["metrics"])
    assert states(c) == states(a)


def test_code_that_changes_its_past_or_shows_nothing_does_not_pass():
    b = bars()
    mine = _trades("ma_cross", PARAMS, _head(b, 60), EX)
    base = as_csv(mine)
    go = lambda changed, compared: states(run_code_checks({}, base, base, changed, compared, b, EX, b.session_date[59], rule=ANYTHING, limits=NO_LIMITS, entries=entries(mine)))
    assert go(3, 10)[:3] == ["pass", "fail", "not_run"]
    assert go(None, 0)[1] == "not_measured" and go(None, 0)[-1] == "not_run"


def test_the_window_is_split_by_dates_alone_and_kept_for_the_next_idea():
    b = bars()                                      # 80 sessions of 20 bars
    w = plan_window(Sessions.of(b), share=0.7, max_bars=10_000)
    assert (w["in_sample"]["sessions"], w["held_back"]["sessions"], w["end"]) == (56, 24, None)
    lock = b.session_date[56]
    assert w["hold_from"] == lock.isoformat() and w["is_end"] == b.session_date[55].isoformat()
    # A smaller room keeps the split and drops the days furthest from it.
    small = plan_window(Sessions.of(b), share=0.7, max_bars=400, hold_from=lock)
    assert small["hold_from"] == lock.isoformat() and small["in_sample"]["sessions"] == 14 and small["held_back"]["sessions"] == 6
    assert plan_window(Sessions.of(b), share=0.7, max_bars=400)["available"]["sessions"] == 80
    with pytest.raises(BacktestError, match="Not enough data"):
        plan_window(Sessions.of(b), share=0.7, max_bars=10_000, hold_from=b.session_date[0])


def test_a_position_carried_over_the_cutoff_keeps_its_own_profit():
    b = bars()
    at = lambda day, bar: datetime.fromtimestamp(b.ts[day * 20 + bar] / 1e6, tz=timezone.utc).isoformat()
    # Open from day 58: worth 100 at the cutoff (end of day 59), 110 when it closes on day 62. Another trade makes 10 on day 61.
    old = [(at(d, 1), at(d, 5), 5.0 if d % 2 else -4.0) for d in range(0, 50, 2)] + [(at(d, 1), at(d, 5), 5.0) for d in range(1, 50, 2)]
    dev, full = old + [(at(58, 1), at(59, 19), 100.0)], old + [(at(61, 1), at(61, 5), 10.0), (at(58, 1), at(62, 3), 110.0)]
    text = lambda rows: "\n".join(f"{x},{p}" for _, x, p in rows)
    r = run_code_checks({}, text(dev), text(dev), 0, 10, b, EX, b.session_date[59], entries=[e for e, _, _ in dev], held_csv=text(full),
                        held_entries=[e for e, _, _ in full], rule=ANYTHING, limits=NO_LIMITS)
    held = r["steps"][-1]["metrics"]
    assert (held["total_trades"], held["win_rate"], held["max_drawdown_pct"]) == (2, 100.0, 0.0)
    assert held["return_pct"] == pytest.approx(20 / EX.capital * 100)


def test_a_long_history_is_planned_a_year_at_a_time():
    b = bars()
    first = _head(b, 30)
    rest = Bars(b.ts[first.n:], b.session[first.n:] - 30, b.session_date[30:], b.o[first.n:], b.h[first.n:], b.l[first.n:], b.c[first.n:])
    kw = dict(share=0.7, max_bars=900)
    assert plan_window(Sessions.join([Sessions.of(first), Sessions.of(rest)]), **kw) == plan_window(Sessions.of(b), **kw)


GRID = PARAMS | {"fast": [3, 5, 8], "slow": [20, 30]}


def test_a_version_picked_from_a_bulk_search_uses_the_spread_and_size_of_that_search(monkeypatch):
    b = bars()
    limits = NO_LIMITS | {"pbo": 0.99, "null": 0}
    whole = run(b, rule=ANYTHING, params=GRID, combination=4, limits=limits, prior_trials=10)
    same = run(b, rule=ANYTHING, params=GRID, combination=4, limits=limits, prior_trials=10, trial_sharpe_sd_annual=2.0)
    assert same["report"]["pbo"] == whole["report"]["pbo"] and same["steps"][0] == whole["steps"][0]
    # Too big to run again: one version runs, every try still counts, and what needs the whole grid is not measured.
    monkeypatch.setattr("engine.checks.MAX_COMBOS", 5)
    cut = run(b, rule=ANYTHING, params=GRID, combination=4, limits=limits, prior_trials=10, trial_sharpe_sd_annual=2.0)
    assert (cut["combination"], cut["combinations"], cut["params"]) == (4, 6, whole["params"])
    assert cut["report"]["n_trials"] == whole["report"]["n_trials"] == 16
    assert cut["report"]["metrics"] == whole["report"]["metrics"] and cut["report"]["dsr"] == pytest.approx(same["report"]["dsr"])
    assert cut["report"]["pbo"] is None and "picked from 6" in cut["report"]["pbo_note"]
    assert {c["name"]: c["status"] for c in cut["steps"][2]["checks"]}.items() >= {"pbo": "not_measured", "null": "not_measured"}.items()
    assert cut["steps"][-1]["status"] == "not_run" and cut["opened_held_back"] is False


def test_a_near_copy_in_the_grid_does_not_forget_the_earlier_tries():
    """Two almost identical versions have almost the same Sharpe. That small spread must not stand in for the
    spread of luck over everything tried, or the deflated Sharpe stops counting tries."""
    b = bars()
    stops = PARAMS | {"stop_type": "points", "stop_value": 1.0}
    one = run(b, rule=ANYTHING, params=stops, prior_trials=500)["report"]
    two = run(b, rule=ANYTHING, params=stops | {"stop_value": [1.0, 1.0001]}, prior_trials=500)["report"]
    assert two["n_trials"] == 502
    assert two["dsr"] <= one["dsr"] + 1e-6


def test_hold_keeps_the_held_back_days_closed_when_every_step_passes():
    r = run(bars(), rule=ANYTHING, hold=True)
    assert states(r) == ["pass"] * 5 + ["not_run"]
    assert r["opened_held_back"] is False and r["held_back_due"] is True and "metrics" not in r["steps"][-1]


def test_the_report_says_what_is_left_without_the_best_days_and_which_hours_earned_it():
    r = run(bars(), rule=ANYTHING)
    rep, total = r["report"], r["report"]["metrics"]["net_pnl"]
    assert sum(h["total_trades"] for h in rep["by_hour"]) == rep["metrics"]["total_trades"]
    assert sum(h["net_pnl"] for h in rep["by_hour"]) == pytest.approx(total)
    assert all(0 <= h["hour"] <= 23 for h in rep["by_hour"])
    best = rep["without_best_days"]
    assert best["net_pnl"] == pytest.approx(total) and best["net_pnl_without"] < total
    assert rep["shuffled_dates"]["runs"] > 0 and 0 < rep["shuffled_dates"]["shuffles_as_good_pct"] <= 100


def test_best_days_and_hours_by_hand():
    day = lambda d, pnl: Trade(date(2024, 1, d), f"2024-01-{d:02d}T10:00:00+00:00", pnl)
    trades = [day(d, d) for d in range(1, 13)] + [day(12, 100.0)]
    assert _without_best_days(trades) == {"days_removed": 10, "trading_days": 12, "net_pnl": 178.0, "net_pnl_without": 3.0}
    assert _without_best_days(trades[:10]) is None
    # 03:45 and 04:29 UTC are 09:15 and 09:59 in India; 04:30 UTC is 10:00.
    at = ["2024-01-01T03:45:00Z", "2024-01-01T04:29:00+00:00", "2024-01-01T04:30:00"]
    assert _by_hour(trades[:3], at) == [{"hour": 9, "total_trades": 2, "net_pnl": 3.0}, {"hour": 10, "total_trades": 1, "net_pnl": 3.0}]
    assert _by_hour(trades[:1], ["soon"]) == []


def made_bars(move: np.ndarray) -> Bars:
    """40 days of 10 one minute bars that start at 100; `move` is how far each day rises from open to close."""
    n, per = len(move), 10
    ts = np.array([(i * 86_400 + 13_500 + 60 * m) * 1_000_000 for i in range(n) for m in range(per)], dtype=np.int64)
    days = [date(1970, 1, 1) + timedelta(days=i) for i in range(n)]
    c = np.concatenate([np.linspace(100, 100 + x, per + 1)[1:] for x in move])
    o = np.concatenate([np.linspace(100, 100 + x, per + 1)[:-1] for x in move])
    return Bars(ts, np.repeat(np.arange(n, dtype=np.int32), per), days, o, np.maximum(o, c), np.minimum(o, c), c)


def held_all_day(b: Bars, day: int) -> dict:
    at = lambda i: datetime.fromtimestamp(b.ts[i] / 1e6, tz=timezone.utc).isoformat()
    return {"entry_ts": at(day * 10), "exit_ts": at(day * 10 + 9), "side": "long"}


def test_shuffled_dates_tells_picked_days_from_any_days():
    move = np.where(np.arange(40) % 4 == 0, 2.0, -1.0)
    b = made_bars(move)
    picked = _shuffled_dates([held_all_day(b, d) for d in range(0, 40, 4)], b, runs=500)
    assert picked["trades_average_pct"] == pytest.approx(2.0) and picked["shuffles_as_good_pct"] < 1
    assert picked["shuffled_average_pct"] == pytest.approx(move.mean(), abs=0.1)
    # Trading every day leaves no choice of days, so every shuffle does exactly as well.
    every = _shuffled_dates([held_all_day(b, d) for d in range(40)], b, runs=200)
    assert every["shuffles_as_good_pct"] == 100 and _shuffled_dates([], b) is None


def exam(b, i=60, j=79, rule=RULE, **kw):
    return run_exam("ma_cross", PARAMS, b, EX, b.session_date[i], b.session_date[j], rule=rule, **kw)


def test_an_exam_on_the_held_back_days_counts_what_step_six_counted():
    b = bars()
    r, step = exam(b), run(b, rule=ANYTHING)["steps"][-1]
    assert r["metrics"] == step["metrics"] and r["market"] == step["market"] and r["sessions"] == 20
    assert [c["name"] for c in r["checks"]] == ["return_pct", "profit_factor", "luck"]


def test_an_exam_reads_nothing_after_its_last_day():
    b = bars()
    moved = b.__class__(b.ts, b.session, b.session_date, *(np.where(b.session >= 70, x * 1.5, x) for x in (b.o, b.h, b.l, b.c)))
    assert exam(b, 60, 69) == exam(moved, 60, 69)


def test_code_sits_the_same_exam_as_its_template():
    b = bars()
    csv = lambda tr: "\n".join(f"{d['exit_ts']},{t.pnl}" for t, d in tr)
    at = lambda tr: [d["entry_ts"] for _, d in tr]
    for intraday in (True, False):
        p = PARAMS | {"intraday": intraday}
        head, full = _trades("ma_cross", p, _head(b, 60), EX), _trades("ma_cross", p, _head(b, 75), EX)
        code = run_code_exam(csv(head), at(head), csv(full), at(full), b, EX, b.session_date[60], b.session_date[74], rule=RULE)
        plain = run_exam("ma_cross", p, b, EX, b.session_date[60], b.session_date[74], rule=RULE)
        assert code["checks"] == plain["checks"] and code["note"] == plain["note"]


def test_an_exam_without_trades_or_without_days_does_not_pass():
    b = bars()
    r = run_exam("gap", {"gap_pct": 90, "mode": "follow", "direction": "both", "stop_type": "none", "stop_value": 0, "target_type": "none", "target_value": 0, "intraday": True},
                 b, EX, b.session_date[60], b.session_date[79], rule=RULE)
    assert r["status"] == "fail" and r["note"].startswith("The rule made no trade")
    with pytest.raises(BacktestError, match="fewer than 2 trading days"):
        exam(b, 79, 79)


def day_trades(daily, days):
    """One trade a day with the given profit."""
    return [Trade(d, f"{d}T10:00:00+00:00", float(x), idx=i) for i, (d, x) in enumerate(zip(days, daily))]


def pass_rate(true_sharpe, ideas=400, n=160):
    b = random_walk(1, sessions=n, per=2)
    rng = np.random.default_rng(7)
    # Fat tails, like real daily results. Scaled to one unit of risk a day and moved by the true edge.
    x = rng.standard_t(5, (ideas, n)) / np.sqrt(5 / 3) + true_sharpe / np.sqrt(252)
    return np.mean([_exam(day_trades(row * 1000, b.session_date), False, b, 0, EX, RULE, "all", 400, 0)["status"] == "pass" for row in x])


def test_luck_passes_the_exam_about_one_time_in_twenty():
    assert 0.02 <= pass_rate(0) <= 0.085


def test_a_real_edge_passes_as_often_as_the_page_says():
    # Shown to the user before the exam: 48% for a true Sharpe of 2 and 77% for 3, on 160 days.
    assert abs(pass_rate(2) - 0.48) < 0.08 and abs(pass_rate(3) - 0.77) < 0.08


@pytest.mark.parametrize("intraday", [True, False])
def test_an_exam_hands_back_the_trades_of_its_own_days_alone(intraday):
    b, p = bars(), PARAMS | {"intraday": intraday}
    first, last = b.session_date[60], b.session_date[-1]
    r = run_exam("ma_cross", p, b, EX, first, last, rule=ANYTHING)
    rows = r["trades"]
    assert len(rows) == r["metrics"]["total_trades"] > 0
    assert all(first.isoformat() <= t["session"] <= r["last"] for t in rows)
    assert all(t["entry"] <= t["exit"] for t in rows)
    assert all(t["mae"] <= min(0, t["pnl"]) + 1e-9 and t["mfe"] >= max(0, t["pnl"]) - 1e-9 for t in rows if t["carried"] is False)
    assert sum(t["pnl"] for t in rows) / EX.capital * 100 == pytest.approx(r["metrics"]["return_pct"])

    whole = _trades("ma_cross", p, b, EX)
    code = run_code_exam(as_csv(_trades("ma_cross", p, _head(b, 60), EX)), entries(_trades("ma_cross", p, _head(b, 60), EX)),
                         as_csv(whole), entries(whole), b, EX, first, last, rule=ANYTHING)
    assert [(t["entry"], t["exit"], round(t["pnl"], 6)) for t in code["trades"]] == [(t["entry"], t["exit"], round(t["pnl"], 6)) for t in rows]
