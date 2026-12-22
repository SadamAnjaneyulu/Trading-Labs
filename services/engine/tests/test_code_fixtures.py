"""Failure fixtures for the code check, and the example library.

Each file in fixtures/code starts with '# expect: ok', '# expect: error <code>' or
'# expect: warning <code>'. A known bad pattern that stops being caught fails here, so the check
cannot quietly get weaker. The examples the agent copies (apps/web/src/lib/research/examples.ts)
must pass with no errors and no warnings.
"""
import re
from pathlib import Path

import pytest

from engine.codecheck import check_code

FIXTURES = sorted((Path(__file__).parent / "fixtures" / "code").glob("*.py"))
EXAMPLES_TS = Path(__file__).resolve().parents[3] / "apps" / "web" / "src" / "lib" / "research" / "examples.ts"


def _expect(src: str):
    m = re.match(r"# expect: (ok|error|warning)(?: (\w+))?", src)
    assert m, "fixture must start with '# expect: ...'"
    return m.group(1), m.group(2)


def test_fixtures_exist():
    assert len(FIXTURES) >= 10


@pytest.mark.parametrize("path", FIXTURES, ids=lambda p: p.stem)
def test_fixture_is_caught(path):
    src = path.read_text()
    kind, code = _expect(src)
    r = check_code(src)
    if kind == "ok":
        assert r["ok"] and not r["warnings"], (r["errors"], r["warnings"])
    elif kind == "error":
        assert not r["ok"] and code in {e["code"] for e in r["errors"]}, r["errors"]
    else:
        assert code in {w["code"] for w in r["warnings"]}, r["warnings"]


def _examples():
    text = EXAMPLES_TS.read_text()
    names = re.findall(r'name: "(\w+)"', text)
    codes = re.findall(r"code: String\.raw`(.*?)`", text, flags=re.S)
    assert names and len(names) == len(codes)
    return list(zip(names, codes))


@pytest.mark.skipif(not EXAMPLES_TS.exists(), reason="web app not checked out")
@pytest.mark.parametrize("name,code", _examples() if EXAMPLES_TS.exists() else [], ids=lambda x: x if isinstance(x, str) and len(x) < 40 else "")
def test_example_passes_the_check(name, code):
    r = check_code(code)
    assert r["ok"], r["errors"]
    assert not r["warnings"], r["warnings"]
    assert r["params"], "examples declare PARAMS so they run as a grid"


@pytest.mark.skipif(not EXAMPLES_TS.exists(), reason="web app not checked out")
def test_overnight_thirds_bias_atr_costs_and_intrabar_order():
    pd = pytest.importorskip("pandas")
    example = dict(_examples())["overnight_thirds"]
    scope = {}
    exec(example, scope)
    ex = dict(params=scope["PARAMS"], point_value=2, contracts=1,
              cost_per_contract=1, slippage_points=0.25, intrabar="stop_first")
    # Cross the Chicago daylight saving boundary. 16 previous sessions establish 15 true ranges of 10.
    dates = pd.bdate_range("2025-02-20", periods=17)
    ts = [t for d in dates for t in pd.date_range(d, periods=60, freq="15min", tz="America/Chicago")]
    bars = pd.DataFrame(dict(ts=pd.to_datetime(ts, utc=True), open=100., high=105., low=95., close=100.))
    bars.loc[16*60+35, ["high", "close"]] = [107., 106.]
    bars.loc[16*60+36, ["open", "high", "low"]] = [107., 119., 99.]
    assert scope["strategy"](bars, ex) == []  # middle third
    bars.loc[16*60+34, "open"] = 104.
    assert scope["strategy"](bars, ex)[0]["pnl"] == (102.75 - 107.25)*2 - 1
    ex["intrabar"] = "target_first"
    assert scope["strategy"](bars, ex)[0]["pnl"] == (115 - 107.25)*2 - 1
    ex["intrabar"] = "skip"
    assert scope["strategy"](bars, ex) == []


# The sandbox itself runs only on Vercel, so the script it runs there is run here on synthetic bars.
RUNNER_TS = EXAMPLES_TS.parents[1] / "codeRunner.ts"


def _run_idea_script(code, jobs, path):
    """The sandbox script on 30 synthetic days of five minute bars, with a gap at each open."""
    import json
    import subprocess
    import sys

    np, pd = pytest.importorskip("numpy"), pytest.importorskip("pandas")
    harness = re.search(r"JOBS_HARNESS = `(.*?)`;", RUNNER_TS.read_text(), flags=re.S).group(1)
    rng = np.random.default_rng(3)
    ts = [d + pd.Timedelta(minutes=555 + 5 * i) for d in pd.bdate_range("2024-01-01", periods=30) for i in range(75)]
    close = 1000 + np.cumsum(rng.normal(0, 2, len(ts)))
    open_ = np.r_[1000, close[:-1]] + rng.normal(0, 1, len(ts))
    open_[::75] += np.where(np.arange(30) % 2, 6, -6)
    bars = pd.DataFrame(dict(ts=pd.to_datetime(ts, utc=True), session_date=[t.date() for t in ts], open=open_, high=np.maximum(open_, close) + 1,
                             low=np.minimum(open_, close) - 1, close=close, volume=1))
    bars.to_csv(path / "bars.csv", index=False)
    scope = {}
    exec(code, scope)
    ex = dict(point_value=2, contracts=3, cost_per_contract=1, slippage_points=0.1, intrabar="stop_first", capital=6000, fee_pct=0.05)
    for f, v in {"execution.json": ex, "params.json": scope["PARAMS"], "jobs.json": jobs}.items():
        (path / f).write_text(json.dumps(v))
    (path / "strategy.py").write_text(code)
    (path / "jobs.py").write_text(harness)
    subprocess.run([sys.executable, "jobs.py"], cwd=path, check=True)
    return json.loads((path / "jobs_out.json").read_text()), bars


