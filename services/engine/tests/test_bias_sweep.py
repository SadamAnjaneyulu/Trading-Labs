"""The bulk intraday bias test, on made up bars with answers worked by hand."""
import io
from datetime import date

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import bias_sweep as bias
from engine.lake import Lake, read_bars_csv
from engine.option_orb import charges
from engine.trade_metrics import metrics


def bars(rows):
    head = "datetime,open,high,low,close,volume\n"
    return (head + "".join(f"{t},{o},{max(o, c)},{min(o, c)},{c},0\n" for t, o, c in rows)).encode()


@pytest.fixture
def lake(tmp_path):
    lk = Lake(str(tmp_path / "lake"))
    lk.write_bars(read_bars_csv(bars([
        ("2024-01-02 09:15", 21010, 21011), ("2024-01-02 09:19", 21012, 21012),
        ("2024-01-03 09:15", 21040, 21040), ("2024-01-03 09:19", 21041, 21041),
        ("2024-11-18 09:15", 1, 1),                                             # held back
    ]), "Asia/Kolkata"), "nse", "NIFTY", "1m")
    rows = []
    for day in ("2024-01-02", "2024-01-03"):
        # ATM is 21000 the first day and 21050 the second (the index opens at 21040).
        for strike in (20950, 21000, 21050, 21100):
            for right in "CP":
                for minute, o, c in (("09:15", 100, 100), ("09:19", 100, 90 if right == "C" else 120)):
                    rows.append((pd.Timestamp(f"{day} {minute}", tz="Asia/Kolkata").tz_convert("UTC"),
                                 float(strike), right, o, c))
    t = pa.Table.from_pandas(pd.DataFrame(rows, columns=["ts", "strike", "right", "open", "close"]),
                             preserve_index=False)
    buf = io.BytesIO()
    pq.write_table(t, buf)
    lk.store.put("options/market=nse/underlying=NIFTY/expiry=2024-01-04/data.parquet", buf.getvalue())
    return lk


def net(sold_at, bought_at, lot=65):
    sold, bought = sold_at - 1, bought_at + 1
    return sold - bought - charges(bought, sold, lot)


def test_india_prices_costs_strikes_and_held_days(lake):
    part = bias.india(lake, "NIFTY")
    assert [str(d) for d in part["sessions"]] == ["2024-01-02", "2024-01-03"]
    at = {(c[1], c[3]): i for i, c in enumerate(part["cells"])}
    w = "09:15-09:20"
    assert part["net"][0, at["Sell ATM call", w]] == pytest.approx(net(100, 90), abs=1e-4)
    assert part["net"][0, at["Sell ATM put", w]] == pytest.approx(net(100, 120), abs=1e-4)
    assert part["net"][0, at["Sell ATM call and put", w]] == pytest.approx(net(100, 90) + net(100, 120), abs=1e-4)
    # 2 strikes out on the first day is 21100 and 20900; 20900 is not stored, so the put and the pair are left out.
    assert np.isfinite(part["net"][0, at["Sell OTM2 call", w]])
    assert np.isnan(part["net"][0, at["Sell OTM2 put", w]])
    assert np.isnan(part["net"][0, at["Sell OTM2 call and put", w]])
    # The second day's money is 21050, so 2 strikes out below it is stored.
    assert np.isfinite(part["net"][1, at["Sell OTM2 put", w]])
    cov = part["coverage"]
    assert cov["second_pricing_checked"] > 0 and cov["second_pricing_differences"] == 0


def test_us_both_sides(tmp_path):
    lk = Lake(str(tmp_path / "lake"))
    lk.write_bars(read_bars_csv(bars([("2022-01-04 09:30", 4000, 4001), ("2022-01-04 09:34", 4001, 4006),
                                      ("2022-01-05 09:30", 4000, 4000), ("2022-01-05 09:34", 4000, 3990)]),
                                "America/New_York"), "cme", "ES_RAW", "1m")
    part = bias.us(lk, "ES")
    at = {(c[1], c[3]): i for i, c in enumerate(part["cells"])}
    cost = 1 + 5.14 / 50
    assert part["net"][0, at["Buy the future", "09:30-09:35"]] == pytest.approx(6 - cost, abs=1e-4)
    assert part["net"][1, at["Sell the future", "09:30-09:35"]] == pytest.approx(10 - cost, abs=1e-4)


def test_grid_metrics_match_the_desk_and_weekdays_keep_every_session():
    sessions = [date(2024, 1, d) for d in (1, 2, 3, 4, 5, 8, 9, 10, 11, 12)]
    rng = np.random.default_rng(1)
    pnl = rng.normal(2, 10, (len(sessions), 3))
    pnl[3, 1] = np.nan
    part = {"sessions": sessions, "cells": [("X", "s", 5, str(i)) for i in range(3)],
            "net": pnl, "gross": pnl + 1, "base": np.full_like(pnl, 100.0)}
    table, found = bias.summarise(part)
    assert found["metric_differences"] == 0 and found["rows"] == 18
    got = table[(table["day"] == "Monday") & (table["window"] == "0")].iloc[0]
    own = metrics(pd.DataFrame({"day": [sessions[0], sessions[5]], "pnl_points": pnl[[0, 5], 0], "base": [100.0, 100.0]}),
                  sessions)
    assert got["sharpe"] == pytest.approx(own["sharpe"]) and got["trades_per_day"] == pytest.approx(0.2)


def test_luck_finds_some_winners_in_pure_noise():
    x = np.random.default_rng(2).normal(0, 1, (250, 200))
    out = bias.luck(x, draws=50)
    assert out["passed_typical"] > 5 and out["best_95"] > out["best_typical"] > 1


def test_report_lists_the_rows_above_the_bar():
    sessions = [date(2024, 1, d) for d in (1, 2, 3, 4, 5, 8, 9, 10, 11, 12)]
    pnl = np.tile(np.array([[2.0], [1.0]]), (5, 1))
    table, found = bias.summarise({"sessions": sessions, "cells": [("X", "s", 5, "09:15-09:20")],
                                   "net": pnl, "gross": pnl, "base": np.full_like(pnl, 100.0)})
    text = bias.report(table, {"X": found})
    assert "ROWS ABOVE SHARPE 1 AFTER COSTS: 6 of 6" in text
    assert "X|s|5|09:15-09:20|All|10|100.0|nan|" in text and "|15.00|0.00|1.00" in text
    wide = bias.week(table)
    assert len(wide) == 1 and list(wide.columns[4:]) == list(bias.VIEWS)
    assert bias.week_text(wide).splitlines()[2].startswith("w|X|s|5|09:15-09:20|")
