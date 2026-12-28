"""The US to India link test on made-up prices."""
from datetime import date, timedelta

import numpy as np

from engine import link_study as L
from engine.news_study import IST, NY, make, stamp


def bars(name, days, clock, minutes, price):
    t, o = [], []
    for d in days:
        start = stamp(d, *clock, IST if name in L.MARKETS else NY)
        t += [start + 60 * m for m in range(minutes)]
        o += [price(d, m) for m in range(minutes)]
    return make(name, t, o, o, o, o)


def weekdays(start, n):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def test_a_roll_is_not_a_move():
    days = weekdays(date(2024, 1, 8), 3)
    raw = bars("ES", days, (9, 30), 390, lambda d, m: {days[0]: 100.0, days[1]: 150.0, days[2]: 151.5}[d])
    # the contract rolled on day two: as traded it jumps 50, back adjusted it only fell 1
    adjusted = bars("ES", days, (9, 30), 390, lambda d, m: {days[0]: 149.0, days[1]: 150.0, days[2]: 151.5}[d])
    moves = L.us_moves(raw, adjusted)
    assert moves[days[1]] == (150 - 149) / 100 and moves[days[2]] == 1.5 / 150


def test_india_sees_only_a_session_that_has_closed():
    moves = {date(2024, 1, 9): -0.02, date(2024, 1, 10): 0.01}
    sessions = sorted(moves)
    assert L.known_move(moves, sessions, date(2024, 1, 9)) is None          # same date: New York has not opened yet
    assert L.known_move(moves, sessions, date(2024, 1, 10)) == -0.02
    assert L.known_move(moves, sessions, date(2024, 1, 11)) == 0.01
    assert L.known_move(moves, sessions, date(2024, 1, 20)) is None         # too old


def test_enters_0916_and_exits_on_time():
    d = date(2024, 1, 10)
    b = bars("NIFTY", [d], (9, 15), 375, lambda _, m: 20_000.0 + m)
    r, cost = L.trade(b, d, (10, 15))
    assert np.isclose(r, (20_059 - 20_001) / 20_001)                         # 09:16 open to the 10:14 close
    assert np.isclose(cost, 0.000594 + 2 / 20_001)
    assert np.isclose(L.trade(b, d, (15, 30))[0], (20_374 - 20_001) / 20_001)


def test_finds_a_planted_link_and_not_a_missing_one():
    days = weekdays(date(2024, 1, 8), 300)
    fell = {d: i % 3 == 0 for i, d in enumerate(days)}
    moves = {d - timedelta(days=1): (-0.02 if fell[d] else 0.002) for d in days}
    rng = np.random.default_rng(1)
    drift = {d: (-0.004 if fell[d] else 0.0) + rng.normal(0, 0.003) for d in days}
    nifty = bars("NIFTY", days, (9, 15), 375, lambda d, m: 20_000.0 * (1 + drift[d] * max(m - 1, 0) / 373))
    bank = bars("BANKNIFTY", days, (9, 15), 375, lambda d, m: 45_000.0 * (1 + rng.normal(0, 0.0005)))
    results, gaps = L.run(lambda m: nifty if m == "NIFTY" else bank, moves)
    got = {(r["signal"], r["market"], r["exit"]): r for r in results}
    assert len(results) == L.TRIES and len(gaps) == 8
    hit = got["fell 1%", "NIFTY", "15:30"]
    assert hit["passed"] and hit["trade"] == "carry on" and hit["Total Trades"] == 100
    assert not got["fell 1%", "BANKNIFTY", "15:30"]["passed"]
    assert got["rose 1%", "NIFTY", "15:30"]["cases"] == 0