@pytest.mark.skipif(not RUNNER_TS.exists(), reason="web app not checked out")
@pytest.mark.parametrize("name", ["opening_range_breakout", "intraday_zscore_reversion", "gap_fade", "session_drift"])
def test_the_idea_script_runs_every_job_and_the_examples_pay_every_cost(name, tmp_path):
    cut = "2024-01-29"
    out, bars = _run_idea_script(dict(_examples())[name], [
        {"name": "base"}, {"name": "cut", "cut": cut}, {"name": "cost", "execution": {"cost_per_contract": 2}},
        {"name": "slippage", "execution": {"slippage_points": 0.6}}, {"name": "fee", "execution": {"fee_pct": 0.1}}, {"name": "futures", "futures": 10}], tmp_path)
    assert out["ok"], out
    ahead = out["runs"]["futures"]["futures"]
    assert ahead["changed"] == ahead["entry_bar"] == 0 and ahead["compared"] > 0 and ahead["probes"] >= 5
    runs = {k: v["trades"] for k, v in out["runs"].items()}
    n, total = len(runs["base"]), {k: sum(p for _, p in v) for k, v in runs.items()}
    assert n >= 5
    assert runs["cut"] == [t for t in runs["base"] if t[0] < cut]
    assert total["base"] - total["cost"] == pytest.approx(n * 3)
    assert total["slippage"] < total["base"]
    assert total["base"] - total["fee"] > n * 2 * 0.0005 * bars["low"].min() * 6 * 0.99


# Each one adds a peek to the plain fixed hold, just before the trade is priced.
PEEKS = {
    "the close of the same day": "c[-1] < o[e]",
    "the close of its own exit bar": "c[min(e + hold, len(s) - 1)] < o[e]",
    "the average of the whole test": "o[e] < bars['close'].mean()",
    "the next day": "(bars.loc[bars['session_date'] > _, 'close'].head(75).mean() or 0) < c[-1]",
    "the volume of the same day": "s['volume'].sum() > 75",
}


@pytest.mark.skipif(not RUNNER_TS.exists(), reason="web app not checked out")
@pytest.mark.parametrize("peek", PEEKS)
def test_a_changed_future_exposes_code_that_reads_ahead(peek, tmp_path):
    line = "        entry = o[e] + slip\n"
    code = dict(_examples())["session_drift"]
    assert line in code
    code = code.replace(line, f"{line}        if {PEEKS[peek]}:\n            continue\n")
    out, _ = _run_idea_script(code, [{"name": "futures", "futures": 10}], tmp_path)
    assert out["ok"], out
    assert out["runs"]["futures"]["futures"]["changed"] > 0


LATE_EXITS = {
    "the highest close of the day": "e + int(c[e:].argmax())",
    "the bar before the day's worst close": "max(e, e + int(c[e:].argmin()) - 1)",
}


@pytest.mark.skipif(not RUNNER_TS.exists(), reason="web app not checked out")
@pytest.mark.parametrize("pick", LATE_EXITS)
def test_an_exit_chosen_with_later_bars_is_exposed_though_every_entry_is_fixed(pick, tmp_path):
    code = f"""
PARAMS = {{}}
def strategy(bars, ex):
    out = []
    for _, s in bars.groupby("session_date", sort=True):
        o, c, ts = s["open"].to_numpy(), s["close"].to_numpy(), list(s["ts"])
        e = 1
        x = {LATE_EXITS[pick]}
        out.append({{"entry_time": ts[e].isoformat(), "exit_time": ts[x].isoformat(), "pnl": c[x] - o[e]}})
    return out
"""
    out, _ = _run_idea_script(code, [{"name": "futures", "futures": 10}], tmp_path)
    assert out["ok"], out
    got = out["runs"]["futures"]["futures"]
    assert got["changed"] > 0


@pytest.mark.skipif(not RUNNER_TS.exists(), reason="web app not checked out")
@pytest.mark.parametrize("peek", ["c[e] < o[e]", "h[e] - o[e] < o[e] - l[e]"])
def test_code_that_picks_entries_with_the_entry_bar_itself_is_told_apart(peek, tmp_path):
    line = "        entry = o[e] + slip\n"
    code = dict(_examples())["session_drift"].replace(line, f"{line}        h, l = s['high'].to_numpy(), s['low'].to_numpy()\n        if {peek}:\n            continue\n")
    out, _ = _run_idea_script(code, [{"name": "futures", "futures": 10}], tmp_path)
    got = out["runs"]["futures"]["futures"]
    assert got["entry_bar"] > 0 and got["changed"] == 0


@pytest.mark.skipif(not RUNNER_TS.exists(), reason="web app not checked out")
def test_the_idea_script_asks_for_the_entry_time(tmp_path):
    code = dict(_examples())["session_drift"].replace('"entry_time": ts[e].isoformat(), ', "")
    out, _ = _run_idea_script(code, [{"name": "base"}], tmp_path)
    assert not out["ok"] and "entry_time" in out["error"]
