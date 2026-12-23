"""The daily search: every setting once, in sample only, survivors attacked, tries counted."""
import inspect
import io
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import backtest, checks, search
from engine.backtest import SEVEN, expand_grid
from engine.lake import BARS_SCHEMA, Lake

SLOT = {"entry_time": ["09:30", "09:45"], "tz": "Asia/Kolkata", "hold_bars": [4, 8], "direction": ["long", "short"],
        "stop_type": "none", "stop_value": 0, "target_type": "none", "target_value": 0, "intraday": True}
NO_LIMITS = {"dsr": 0, "pbo": None, "wfe": None, "null": None, "top5": None}


def minutes_table(seed: int, drift: float, sessions: int = 80) -> pa.Table:
    """One minute bars from 09:15 IST, drifting by `drift` points a minute."""
    rng = np.random.default_rng(seed)
    ts, sd, o, h, l, c = [], [], [], [], [], []
    px, day = 20_000.0, date(2024, 1, 1)
    for _ in range(sessions):
        day += timedelta(days=1 if day.weekday() < 4 else 3)
        for i in range(120):
            op, cl = px, px + drift + rng.normal(0, 3)
            ts.append(datetime(day.year, day.month, day.day, 3, 45, tzinfo=timezone.utc) + timedelta(minutes=i))
            sd.append(day)
            o.append(op); c.append(cl); h.append(max(op, cl) + 1); l.append(min(op, cl) - 1)
            px = cl
    return pa.table({"ts": ts, "session_date": sd, "open": o, "high": h, "low": l, "close": c,
                     "volume": [1.0] * len(o), "open_interest": [None] * len(o)}, schema=BARS_SCHEMA)


def plan(t: pa.Table, **kw) -> dict:
    days = sorted(set(t["session_date"].to_pylist()))
    ex = {"point_value": 1, "contracts": 1, "cost_per_contract": 0, "slippage_points": None, "fee_pct": 0.03, "capital": None}
    return {"name": "t", "is_end": days[59].isoformat(), "hours": "09:15-15:30 Asia/Kolkata", "minutes": [5],
            "prior_trials": 4, "stress_multiple": 2, "limits": NO_LIMITS,
            "rule": [{"metric": "return_pct", "op": ">", "value": 0}, {"metric": "profit_factor", "op": ">", "value": 1}],
            "markets": [{"name": "NIFTY", "market": "nse", "symbol": "NIFTY", "execution": ex},
                        {"name": "SENSEX", "market": "bse", "symbol": "SENSEX", "execution": ex}],
            "rules": [{"template": "time_slot", "params": SLOT}]} | kw


def lake_with(tmp_path, monkeypatch, t: pa.Table, vix: pa.Table | None = None) -> Lake:
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path / "lake"))
    for cached in (search._read, search._days, search._states):
        cached.cache_clear()
    lake = Lake.from_env()
    for market, symbol in (("nse", "NIFTY"), ("bse", "SENSEX")):
        lake.write_bars(t, market, symbol, "1m")
    lake.write_bars(t if vix is None else vix, "nse", "INDIAVIX", "1m")
    return lake


def with_conditions(t: pa.Table, **kw) -> dict:
    p = plan(t, conditions={"at_once": 1, "vix": "INDIAVIX"}, **kw)
    p["markets"][0]["other"], p["markets"][1]["other"] = "SENSEX", "NIFTY"
    return p


def stored(p: dict, lake: Lake) -> list[tuple]:
    return search._stored(p, lake, search.fingerprints(p, lake))[0]


def table(r: dict) -> list[dict]:
    return pq.read_table(io.BytesIO(r["every"])).to_pylist()


