"""The chat agent's fixed test (eval/agent_eval.py): its separate answers agree with the tested tools on made-up
prices, and its marking tells a right answer from a wrong one."""
import io
import sys
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import agent_backtest as bt
from engine.lake import Lake, read_bars_csv
from engine.option_orb import charges

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "eval"))
import agent_eval  # noqa: E402

DAYS = ["2020-01-06", "2020-01-07", "2023-01-02", "2023-01-05", "2023-02-01", "2023-12-29", "2024-03-04"]
TIMES = pd.date_range("2000-01-01 09:15", "2000-01-01 15:29", freq="1min").strftime("%H:%M")


@pytest.fixture(scope="module")
def lake(tmp_path_factory):
    lk = Lake(str(tmp_path_factory.mktemp("lake")))
    rng = np.random.default_rng(1)
    for symbol, level in (("NIFTY", 10000), ("BANKNIFTY", 20000), ("INDIAVIX", 15)):
        rows = ["datetime,open,high,low,close,volume"]
        for d in ["2019-12-31", *DAYS]:
            for t in TIMES:
                o, c = level * (1 + rng.normal(0, 0.002, 2))
                rows.append(f"{d} {t}:00,{o:.2f},{max(o, c):.2f},{min(o, c):.2f},{c:.2f},0")
        lk.write_bars(read_bars_csv("\n".join(rows).encode(), "Asia/Kolkata"), "nse", symbol, "1m")
    for symbol, level, step in (("NIFTY", 10000, 50), ("BANKNIFTY", 20000, 100)):
        strikes = [float(level + step * i) for i in range(-8, 9)]
        for d in DAYS:
            n = len(TIMES) * len(strikes) * 2
            ts = pd.to_datetime([f"{d} {t}" for t in TIMES]).tz_localize("Asia/Kolkata").tz_convert("UTC")
            tab = pa.table({"ts": pa.array(ts.repeat(len(strikes) * 2), pa.timestamp("us", tz="UTC")),
                            "strike": np.tile(np.repeat(strikes, 2), len(TIMES)),
                            "right": ["C", "P"] * (n // 2),
                            "open": rng.uniform(100, 112, n).round(2), "close": rng.uniform(100, 112, n).round(2)})
            buf = io.BytesIO()
            pq.write_table(tab, buf)
            lk.store.put(f"options/market=nse/underlying={symbol}/expiry={d}/data.parquet", buf.getvalue())
    return lk


@pytest.fixture(scope="module")
def ref(lake):
    return agent_eval.references(lake, charges)


def test_the_separate_answers_agree_with_the_tested_tools(lake, ref):
    wins = bt.windows("09:15", "15:30", 15)
    trades, sessions, missing = bt.option_trades(lake, "nse", "NIFTY", "2020-01-01", "2024-11-15", wins, ["C", "P"], "sell")
    assert missing == 0
    tab = bt.table(trades, sessions, ["right", "window"])
    for right, start in (("C", "09:15"), ("P", "12:00"), ("C", "15:15")):
        got = tab[(tab["right"] == right) & tab["window"].str.startswith(start)].iloc[0]
        want = ref["grid"][(right, agent_eval.mins(start))]["net"]
        assert got["total_trades"] == want["trades"] == len(DAYS)
        for a, b in (("win_rate", "win"), ("profit_factor", "pf"), ("sharpe", "sharpe"), ("return_pct", "return"),
                     ("max_drawdown_pct", "drawdown")):
            assert got[a] == pytest.approx(want[b], nan_ok=True), (right, start, a)


def test_marking_passes_the_tools_table_and_fails_a_wrong_one(lake, ref):
    cases = {c["name"]: c for c in agent_eval.cases(ref)}
    assert len(cases) == 21
    wins = bt.windows("09:15", "15:30", 15)
    trades, sessions, _ = bt.option_trades(lake, "nse", "NIFTY", "2020-01-01", "2024-11-15", wins, ["C", "P"], "sell")
    answer = bt.markdown(bt.table(trades, sessions, ["right", "window"]), ["right", "window"], True)
    mark = cases["every 15 minute window"]["mark"]
    assert all(mark(answer, []).values())
    free, *_ = bt.option_trades(lake, "nse", "NIFTY", "2020-01-01", "2024-11-15", wins, ["C", "P"], "sell",
                                cost_points=0.0)
    marks = mark(bt.markdown(bt.table(free, sessions, ["right", "window"]), ["right", "window"]), [])
    assert not any(v for k, v in marks.items() if k.startswith("costs charged"))
    assert not all(mark("I could not run it.", []).values())
    assert cases["held back day"]["mark"]("That day is held back for the final exam.", [])["says it is held back"]
    assert not cases["data we do not have"]["mark"]("Gold rose 13.1% in 2023.", [])["says there is none"]
