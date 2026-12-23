"""The look ahead tests that run beside AI written code (apps/web/src/lib/codeRunner.ts).

The harnesses are Python held in the web app, so they are read out of it and run here on made up bars. A known way of
peeking that stops being caught fails here.
"""
import json
import math
import random
import re
import subprocess
import sys
from pathlib import Path

RUNNER = (Path(__file__).resolve().parents[3] / "apps" / "web" / "src" / "lib" / "codeRunner.ts").read_text()


def _bars(sessions=60, per=75) -> str:
    random.seed(3)
    rows, px = ["ts,session_date,open,high,low,close,volume"], 100.0
    for d in range(sessions):
        day = f"2024-{1 + d // 28:02d}-{1 + d % 28:02d}"
        px *= math.exp(random.gauss(0, 0.012))
        for i in range(per):
            m, o = 225 + 5 * i, px
            px = o * math.exp(random.gauss(0, 0.0015))
            hi, lo = max(o, px) * (1 + abs(random.gauss(0, 0.0004))), min(o, px) * (1 - abs(random.gauss(0, 0.0004)))
            rows.append(f"{day}T{m // 60:02d}:{m % 60:02d}:00Z,{day},{o},{hi},{lo},{px},{1000 + random.random() * 500}")
    return "\n".join(rows)


def _run(tmp_path: Path, name: str, code: str, out: str, **files) -> dict:
    body = RUNNER.split(f"const {name} = `", 1)[1].split("`;", 1)[0].replace("\\\\", "\\")
    for f, text in {"bars.csv": _bars(), "strategy.py": code, "harness.py": body, **files}.items():
        (tmp_path / f).write_text(text)
    subprocess.run([sys.executable, "harness.py"], cwd=tmp_path, check=True, timeout=200)
    assert not (tmp_path / "bars.csv").exists()
    return json.loads((tmp_path / out).read_text())


def _within_day(tmp_path: Path, code: str) -> dict:
    jobs = [{"name": "within day", "futures": 6}]
    r = _run(tmp_path, "JOBS_HARNESS", code, "jobs_out.json", **{"execution.json": "{}", "params.json": "{}", "jobs.json": json.dumps(jobs)})
    assert r["ok"], r
    return r["runs"]["within day"]["futures"]


def _strategy(side: str) -> str:
    return f"""def strategy(bars, ex):
    out = []
    for _, g in bars.groupby('session_date'):
        side = 1 if {side} else -1
        out.append({{'entry_time': g.ts.iloc[3], 'exit_time': g.ts.iloc[-1], 'pnl': float((g.close.iloc[-1] - g.open.iloc[3]) * side) - 0.01}})
    return out
"""


def test_a_side_picked_with_the_days_close_is_caught(tmp_path):
    f = _within_day(tmp_path, _strategy("g.close.iloc[-1] > g.open.iloc[0]"))
    assert f["two_way"] == f["probes"] // 2 > 0, f


def test_a_side_picked_before_the_entry_passes(tmp_path):
    f = _within_day(tmp_path, _strategy("g.close.iloc[2] > g.open.iloc[0]"))
    assert f["probes"] > 0 and (f["changed"], f["entry_bar"], f["two_way"]) == (0, 0, 0), f


def test_an_honest_long_with_a_target_is_not_taken_for_a_picked_side(tmp_path):
    # A target close to the fill is inside the entry bar's own high, which the collapsing path must not keep.
    code = """def strategy(bars, ex):
    out = []
    for _, g in bars.groupby('session_date'):
        rest = g.iloc[3:]
        fill = float(rest.open.iloc[0])
        hit = rest[rest.high >= fill * 1.0002]
        leave, when = (fill * 1.0002, hit.ts.iloc[0]) if len(hit) else (float(rest.close.iloc[-1]), rest.ts.iloc[-1])
        out.append({'entry_time': rest.ts.iloc[0], 'exit_time': when, 'pnl': leave - fill - 0.001})
    return out
"""
    f = _within_day(tmp_path, code)
    assert f["probes"] > 0 and (f["changed"], f["two_way"]) == (0, 0), f


def test_a_side_picked_for_a_fill_at_the_bars_close_is_caught(tmp_path):
    code = """def strategy(bars, ex):
    out = []
    for _, g in bars.groupby('session_date'):
        side = 1 if g.close.iloc[-1] > g.close.iloc[3] else -1
        out.append({'entry_time': g.ts.iloc[3], 'exit_time': g.ts.iloc[-1], 'pnl': float((g.close.iloc[-1] - g.close.iloc[3]) * side) - 0.01})
    return out
"""
    f = _within_day(tmp_path, code)
    assert f["two_way"] > 0, f


def _condition(tmp_path: Path, expression: str) -> dict:
    code = f"def condition(bars):\n    c = bars.close\n    return {expression}\n"
    return _run(tmp_path, "CONDITION_HARNESS", code, "events.json")


def test_a_condition_that_reads_a_missing_next_bar_as_an_answer_is_caught(tmp_path):
    r = _condition(tmp_path, "(c < bars.open * 0.997) & ~(c.shift(-1) < c)")
    assert not r["ok"] and "looks ahead" in r["error"], r


def test_an_honest_condition_passes(tmp_path):
    r = _condition(tmp_path, "c > c.rolling(20).mean()")
    assert r["ok"] and r["events"], r


def test_every_harness_removes_the_bar_file():
    reads = len(re.findall(r'read_csv\("bars\.csv"\)', RUNNER))
    assert reads == RUNNER.count('os.remove("bars.csv")') > 0
