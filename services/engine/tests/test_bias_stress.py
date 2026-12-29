"""The attack on the rows that beat luck, on made up numbers."""
from datetime import date, timedelta

import numpy as np

from engine import bias_stress as stress
from engine import bias_sweep as bias


def made(days=40):
    sessions = [d for d in (date(2024, 10, 1) + timedelta(days=i) for i in range(days * 2)) if d.weekday() < 5][:days]
    wins = [(60, a) for a in stress.STARTS.values()]
    cells = [("SENSEX", stress.STRATEGY, n, bias.label(a, n, 555)) for n, a in wins]
    net = np.ones((days, 3), dtype=np.float32)
    net[:, 1] = 2
    net[0] = 100
    return {"sessions": sessions, "cells": cells, "net": net, "base": np.full_like(net, 100.0),
            "to_expiry": np.arange(days) % 5}


def test_report_reads_the_right_columns_days_and_periods():
    p = made()
    end = p["sessions"][19]
    worse = p | {"net": p["net"] - 3}
    lines = stress.report({1.0: p, 2.0: worse, 3.0: worse}, end).split("\n")
    rows = {tuple(x[1:4]): x[4:] for x in (line.split("|") for line in lines) if x[0] == "s"}
    assert rows["All days", "as tested", "choosing"][0] == "20.00" and rows["All days", "as tested", "new"][0] == "20.00"
    assert rows["All days", "as tested", "choosing"][4] == "119.00"                # 100 once and 1 nineteen times
    assert rows["All days", "1 min later", "new"][4] == "40.00"
    assert rows["All days", "slippage 2", "new"][4] == "-40.00"
    assert rows["All days", "without best 5", "choosing"][4] == "15.00"
    assert rows["0d+3d", "as tested", "new"][0] == "8.00"                          # two days in every five
    assert any(line.startswith("h|All days|2024H2|") for line in lines)
