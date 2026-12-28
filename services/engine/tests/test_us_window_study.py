"""The 5 minute window study, on made up bars with answers worked by hand."""
import pandas as pd
import pytest

from engine import us_window_study as study


def bars(day: str, rows: list[tuple[str, float, float]]) -> pd.DataFrame:
    ts = [pd.Timestamp(f"{day} {t}", tz="America/New_York").tz_convert("UTC") for t, _, _ in rows]
    return pd.DataFrame({"ts": ts, "open": [o for _, o, _ in rows], "close": [c for _, _, c in rows]})


def test_entry_exit_costs_and_days():
    frame = pd.concat([
        # Tuesday: two full windows, and a third with no last minute, which is left out.
        bars("2022-01-04", [("09:30", 4000, 4001), ("09:34", 4001, 4006), ("09:35", 4006, 4006),
                            ("09:39", 4005, 4002), ("09:40", 4002, 4002), ("16:00", 1, 1)]),
        bars("2022-01-17", [("09:30", 1, 1), ("09:34", 1, 1)]),                 # the exchange was closed
        bars("2022-11-25", [("12:55", 100, 100), ("12:59", 100, 101), ("13:00", 1, 1), ("13:04", 1, 1)]),
    ], ignore_index=True)
    sessions, trades = study.sessions_and_trades(frame, "ES")
    assert [str(d) for d in sessions] == ["2022-01-04", "2022-11-25"]
    got = {(str(r.day), r.window): (r.open, r.close) for r in trades.itertuples()}
    assert got == {("2022-01-04", "09:30-09:35"): (4000, 4006), ("2022-01-04", "09:35-09:40"): (4006, 4002),
                   ("2022-11-25", "12:55-13:00"): (100, 101)}
    cost = 2 * 0.5 + 5.14 / 50
    assert study.cost_points("ES") == pytest.approx(cost)
    assert study.cost_points("NQ") == pytest.approx(1 + 5.14 / 20)

    tab = study.table(sessions, trades, "ES")
    row = tab[(tab.window == "09:30-09:35") & (tab.day == "Tuesday")].iloc[0]
    assert (row.trades, row.win, row.trades_per_day) == (1, 100.0, 1.0)
    assert row["return"] == pytest.approx((6 - cost) / 4000 * 100)
    assert row.gross_return == pytest.approx(6 / 4000 * 100)
    every = tab[(tab.window == "09:35-09:40") & (tab.day == "All days")].iloc[0]
    assert (every.trades, every.win, every.trades_per_day) == (1, 0.0, 0.5)
    assert every.gross_return == pytest.approx(-4 / 4006 * 100)
    assert tab[(tab.window == "09:30-09:35") & (tab.day == "Monday")].iloc[0].trades == 0
    assert study.check(frame, tab, "ES") == 0
    wrong = tab.copy()
    wrong.loc[wrong.index[0], "trades"] += 1
    assert study.check(frame, wrong, "ES") == 1
