"""Bulk runner: shards match a single backtest, gates and trials are exact, out of sample stays unseen."""
import json
from datetime import date

import pytest
from fastapi.testclient import TestClient

from engine import bulk
from engine.backtest import Bars, run_backtest
from engine.lake import Lake
from test_research import EX, MA, table

EXD = {k: getattr(EX, k) for k in ("point_value", "contracts", "cost_per_contract", "slippage_points", "intrabar", "capital", "days_per_year")}
GRID = MA | {"fast": [3, 5, 8], "slow": [10, 20, 30]}


def setup_lake(tmp_path, monkeypatch, t=None):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path / "lake"))
    lake = Lake.from_env()
    t = t if t is not None else table()
    lake.write_bars(t, "cme", "TEST", "5m")
    return lake, t


def spec(**kw):
    s = {"run_id": "r1", "is_end": "2024-05-20", "prior_trials": 5, "max_minutes": 60, "gate_rule": "all",
         "gates": [{"metric": "total_trades", "op": ">=", "value": 1}],
         "ideas": [{"name": "ma", "market": "cme", "symbol": "TEST", "timeframe": "5m", "template": "ma_cross",
                    "params": GRID, "execution": EXD}]}
    s.update(kw)
    return bulk.load_spec(json.dumps(s))


def test_shards_match_a_single_backtest_on_in_sample_bars(tmp_path, monkeypatch):
    lake, t = setup_lake(tmp_path, monkeypatch)
    s = spec()
    shards = [bulk.run_shard(s, lake, i, 3) for i in range(3)]
    rows = sorted((r for sh in shards for r in sh["rows"]), key=lambda r: r["i"])
    b = bulk._bars(lake, s["ideas"][0], s["is_end_date"])
    assert b.session_date[-1] <= date(2024, 5, 20)
    ref = run_backtest("ma_cross", GRID, b, EX)["rows"]
    assert len(rows) == len(ref) == 9
    for r, f in zip(rows, ref):
        assert r["params"] == f["params"]
        for k in ("total_trades", "win_rate", "return_pct", "max_drawdown_pct", "trades_per_day"):
            if k == "trades_per_day":   # the shard's daily series spans the whole in sample window
                assert r["in_sample"][k] <= f["metrics"][k] + 1e-12
            else:
                assert r["in_sample"][k] == pytest.approx(f["metrics"][k])


def test_future_bars_do_not_change_discovery(tmp_path, monkeypatch):
    lake, t = setup_lake(tmp_path, monkeypatch)
    s = spec()
    a = bulk.run_shard(s, lake, 0, 1)["rows"]
    t2 = table(seed=99)                       # different prices everywhere ...
    keep = [d <= date(2024, 5, 20) for d in t["session_date"].to_pylist()]
    import pyarrow as pa
    mixed = pa.concat_tables([t.filter(pa.array(keep)), t2.filter(pa.array([not k for k in keep]))])
    lake2, _ = setup_lake(tmp_path / "b", monkeypatch, mixed)   # ... but the same in sample bars
    b = bulk.run_shard(s, lake2, 0, 1)["rows"]
    assert [r["in_sample"] for r in a] == [r["in_sample"] for r in b]


def test_reduce_counts_every_trial_and_validates_only_survivors(tmp_path, monkeypatch):
    lake, _ = setup_lake(tmp_path, monkeypatch)
    s = spec(gates=[{"metric": "sharpe", "op": ">=", "value": -100}, {"metric": "total_trades", "op": ">=", "value": 10_000}],
             gate_rule="any")
    r = bulk.reduce(s, lake, [bulk.run_shard(s, lake, i, 2) for i in range(2)])
    assert r["n_trials"] == 9 + 5 and r["combinations"] == 9
    surv = [x for x in r["rows"] if x["survived"]]
    assert r["survivors"] == len(surv) and 0 < len(surv) <= 9
    v = r["validation"][0]
    assert len(v["rows"]) == len(surv)
    assert r["ideas"][0]["trial_sharpe_sd_annual"] == v["deflated_sharpe"]["trial_sharpe_sd_annual"]
    assert v["deflated_sharpe"]["n_trials"] == 14
    for row, sv in zip(v["rows"], surv):
        assert row["params"] == sv["params"]
        # The same bars as the search, so the same trades.
        assert sv["in_sample"]["total_trades"] == row["in_sample"]["total_trades"]
    import numpy as np
    full_sd = float(np.std([x["in_sample"]["sharpe"] for x in r["rows"] if x["in_sample"]["sharpe"] is not None], ddof=1))
    assert v["deflated_sharpe"]["trial_sharpe_sd_annual"] == pytest.approx(full_sd)
    s2 = spec(gates=[{"metric": "total_trades", "op": ">=", "value": 10_000}])
    r2 = bulk.reduce(s2, lake, [bulk.run_shard(s2, lake, 0, 1)])
    assert r2["survivors"] == 0 and r2["validation"] == []


