"""Weekday combinations, on made up numbers."""
from datetime import date, timedelta

import numpy as np
import pytest

from engine import bias_days as days_
from engine import bias_filter as flt
from engine import bias_sweep as bias


def part(days=600, edge=0.0, seed=4):
    rng = np.random.default_rng(seed)
    sessions = [d for d in (date(2022, 1, 3) + timedelta(days=i) for i in range(days * 2)) if d.weekday() < 5][:days]
    wins = flt.needed(60)
    cells = [("ES", "Buy the future", n, bias.label(a, n, 570)) for n, a in wins]
    net = rng.normal(0, 1, (days, len(wins)))
    monday = np.array([d.weekday() == 0 for d in sessions])
    net[monday] += edge
    net = net.astype(np.float32)
    return {"sessions": sessions, "cells": cells, "net": net, "gross": net, "base": np.full_like(net, 100.0)}


def test_day_sets():
    assert len(days_.NAMES) == 31 and len(set(days_.NAMES)) == 31
    assert days_.NAMES[0] == "Mon" and days_.NAMES[-1] == "All days" and "Tue+Wed+Thu" in days_.NAMES


def test_set_numbers_match_the_column_by_column_ones():
    p = part(edge=1.5)
    table, found = days_.analyse(p, 60, 570, draws=100)
    assert found["rows_tried"] == 31 * len(bias.windows(60)) and found["metric_differences"] == 0
    assert found["winners"] >= found["passed_checks"] >= found["beat_luck"]
    # A real Monday edge is found, on Monday alone, and beats luck.
    top = days_.closest(table).iloc[0]
    assert top["days"] == "Mon" and top["beats_luck"] and top["sharpe"] > found["luck_bar"]
    assert "d|ES|Buy the future|" in days_.lines(table)
    picked = [r for r in found["past"] if r["rule"] == "positive days"]
    assert picked and all(r["with_a_day_cut"] <= r["picked"] for r in picked)


def test_weekend_sessions_count_only_in_all_days():
    p = part(days=200)
    p["sessions"][7] = p["sessions"][7] - timedelta(days=p["sessions"][7].weekday() + 2)      # a Saturday
    assert p["sessions"][7].weekday() == 5
    good = np.tile([3.0, 1.0], 100).astype(np.float32)
    p["net"] = np.repeat(good[:, None], p["net"].shape[1], axis=1)
    table, found = days_.analyse(p, 60, 570, draws=20)
    assert found["metric_differences"] == 0
    one = table[(table["window"] == "09:30-09:35") & (table["minutes"] == 5)].set_index("days")
    assert one.at["All days", "trades"] == 200
    assert sum(one.at[n, "trades"] for n in ("Mon", "Tue", "Wed", "Thu", "Fri")) == 199


def test_noise_rarely_beats_the_luck_bar():
    table, found = days_.analyse(part(seed=9), 60, 570, draws=200)
    assert found["winners"] > 0 and found["beat_luck"] <= 2
    x = np.random.default_rng(1).normal(0, 1, (250, 20))
    weekday = np.arange(250) % 5
    best = days_.luck_best(x, weekday, draws=50, chunk=7)
    assert np.allclose(best, days_.luck_best(x, weekday, draws=50, chunk=20))
    assert np.median(best) > 1
