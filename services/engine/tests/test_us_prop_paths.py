import json

import numpy as np

from engine.us_prop_paths import simulate


def grid_with_bars(days, bars):
    grid = tuple(np.full((days, 390), 100.0) for _ in range(4))
    for (day, minute), bar in bars.items():
        for field, value in zip(grid, bar):
            field[day, minute] = value
    return grid


def test_counts_all_starts_and_rolls_realized_equity_into_day_two():
    grid = grid_with_bars(4, {
        (1, 0): (100, 108, 100, 106),
        (2, 0): (100, 106, 100, 105),
        (3, 0): (100, 111, 100, 100),
    })
    trades = [(1, 0, 0, 1), (2, 0, 0, 1), (3, 0, 0, 1)]
    one, two = simulate(grid, trades, 2, 0, sizes=(5,), target=110)

    assert (one["starts"], one["active"], one["passes"], one["unresolved"]) == (4, 3, 1, 3)
    assert (two["starts"], two["active"], two["passes"], two["unresolved"]) == (3, 2, 2, 1)
    assert (two["active_passes"], two["passes_two_winning_trades"], two["no_trade_days"]) == (2, 2, 1)


def test_inactive_start_can_pass_on_day_two():
    grid = grid_with_bars(2, {(1, 0): (100, 110, 100, 100)})
    _, two = simulate(grid, [(1, 0, 0, 1)], 1, 0, sizes=(1,), target=10)

    assert (two["active"], two["passes"], two["active_passes"], two["passes_one_winning_trade"]) == (0, 1, 0, 1)


def test_same_bar_ambiguity_honors_open_first_and_absorbs_outcome():
    grid = grid_with_bars(4, {
        (0, 0): (100, 105, 95, 100),
        (0, 1): (100, 112, 94, 108),
        (1, 0): (100, 105, 95, 100),
        (1, 1): (111, 112, 94, 108),
        (2, 0): (100, 105, 95, 100),
        (2, 1): (94, 112, 94, 108),
        (3, 0): (100, 100, 89, 100),
    })
    trades = [(0, 0, 1, 1), (1, 0, 1, 1), (2, 0, 1, 1), (3, 0, 0, -1)]
    one, two = json.loads(json.dumps(simulate(grid, trades, 1, 1, sizes=(1,), target=10, daily=7)))

    assert (one["passes"], one["failures"], one["ambiguous"], one["optimistic_passes"]) == (2, 2, 1, 3)
    assert (two["passes"], two["failures"], two["ambiguous"], two["optimistic_passes"]) == (1, 2, 1, 2)


def test_daily_floor_resets_each_session_and_holds_between_trades():
    grid = grid_with_bars(2, {
        (0, 0): (100, 100, 94, 94),
        (1, 0): (100, 100, 94, 94),
        (1, 2): (100, 100, 96, 100),
    })
    first_trade_each_day = [(0, 0, 0, 1), (1, 0, 0, 1)]
    _, two = simulate(grid, first_trade_each_day, 1, 0, sizes=(1,), daily=10, trailing=20)
    assert two["unresolved"] == 1

    one, two = simulate(grid, first_trade_each_day + [(1, 2, 2, 1)], 1, 0, sizes=(1,), daily=10, trailing=20)
    assert one["failures"] == two["failures"] == 1


def test_trailing_floor_uses_prior_end_of_day_equity_and_triggers_on_touch():
    grid = grid_with_bars(2, {
        (0, 0): (100, 125, 100, 110),
        (1, 0): (100, 100, 80, 100),
    })
    trades = [(0, 0, 0, 1), (1, 0, 0, 1)]
    one, two = simulate(grid, trades, 1, 0, sizes=(1,), target=30, daily=40, trailing=20)
    assert one["failures"] == two["failures"] == 1

    _, two = simulate(grid, trades, 1, 0, sizes=(1,), target=30, daily=40, trailing=21)
    assert two["unresolved"] == 1


def test_cost_applies_once_per_mark_to_both_sides():
    grid = grid_with_bars(2, {
        (0, 0): (100, 120, 100, 100),
        (1, 0): (100, 100, 80, 100),
    })
    trades = [(0, 0, 0, 1), (1, 0, 0, -1)]
    costly, _, larger, _ = simulate(grid, trades, 5, 0.25, sizes=(10, 20), target=1000)
    assert costly["unresolved"] == 2
    assert larger["passes"] == 2

    one, _ = simulate(grid, trades, 5, 0, sizes=(10,), target=1000)
    assert one["passes"] == 2