def test_overfitting_and_walk_forward_judge_every_version_not_the_survivors(tmp_path, monkeypatch):
    lake, _ = setup_lake(tmp_path, monkeypatch)
    wf = {"walk_forward": {"folds": 3, "mode": "rolling", "select_by": "sharpe"}}

    def run(gates):
        s = spec(gates=gates, validate=wf)
        return bulk.reduce(s, lake, [bulk.run_shard(s, lake, 0, 1)])

    everything = run([])
    sharpes = sorted(r["in_sample"]["sharpe"] for r in everything["rows"] if r["idea"] == 0)
    best_only = run([{"metric": "sharpe", "op": ">=", "value": sharpes[-1]}])
    a = next(v for v in everything["validation"] if v["idea"] == 0)
    b = next(v for v in best_only["validation"] if v["idea"] == 0)
    assert len(b["rows"]) < len(a["rows"])
    assert b["pbo"] == a["pbo"] and b["pbo"]["n_strategies"] == len(a["rows"])
    assert b["walk_forward"] == a["walk_forward"]

    monkeypatch.setattr(bulk, "MAX_VALIDATE", 2)
    big = run([{"metric": "sharpe", "op": ">=", "value": sharpes[-1]}])
    v = next(v for v in big["validation"] if v["idea"] == 0)
    assert "all of them or not at all" in v["pbo"]["skipped"] and "walk_forward" not in v


def test_a_bulk_run_never_reads_or_reports_the_held_back_days(tmp_path, monkeypatch):
    lake, t = setup_lake(tmp_path, monkeypatch)
    checks = {"walk_forward": {"folds": 3, "mode": "rolling", "select_by": "sharpe"}, "extra_costs": [5.0], "monte_carlo_runs": 100, "regime_lookback": 5}
    s = spec(gates=[], validate=checks)
    full = lake.read_bars("cme", "TEST", "5m")
    assert max(full["session_date"].to_pylist()) > s["is_end_date"]
    seen, make = [], Bars.from_table
    monkeypatch.setattr(bulk.Bars, "from_table", lambda x: seen.append(max(x["session_date"].to_pylist())) or make(x))
    r = bulk.reduce(s, lake, [bulk.run_shard(s, lake, 0, 1)])
    v = r["validation"][0]
    assert "skipped" not in v and v["walk_forward"] and v["rows"][0]["cost_stress"] and v["rows"][0]["monte_carlo"] and v["rows"][0]["regimes"]
    assert "out_of_sample" not in json.dumps(bulk._clean(r)) and seen and max(seen) <= s["is_end_date"]


def test_one_survivor_still_gets_a_deflated_sharpe(tmp_path, monkeypatch):
    lake, _ = setup_lake(tmp_path, monkeypatch)
    s = spec()
    base = bulk.reduce(s, lake, [bulk.run_shard(s, lake, 0, 1)], with_validation=False)
    top = max(x["in_sample"]["sharpe"] for x in base["rows"] if x["in_sample"]["sharpe"] is not None)
    s1 = spec(gates=[{"metric": "sharpe", "op": ">=", "value": top}])
    r = bulk.reduce(s1, lake, [bulk.run_shard(s1, lake, 0, 1)])
    assert r["survivors"] == 1
    assert r["validation"][0]["deflated_sharpe"]["trial_sharpe_sd_annual"] is not None
    assert r["validation"][0]["deflated_sharpe"]["n_trials"] == 9 + 5


def test_main_end_to_end_and_api(tmp_path, monkeypatch):
    lake, _ = setup_lake(tmp_path, monkeypatch)
    raw = json.dumps({"run_id": "e2e", "is_end": "2024-05-20", "prior_trials": 0, "max_minutes": 30, "gate_rule": "all",
                      "gates": [], "ideas": [{"market": "cme", "symbol": "TEST", "timeframe": "5m", "template": "ma_cross",
                                              "params": GRID, "execution": EXD}]})
    monkeypatch.setenv("SPEC", raw)
    out = tmp_path / "gh_out"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    assert bulk.main(["x", "plan"]) == 0
    assert "of=1" in out.read_text()
    monkeypatch.setenv("SHARD", "0"); monkeypatch.setenv("OF", "1")
    from main import app
    c = TestClient(app)
    assert c.get("/bulk/result/e2e").status_code == 404
    assert bulk.main(["x", "shard"]) == 0 and bulk.main(["x", "reduce"]) == 0
    j = c.get("/bulk/result/e2e?limit=4").json()
    assert j["combinations"] == 9 and j["rows_total"] == 9 and len(j["rows"]) == 4 and j["survivors"] == 9
    assert lake.store.get("bulk/e2e/shard-0.json") is None


def test_bad_specs_are_refused(tmp_path, monkeypatch):
    setup_lake(tmp_path, monkeypatch)
    for bad in ({"run_id": "a/b"}, {"gate_rule": "most"}, {"gates": [{"metric": "dsr", "op": ">=", "value": 1}]},
                {"max_minutes": 0}, {"is_end": "soon"}):
        with pytest.raises(bulk.SpecError):
            spec(**bad)
    with pytest.raises(bulk.SpecError):
        spec(ideas=[{"market": "cme", "symbol": "TEST", "timeframe": "5m", "template": "ma_cross", "params": GRID,
                     "execution": {k: v for k, v in EXD.items() if k != "capital"}}])


def test_exchange_hours_apply_to_bulk_ideas(tmp_path, monkeypatch):
    lake, t = setup_lake(tmp_path, monkeypatch)
    idea = spec()["ideas"][0]
    full = bulk._bars(lake, idea, None)
    cut = bulk._bars(lake, idea | {"hours": "15:00-15:30 UTC"}, None)
    assert 0 < len(cut.c) < len(full.c)
    bad = json.dumps({"run_id": "r1", "is_end": "2024-05-20", "ideas": [{k: v for k, v in idea.items() if not k.startswith("_")} | {"hours": "all day"}]})
    with pytest.raises(bulk.SpecError, match="hours"):
        bulk.load_spec(bad)