def test_every_setting_is_run_once_and_never_again(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    assert search.listed(p) == 16
    assert search.run(p, lake) == {"ran": 16, "left": 0}
    assert search.run(p, lake) == {"ran": 0, "left": 0}
    rows = stored(p, lake)
    assert len({search._setting(i, q) for i, q, _ in rows}) == 16
    assert all(set(SEVEN) <= set(v) and len(v["sharpe"]) == 1 for _, _, v in rows)


def test_a_wider_list_runs_only_the_new_settings(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    wider = plan(t, rules=[{"template": "time_slot", "params": SLOT | {"hold_bars": [4, 8, 12]}}])
    assert search.run(wider, lake) == {"ran": 8, "left": 0}
    assert search.report(wider, lake)["tries"] == 4 + 24


def test_no_time_left_runs_nothing_and_says_how_much_is_left(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    clock = iter([0.0] + [10_000.0] * 50)
    assert search.run(p, lake, max_minutes=1, now=lambda: next(clock)) == {"ran": 0, "left": 16}


def test_sessions_after_is_end_change_nothing(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    p = with_conditions(t)
    end = date.fromisoformat(p["is_end"])
    held = pa.array([d > end for d in t["session_date"].to_pylist()])
    other = minutes_table(99, 5.0)
    mixed = pa.concat_tables([t.filter(pa.array([not x for x in held.to_pylist()])), other.filter(held)])
    out = []
    for name, data in (("a", t), ("b", mixed)):
        lake = lake_with(tmp_path / name, monkeypatch, data, vix=data)
        search.run(p, lake)
        r = search.report(p, lake)
        out.append((table(r), {k: v for k, v in r.items() if k != "every"}))
    assert repr(out[0]) == repr(out[1])      # repr, so a result that could not be measured equals itself


def test_the_report_accounts_for_every_setting(tmp_path, monkeypatch):
    t = minutes_table(3, 2.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    r = search.report(p, lake)
    assert r["tries"] == 20 and r["settings_run"] == 16
    assert sum(r["failed_at"].values()) + len(r["passed"]) == 16
    # A drifting market: the long settings pass every check that has a limit here, the short ones lose.
    assert r["passed"] and all(x["params"]["direction"] == "long" for x in r["passed"])
    assert r["failed_at"]["profit_after_costs"] >= 8
    text = search.as_text(r, 16)
    assert "Passed every check" in text and "Held back days were not used" in text
    assert f"win rate {r['passed'][0]['win_rate']:.1f}%" in text and r["passed"][0]["win_rate"] <= 100
    rows = table(r)
    assert len(rows) == 16 and set(SEVEN) <= set(rows[0])
    assert sum(x["failed_at"] == "" for x in rows) == len(r["passed"])


def test_the_command_saves_the_report_and_every_setting(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake = lake_with(tmp_path, monkeypatch, t)
    where = tmp_path / "plan.json"
    where.write_text(json.dumps(plan(t)))
    assert search.main(["run", "--plan", str(where)]) == 0
    saved = [k for k, _ in lake.store.list("search/t/") if k.count("/") == 2]
    assert sorted(k.rsplit(".", 1)[1] for k in saved) == ["md", "parquet"]


def test_a_setting_that_does_not_beat_luck_is_not_attacked(tmp_path, monkeypatch):
    t = minutes_table(3, 2.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t, limits=NO_LIMITS | {"dsr": 1.01})
    search.run(p, lake)
    r = search.report(p, lake)
    assert r["passed"] == [] and r["failed_at"]["deflated_sharpe"] >= 1
    assert lake.store.list("search/t/checks/") == []


def test_the_first_list_is_valid_and_every_grid_is_small_enough():
    p = json.loads((Path(__file__).parent.parent / "searches" / "daily.json").read_text())
    grids = search.ideas(p)
    assert all(len(expand_grid(i["template"], i["grid"])) <= (200 if i["minutes"] == 1 else 500) for i in grids)
    ids = [search._setting(i, q) for i in grids for q in expand_grid(i["template"], i["grid"])]
    assert len(ids) == len(set(ids)) == 45_765
    assert p["is_end"] < "2024-11-18"          # the site's Nifty lock
    assert p["spread"] == "noise"              # luck is measured by chance alone, as chosen
    assert search.listed(p) == 8_100_405


def test_workers_give_the_same_results(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    p = plan(t)
    seen = []
    for name, workers in (("a", 1), ("b", 2)):
        lake = lake_with(tmp_path / name, monkeypatch, t)
        assert search.run(p, lake, workers=workers) == {"ran": 16, "left": 0}
        seen.append(sorted((search._setting(i, q), v["total_trades"].tolist(), v["return_pct"].tolist())
                           for i, q, v in stored(p, lake)))
    assert seen[0] == seen[1]


def test_new_costs_run_the_settings_again_without_counting_new_tries(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    dearer = plan(t)
    for m in dearer["markets"]:
        m["execution"] = m["execution"] | {"fee_pct": 0.06}
    assert search.run(dearer, lake) == {"ran": 16, "left": 0}
    r = search.report(dearer, lake)
    assert r["settings_run"] == 16 and r["tries"] == 20


def changed(monkeypatch, module):
    """As if this engine module had been edited since the last run."""
    source = inspect.getsource
    monkeypatch.setattr(inspect, "getsource", lambda m: source(m) + ("# edited" if m is module else ""))


def test_a_change_to_the_fill_code_runs_the_settings_again_without_counting_new_tries(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    changed(monkeypatch, backtest)
    assert search.run(p, lake) == {"ran": 16, "left": 0}
    r = search.report(p, lake)
    assert r["settings_run"] == 16 and r["tries"] == 20


def test_a_change_to_the_checks_code_checks_the_survivors_again_without_running_them(tmp_path, monkeypatch):
    t = minutes_table(3, 2.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    search.report(p, lake)
    before = len(lake.store.list("search/t/checks/"))
    changed(monkeypatch, checks)
    assert search.run(p, lake) == {"ran": 0, "left": 0}
    search.report(p, lake)
    assert before and len(lake.store.list("search/t/checks/")) == 2 * before


def test_another_bar_size_runs_only_its_own_settings(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    wider = plan(t, minutes=[5, 15])
    assert search.run(wider, lake) == {"ran": 16, "left": 0}
    assert search.report(wider, lake)["settings_run"] == 32


def test_conditions_are_run_counted_and_judged_with_the_rule(tmp_path, monkeypatch):
    t = minutes_table(3, 2.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), with_conditions(t)
    wide = len(search.condition_mixes(p))
    assert wide == 20 and search.listed(p) == 16 * wide
    assert search.run(p, lake) == {"ran": 16 * wide, "left": 0}
    r = search.report(p, lake)
    rows = table(r)
    assert r["settings_run"] == 16 * wide == len(rows) and r["tries"] == 4 + 16 * wide
    assert sum(r["failed_at"].values()) + len(r["passed"]) == 16 * wide
    assert any(0 < x["total_trades"] < 60 for x in rows if x["condition"] != "none")     # some of the 60 days
    assert any(x["condition"] != "none" for x in r["passed"])      # and conditions reach the harder checks


def test_adding_conditions_later_counts_only_the_new_ones(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake = lake_with(tmp_path, monkeypatch, t)
    alone = with_conditions(t)
    alone["conditions"]["at_once"] = 0
    assert search.run(alone, lake) == {"ran": 16, "left": 0}
    one = with_conditions(t)
    assert search.run(one, lake) == {"ran": 16 * 20, "left": 0}
    assert search.report(one, lake)["tries"] == 4 + 16 * 20
    assert search.run(alone, lake) == {"ran": 0, "left": 0}
    assert search.report(alone, lake)["settings_run"] == 16


def test_checks_left_when_time_runs_out_are_said_to_be_left(tmp_path, monkeypatch):
    t = minutes_table(3, 2.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    clock = iter([0.0] + [10_000.0] * 100)
    r = search.report(p, lake, max_minutes=1, now=lambda: next(clock))
    assert r["passed"] == [] and r["failed_at"]["not_checked_yet"] >= 1
    assert search.report(p, lake)["passed"]


def test_the_fast_deflated_sharpe_is_the_engine_one():
    from engine.metrics import probabilistic_sharpe
    v = {"sharpe": np.array([2.0, -1.0, np.nan]), "skew": np.array([0.3, -0.5, 0.0]), "kurtosis": np.array([4.0, 6.0, 3.0]),
         "days": np.array([500.0, 500.0, 500.0])}
    got = search._deflated(v, 0.05)
    for i in range(2):
        assert got[i] == pytest.approx(probabilistic_sharpe(v["sharpe"][i] / 252 ** 0.5, 0.05, 500, v["skew"][i], v["kurtosis"][i]))
    assert np.isnan(got[2])


def test_a_check_that_cannot_run_does_not_stop_the_report(tmp_path, monkeypatch):
    t = minutes_table(3, 2.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)

    def broken(*a, **kw):
        raise search.BacktestError("too much for one run")

    monkeypatch.setattr(search, "run_checks", broken)
    r = search.report(p, lake)
    assert r["passed"] == [] and r["failed_at"]["could_not_check"] >= 1
    monkeypatch.undo()


def test_the_noise_spread_ignores_how_widely_the_results_differ(tmp_path, monkeypatch):
    t = minutes_table(3, 2.0)         # longs make money every day and shorts lose it, so the results lie far apart
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    by_all = search.report(p, lake)
    by_noise = search.report(p | {"spread": "noise"}, lake)
    assert by_noise["luck_sharpe"]["NIFTY"] < by_all["luck_sharpe"]["NIFTY"]
    days = 60
    expected = search.expected_max_sharpe(20, 1.0) * (252 / (days - 1)) ** 0.5
    assert by_noise["luck_sharpe"]["NIFTY"] == pytest.approx(expected)
    assert "NIFTY" in search.as_text(by_noise, 16)


def test_bars_that_change_without_changing_any_column_total_are_run_again(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    for name, by in (("high", 100.0), ("low", -100.0)):     # room for two closes to change places
        t = t.set_column(t.column_names.index(name), name, pa.array(t[name].to_numpy() + by))
    p = plan(t)
    before = search.fingerprints(p, lake_with(tmp_path / "a", monkeypatch, t))
    close = t["close"].to_numpy().copy()
    close[[4, 9]] = close[[9, 4]]           # the last minute of two 5 minute bars changes places
    swapped = t.set_column(t.column_names.index("close"), "close", pa.array(close))
    assert search.fingerprints(p, lake_with(tmp_path / "b", monkeypatch, swapped)) != before


def test_a_wider_grid_checks_the_old_settings_against_it(tmp_path, monkeypatch):
    t = minutes_table(3, 2.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    real, seen = search.run_checks, []

    def watched(template, grid, b, ex, is_end, combination, **kw):
        hold = search.expand_grid(template, grid)[combination - 1]["hold_bars"]
        seen.append((tuple(grid["hold_bars"]), hold))
        return real(template, grid, b, ex, is_end, combination, **kw)

    monkeypatch.setattr(search, "run_checks", watched)
    search.report(p, lake)
    assert {g for g, _ in seen} == {(4, 8)}
    old = len(seen)
    seen.clear()
    wider = plan(t, rules=[{"template": "time_slot", "params": SLOT | {"hold_bars": [4, 8, 12]}}])
    search.run(wider, lake)
    search.report(wider, lake)
    assert {g for g, _ in seen} == {(4, 8, 12)}
    assert sum(hold != 12 for _, hold in seen) >= old          # the old ones are checked again, against it
    narrow = plan(t, rules=[{"template": "time_slot", "params": SLOT | {"hold_bars": [4]}}])
    r = search.report(narrow, lake)
    assert r["settings_run"] == 8 and r["tries"] == 4 + 24       # only what the plan lists is judged; all count as tries


def test_neighbours_are_the_listed_ones_even_when_the_grid_was_split_to_fit(tmp_path, monkeypatch):
    t = minutes_table(3, 2.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    monkeypatch.setattr(search, "_most", lambda minutes: 4)      # as on 1 minute bars, where grids are run in parts
    parts = search.ideas(p)
    assert len(parts) > 2 and all(i["rule"] == SLOT for i in parts)
    search.run(p, lake)
    real, seen = search.nearby_settings, []

    def watched(*a, **kw):
        seen.append(kw["grid"])
        return real(*a, **kw)

    monkeypatch.setattr(search, "nearby_settings", watched)
    search.report(p, lake)
    assert seen and all(g == SLOT for g in seen)
