"""Sessions to expiry and the held-back days, on made up numbers."""
from datetime import date

import numpy as np
import pytest

from engine import bias_days as days_
from engine import bias_oos as oos
from engine import bias_sweep as bias

from test_bias_days import part
from test_bias_sweep import lake                                            # noqa: F401  (fixture)


def with_expiry(p):
    p["symbol"] = "NIFTY"
    p["to_expiry"] = np.arange(len(p["sessions"])) % 5
    return p


def test_sessions_to_expiry(lake):                                          # noqa: F811
    # Two sessions, 2 and 3 January, both trading the 4 January expiry: 2 and 1 sessions left.
    got = bias.india(lake, "NIFTY")["to_expiry"]
    assert got.tolist() == [2, 1]


def test_names():
    assert oos.LEFT_NAMES[0] == "0d" and oos.LEFT_NAMES[-1] == "All days" and "0d+4d+" in oos.LEFT_NAMES


def test_rows_are_chosen_on_the_earlier_days_only():
    p = with_expiry(part(edge=1.5))
    choose = np.arange(len(p["sessions"])) < 400
    table, found = oos.test_market(p, choose, 60, 570, draws=100)
    assert found["choosing"]["sessions"] == 400 and found["new"]["sessions"] == 200
    assert found["metric_differences"] == 0 and found["frozen"] == len(table)
    assert found["weekday"]["new_passed"]["rows"] == (table["kind"] == "weekday").sum()
    # The planted Monday edge is on the new days too, and is found there.
    top = table[table["kind"] == "weekday"].sort_values("old_sharpe", ascending=False).iloc[0]
    assert top["days"] == "Mon" and top["beats_luck"] and top["sharpe"] > found["luck_bar_new"]
    # Changing only the new days changes nothing about what was chosen.
    q = with_expiry(part(edge=1.5))
    q["net"][400:] = -q["net"][400:]
    other, again = oos.test_market(q, choose, 60, 570, draws=100)
    same = ["kind", "strategy", "minutes", "window", "days", "old_sharpe", "old_trades"]
    assert table[same].equals(other[same]) and again["weekday"]["choosing"] == found["weekday"]["choosing"]
    assert other[other["days"] == "Mon"]["return"].max() < 0
    assert "o|NIFTY|w|Buy the future|" in oos.lines(table) and "|e|" in oos.lines(table)


def test_luck_bar_is_the_one_row_case_of_the_full_search():
    x = np.random.default_rng(1).normal(0, 1, (250, 20))
    assert 1 < oos.luck_bar(x, draws=200) < 6
    assert oos.luck_bar(x[:, :0]) is None
