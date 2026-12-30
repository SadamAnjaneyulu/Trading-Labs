"""The time grid must give the single study's numbers at the single study's times."""
from datetime import date, timedelta

import numpy as np
import pytest

from engine import overnight_grid as g
from engine.option_orb import Day
from engine.overnight_study import Rule, run
from engine.put_window_study import minute_of

EPOCH = date(1970, 1, 1)
DAYS = [date(2024, 1, 1) + timedelta(days=i) for i in (0, 1, 2, 3, 4, 7, 8)]
EXPIRY = date(2024, 1, 11)


def n(d):
    return (d - EPOCH).days


def market(seed=3):
    rng = np.random.default_rng(seed)
    m = np.arange(375)
    index, futures, chain = [], {}, {}
    for d in DAYS:
        p = 21_700 + np.cumsum(rng.normal(0, 2, 375))
        index.append(Day(n(d), m, p, p, p, p))
        futures[n(d)] = Day(n(d), m, p + 40, p + 40, p + 40, p + 40)
        legs = {}
        for k in range(21_000, 22_450, 50):
            for right in ("C", "P"):
                o = np.maximum((p - k) if right == "C" else (k - p), 0) + 100
                legs[float(k), right] = (m, o, o, o)
        chain[n(d)] = legs
    return index, {date(2024, 1, 25): futures}, [EXPIRY], lambda e: chain


def test_the_grid_matches_the_single_study():
    rule = Rule(exits=("09:20",))
    grid = g.build(rule, *market())
    single = run(rule, *market())
    i, j = g.BUY.index(minute_of("15:20")), g.SELL.index(minute_of("09:20"))
    for x in single["results"]:
        times = 1 if x["slippage"] in (0.5, 1.0) and (x["instrument"] == "futures") == (x["slippage"] == 1.0) else 2
        got = g.seven(rule, grid, grid.net[x["instrument"], times], i, j, grid.sessions[0], grid.sessions[-1])
        assert got == pytest.approx(x["all"])
    assert len(g.BUY) * len(g.SELL) == 1830


def test_fast_sharpe_is_the_engines_sharpe():
    rule = Rule()
    grid = g.build(rule, *market())
    length = int(np.busday_count(grid.sessions[0], grid.sessions[-1] + timedelta(days=1)))
    fast = g.sharpes(grid.net["options", 1].reshape(len(grid.days), -1), length).reshape(len(g.BUY), len(g.SELL))
    for i, j in ((0, 0), (7, 30), (29, 60)):
        want = g.seven(rule, grid, grid.net["options", 1], i, j, grid.sessions[0], grid.sessions[-1])["sharpe"]
        assert fast[i, j] == pytest.approx(want)


def test_report_prints_every_pair_and_the_checks(capsys, monkeypatch):
    monkeypatch.setattr(g, "BUY", g.BUY[:3])
    monkeypatch.setattr(g, "SELL", g.SELL[:4])
    monkeypatch.setattr(g, "PICK_UNTIL", date(2024, 1, 4))
    monkeypatch.setattr(g, "SHUFFLES", 20)
    rule = Rule()
    g.report(rule, g.build(rule, *market()))
    out = capsys.readouterr().out.splitlines()
    assert sum(1 for x in out if x.startswith("CSV,options")) == 2 * 12
    assert sum(1 for x in out if x.startswith("CSV,futures")) == 2 * 12
    assert any("picked on 2020-23" in x for x in out) and any("luck test" in x for x in out)
