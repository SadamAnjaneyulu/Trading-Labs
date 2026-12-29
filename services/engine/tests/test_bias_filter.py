"""The winners' filter, on made up numbers worked by hand."""
from datetime import date, timedelta

import numpy as np
import pytest

from engine import bias_filter as flt
from engine import bias_sweep as bias
from engine import window_study as ws
from engine.lake import Lake, read_bars_csv
from engine.trade_metrics import metrics


def test_neighbour_windows_stay_inside_the_session():
    assert flt.CHECKS[2:] == ("length shorter", "length longer", "start -5", "start -1", "start +1", "start +5")
    assert flt.checked_windows(0, 5, 375) == [None, (15, 0), None, None, (5, 1), (5, 5)]
    assert flt.checked_windows(315, 60, 375) == [(30, 315), None, (60, 310), (60, 314), None, None]
    assert (5, 1) in flt.needed(375) and (15, 5) in flt.needed(375) and all(a + n <= 375 for n, a in flt.needed(375))


def test_neighbour_cells_are_the_right_ones():
    cells = [("NIFTY", bias.name_of(k, legs), n, bias.label(a, n, 555))
             for k, legs in bias.STRATEGIES for n, a in flt.needed(375)]
    base, near = flt.neighbours(cells, 375, 555)
    row = next(r for r, i in enumerate(base) if cells[i][1:] == ("Sell OTM1 call", 15, "09:30-09:45"))
    got = [None if j < 0 else cells[j][1:] for j in near[row]]
    assert got == [("Sell ATM call", 15, "09:30-09:45"), ("Sell OTM2 call", 15, "09:30-09:45"),
                   ("Sell OTM1 call", 5, "09:30-09:35"), ("Sell OTM1 call", 30, "09:30-10:00"),
                   ("Sell OTM1 call", 15, "09:25-09:40"), ("Sell OTM1 call", 15, "09:29-09:44"),
                   ("Sell OTM1 call", 15, "09:31-09:46"), ("Sell OTM1 call", 15, "09:35-09:50")]
    atm = next(r for r, i in enumerate(base) if cells[i][1:] == ("Sell ATM call", 5, "09:15-09:20"))
    assert list(near[atm][[0, 2, 4, 5]]) == [-1, -1, -1, -1]
    assert len(base) == 12 * len(bias.windows(375))


def part(pattern: dict[int, np.ndarray], days: int = 40) -> tuple[dict, list]:
    """ES shaped: every needed window of one side. pattern[start] is the daily points of 5 minute windows there."""
    sessions = [date(2024, 1, 1) + timedelta(days=i) for i in range(days)]
    wins = flt.needed(60)
    cells = [("ES", "Buy the future", n, bias.label(a, n, 570)) for n, a in wins]
    good = np.tile([3.0, 1.0], days // 2)
    net = np.stack([pattern.get(a, good) if n == 5 else good for n, a in wins], axis=1).astype(np.float32)
    return {"sessions": sessions, "cells": cells, "net": net, "gross": net, "base": np.full_like(net, 100.0)}, wins


def test_a_winner_falls_when_one_neighbour_or_one_half_loses():
    days = 40
    good = np.tile([3.0, 1.0], days // 2)
    faint = np.tile([1.05, -1.0], days // 2)                  # makes money, Sharpe under 1
    late = np.concatenate([good[:20] * 4, -good[20:]])        # wins overall, loses the second half
    p, _ = part({1: -good, 20: late, 6: faint})
    table, found = flt.analyse(p, 60, 570, draws=20)
    at = {(r["minutes"], r["window"], r["day"]): r for r in table.to_dict("records")}
    first = at[5, "09:30-09:35", "All days"]                  # its start +1 neighbour loses
    assert not first["survives money"] and first["start +1 return"] < 0
    assert not at[5, "09:50-09:55", "All days"]["survives money"]          # second half loses
    assert not at[5, "09:50-09:55", "All days"]["money second half"]
    clean = at[5, "09:40-09:45", "All days"]
    assert clean["survives money"] and clean["survives sharpe"] and clean["trades"] == days
    # 09:35 has a neighbour (start +1) that makes money with a Sharpe under 1.
    edge = at[5, "09:35-09:40", "All days"]
    assert edge["survives money"] and not edge["survives sharpe"] and 0 < edge["start +1 sharpe"] < 1
    assert found["metric_checks"] > 0 and found["metric_differences"] == 0
    assert found["survivors"]["money"] <= found["winners"] and found["survivors"]["sharpe"] <= found["survivors"]["money"]
    own = metrics_of(clean, p)
    assert clean["sharpe"] == pytest.approx(own["sharpe"], rel=1e-5)
    assert "f|ES|Buy the future|5|09:40-09:45|All|" in flt.lines(table)


def metrics_of(rec: dict, p: dict) -> dict:
    import pandas as pd
    j = p["cells"].index(("ES", "Buy the future", rec["minutes"], rec["window"]))
    return metrics(pd.DataFrame({"day": p["sessions"], "pnl_points": p["net"][:, j].astype(float),
                                 "base": p["base"][:, j].astype(float)}), p["sessions"])


def test_luck_on_noise_and_the_past_picks():
    rng = np.random.default_rng(3)
    days = 600
    sessions = [date(2022, 1, 1) + timedelta(days=i) for i in range(days)]
    wins = flt.needed(60)
    cells = [("ES", "Buy the future", n, bias.label(a, n, 570)) for n, a in wins]
    net = rng.normal(0, 1, (days, len(wins))).astype(np.float32)
    p = {"sessions": sessions, "cells": cells, "net": net, "gross": net, "base": np.full_like(net, 100.0)}
    table, found = flt.analyse(p, 60, 570, draws=50)
    assert found["luck"]["winner"]["typical"] >= found["luck"]["money"]["typical"] >= found["luck"]["sharpe"]["typical"]
    assert [y["year"] for y in found["past"]] == [2023]
    y = found["past"][0]
    assert 0 <= y["picked_made_money"] <= y["picked"] <= y["all_rows"] == 6 * len(bias.windows(60))


def test_us_prices_shifted_windows(tmp_path):
    rows = "datetime,open,high,low,close,volume\n" + "".join(
        f"2022-01-04 09:{m:02d},{4000 + m},{4100},{3900},{4000 + m + 0.5},0\n" for m in range(30, 45))
    lk = Lake(str(tmp_path / "lake"))
    lk.write_bars(read_bars_csv(rows.encode(), "America/New_York"), "cme", "ES_RAW", "1m")
    out = bias.us(lk, "ES", wins=[(5, 0), (5, 1), (5, 5)])
    at = {(c[1], c[3]): i for i, c in enumerate(out["cells"])}
    assert sorted(w for s, w in at if s == "Buy the future") == ["09:30-09:35", "09:31-09:36", "09:35-09:40"]
    assert out["gross"][0, at["Buy the future", "09:31-09:36"]] == pytest.approx(4035.5 - 4031)
