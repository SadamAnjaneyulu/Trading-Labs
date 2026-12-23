"""The daily search: every setting once, in sample only, survivors attacked, tries counted."""
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pyarrow as pa
import pytest

from engine import search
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


def lake_with(tmp_path, monkeypatch, t: pa.Table) -> Lake:
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path / "lake"))
    search._read.cache_clear()
    lake = Lake.from_env()
    for market, symbol in (("nse", "NIFTY"), ("bse", "SENSEX")):
        lake.write_bars(t, market, symbol, "1m")
    return lake


def stored(p: dict, lake: Lake) -> list[dict]:
    return [r for _, r in search._stored(p, lake, search.fingerprints(p, lake))[0]]


def test_every_setting_is_run_once_and_never_again(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    assert search.listed(p) == 16
    assert search.run(p, lake) == {"ran": 16, "left": 0}
    assert search.run(p, lake) == {"ran": 0, "left": 0}
    rows = stored(p, lake)
    assert len({r["id"] for r in rows}) == 16 and all(set(SEVEN) <= set(r) for r in rows)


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
    p = plan(t)
    end = date.fromisoformat(p["is_end"])
    held = pa.array([d > end for d in t["session_date"].to_pylist()])
    other = minutes_table(99, 5.0)
    mixed = pa.concat_tables([t.filter(pa.array([not x for x in held.to_pylist()])), other.filter(held)])
    out = []
    for name, data in (("a", t), ("b", mixed)):
        lake = lake_with(tmp_path / name, monkeypatch, data)
        search.run(p, lake)
        out.append(search.report(p, lake))
    assert out[0] == out[1]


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
    lines = search.as_csv(r).splitlines()
    assert len(lines) == 17 and all(k in lines[0] for k in SEVEN)


def test_the_command_saves_the_report_and_every_setting(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake = lake_with(tmp_path, monkeypatch, t)
    where = tmp_path / "plan.json"
    where.write_text(json.dumps(plan(t)))
    assert search.main(["run", "--plan", str(where)]) == 0
    saved = [k for k, _ in lake.store.list("search/t/") if k.count("/") == 2]
    assert sorted(k.rsplit(".", 1)[1] for k in saved) == ["csv", "md"]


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
    assert all(len(expand_grid(i["template"], i["grid"])) <= 500 for i in grids)
    ids = [search._setting(i, q) for i in grids for q in expand_grid(i["template"], i["grid"])]
    assert len(ids) == len(set(ids)) == search.listed(p)
    assert p["is_end"] < "2024-11-18"          # the site's Nifty lock


def test_workers_give_the_same_results(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    p = plan(t)
    seen = []
    for name, workers in (("a", 1), ("b", 2)):
        lake = lake_with(tmp_path / name, monkeypatch, t)
        assert search.run(p, lake, workers=workers) == {"ran": 16, "left": 0}
        seen.append(sorted((r["id"], r["total_trades"], r.get("return_pct")) for r in stored(p, lake)))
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


def test_another_bar_size_runs_only_its_own_settings(tmp_path, monkeypatch):
    t = minutes_table(1, 0.0)
    lake, p = lake_with(tmp_path, monkeypatch, t), plan(t)
    search.run(p, lake)
    wider = plan(t, minutes=[5, 15])
    assert search.run(wider, lake) == {"ran": 16, "left": 0}
    assert search.report(wider, lake)["settings_run"] == 32
