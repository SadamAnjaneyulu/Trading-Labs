"""Replay rolling US futures prop evaluation attempts on minute OHLC bars."""

from typing import NamedTuple

import numpy as np


class _TradeMarks(NamedTuple):
    opens: np.ndarray
    best: np.ndarray
    worst: np.ndarray
    close: float


class _Result(NamedTuple):
    balance: float = 0.0
    winning_trades: int = 0
    passed: bool = False
    failed: bool = False
    ambiguous: bool = False


def _replay_day(trades, initial, dollars_per_point, target, daily, trailing):
    balance, winners = initial.balance, initial.winning_trades
    # Each attempt starts at zero, so a losing first day cannot lower the EOD high-water.
    floor = max(balance - daily, max(0.0, balance) - trailing)
    for trade in trades:
        upper = (target - balance) / dollars_per_point
        lower = (balance - floor) / dollars_per_point
        end = len(trade.opens)
        win = np.searchsorted(trade.best, upper) if trade.best[-1] >= upper else end
        loss = np.searchsorted(trade.worst, lower) if trade.worst[-1] >= lower else end

        if win < loss:
            return _Result(balance, winners + 1, passed=True)
        if loss < win:
            return _Result(balance, winners, failed=True)
        if win < end:
            # The open is observed first. Otherwise assume the adverse extreme came first.
            if trade.opens[win] >= upper:
                return _Result(balance, winners + 1, passed=True)
            return _Result(balance, winners, failed=True, ambiguous=bool(trade.opens[win] > -lower))

        balance += trade.close * dollars_per_point
        winners += trade.close > 0
    return _Result(balance, winners)


def _summarize(size, horizon, results, active, no_trade_days):
    active_starts = sum(active)
    passes = sum(result.passed for result in results)
    failures = sum(result.failed for result in results)
    ambiguous = sum(result.ambiguous for result in results)
    active_passes = sum(result.passed for result, had_signal in zip(results, active) if had_signal)
    active_failures = sum(result.failed for result, had_signal in zip(results, active) if had_signal)
    active_ambiguous = sum(result.ambiguous for result, had_signal in zip(results, active) if had_signal)
    return {
        "size": int(size),
        "horizon": horizon,
        "starts": len(results),
        "active": active_starts,
        "no_trade_days": no_trade_days,
        "no_trade_starts": len(results) - active_starts,
        "passes": passes,
        "failures": failures,
        "unresolved": len(results) - passes - failures,
        "active_passes": active_passes,
        "active_failures": active_failures,
        "active_unresolved": active_starts - active_passes - active_failures,
        "ambiguous": ambiguous,
        "active_ambiguous": active_ambiguous,
        "optimistic_passes": passes + ambiguous,
        "active_optimistic_passes": active_passes + active_ambiguous,
        "passes_one_winning_trade": sum(bool(result.passed and result.winning_trades == 1) for result in results),
        "passes_two_winning_trades": sum(bool(result.passed and result.winning_trades == 2) for result in results),
    }


def simulate(grid, trades, point_value, cost, sizes=(5, 10, 20, 40), target=3000, daily=1000, trailing=2000):
    """Return aggregate one- and two-session attempts for each micro contract count.

    Grid rows are consecutive sessions and columns are minutes. Enter at the
    specified minute's open and close at the specified exit minute's close if
    no barrier is touched first. Round-trip cost in points applies to every mark.
    The daily loss limit resets each session and the trailing floor ratchets at
    session close. Active starts are those with at least one trade on the first
    session. Ambiguous counts are losses that become passes with favorable-first
    ordering of an unobserved intrabar path.
    """
    opens, highs, lows, closes = (np.asarray(field, dtype=float) for field in grid)
    by_day = [[] for _ in opens]
    for day, entry, exit_, side in trades:
        window = slice(entry, exit_ + 1)
        entry_price = opens[day, entry]
        favorable, adverse = (highs, lows) if side == 1 else (lows, highs)
        by_day[day].append(_TradeMarks(
            (opens[day, window] - entry_price) * side - cost,
            np.maximum.accumulate((favorable[day, window] - entry_price) * side - cost),
            np.maximum.accumulate((adverse[day, window] - entry_price) * -side + cost),
            float((closes[day, exit_] - entry_price) * side - cost),
        ))

    active = [bool(day) for day in by_day]
    no_trade_days = len(active) - sum(active)
    summaries = []
    for size in sizes:
        dollars_per_point = size * point_value
        one_day = [_replay_day(day, _Result(), dollars_per_point, target, daily, trailing) for day in by_day]
        two_days = [
            result if result.passed or result.failed else
            _replay_day(next_day, result, dollars_per_point, target, daily, trailing)
            for result, next_day in zip(one_day, by_day[1:])
        ]
        summaries.append(_summarize(size, 1, one_day, active, no_trade_days))
        summaries.append(_summarize(size, 2, two_days, active[:-1], no_trade_days))
    return summaries
