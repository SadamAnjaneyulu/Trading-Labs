"""After the US moves, what does India do after 09:15? Rules approved by the user on 27 December 2026, fixed before the
first run on prices.

Signal   S&P futures (ES): close to close of its last two full sessions (16:00 New York) before the Indian day.
         Fell, fell 1% or more, rose, rose 1% or more.
Trade    Nifty, Bank Nifty. Enter at the 09:16 open, out at 10:15 or 15:30. No stop or target. Carry on (with the US)
         or fade. 16 tries.
Days     older: 28 Dec 2021 (ES starts) to 14 Nov 2024. newer: 10 Jul 2025 on. Nothing between is read. The newer
         days are not fully unseen: the news test read its release days.
Compare  random days of the same weekday, whatever the US did, traded the same way (20,000 draws of one a signal day).
Costs    0.0594% a round trip plus 1 point a fill.
Pass     older: chance of luck at or below 5% after Holm over all 16, and money after costs. Only those are opened on
         newer days, once, on the same side, and must pass again (Holm over those opened).
Report   trades, win rate, profit factor, Sharpe, return, max drawdown, trades a day.

Fixed here, not spelled out in the approved text: the move is the change in the back adjusted close over the price as
traded (so a contract roll is not a move); a full US session has 90% of 09:30 to 16:00; a move more than 5 calendar days
old is not used; after a US holiday the last full session is used again; two sided on the mean return before costs; a
day counts only if a US move is known for it, for signals and comparison days alike.

Also printed, as a description and not a test: the opening gap (previous close to 09:15) after each signal.

Prints counts and rates only, never price rows. Run: python -m engine.link_study older OUT.json
                                                    python -m engine.link_study newer OUT.json OLDER.json
"""
from __future__ import annotations

import json
import sys
from bisect import bisect_left
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pyarrow as pa

from .lake import Lake
from .news_study import CME_END, DATA, FIRST, IST, NY, Bars, draws, judge, load, make, opening, stamp, trade_report

MARKETS = ("NIFTY", "BANKNIFTY")
SIGNALS = {"fell": lambda m: m < 0, "fell 1%": lambda m: m <= -0.01,
           "rose": lambda m: m > 0, "rose 1%": lambda m: m >= 0.01}
EXITS = {"10:15": (10, 15), "15:30": (15, 30)}
TRIES, STALE = 16, 5


def load_adjusted(lake: Lake, period: str) -> Bars:
    start, end = DATA[period]
    start = FIRST[period].get("ES", start)
    t = lake.read_bars("cme", "ES", "1m", start, CME_END if period == "newer" else end)
    second = t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False)
    return make("ES", second, *(t[k].to_numpy(zero_copy_only=False) for k in ("open", "high", "low", "close")))


def us_moves(raw: Bars, adjusted: Bars) -> dict[date, float]:
    """US session day -> its close to close move from the full session before."""
    closes = []
    for d in raw.days:
        i = int(np.searchsorted(raw.t, stamp(d, 16, 0, NY))) - 1
        j = int(np.searchsorted(adjusted.t, raw.t[i]))
        if j >= len(adjusted.t) or adjusted.t[j] != raw.t[i]:
            raise RuntimeError(f"ES has no adjusted bar for the {d} close")
        closes.append((d, float(raw.c[i]), float(adjusted.c[j])))
    return {d: (adj - before_adj) / before_raw
            for (before, before_raw, before_adj), (d, _, adj) in zip(closes, closes[1:])
            if (d - before).days <= STALE}


def known_move(moves: dict[date, float], sessions: list[date], day: date) -> float | None:
    """The move of the last US session that had ended before this Indian day opened."""
    k = bisect_left(sessions, day)          # a US session dated before `day` closes before 09:15 IST on `day`
    if k == 0 or (day - sessions[k - 1]).days > STALE:
        return None
    return moves[sessions[k - 1]]


def trade(b: Bars, day: date, clock: tuple[int, int]) -> tuple[float, float] | None:
    """(return from the 09:16 open to the exit, cost) for one unit long."""
    opened, end = stamp(day, 9, 15, IST), stamp(day, *clock, IST)
    if b.filled(opened, end) is None:
        return None
    i, z = b.span(opened, end)
    k = int(np.searchsorted(b.t, opened + 60))
    if b.t[i] != opened or k >= z or b.t[k] != opened + 60 or b.t[z - 1] < end - 300:
        return None
    entry = float(b.o[k])
    return float((b.c[z - 1] - entry) / entry), b.cost(entry)


def eligible(b: Bars, moves: dict[date, float], clock: tuple[int, int]) -> list[tuple[date, float, float, float]]:
    """(day, US move, long return, cost) for every Indian day that has both."""
    sessions = sorted(moves)
    out = []
    for d in b.days:
        move = known_move(moves, sessions, d)
        got = None if move is None else trade(b, d, clock)
        if got:
            out.append((d, move, *got))
    return out


def run_try(b: Bars, rows: list, signal: str, exit_: str, side: int | None = None) -> dict:
    """`side` (newer days): the side found on older days, which the money has to be made on again."""
    way = -1 if signal.startswith("fell") else 1        # plus means India carried on with the US
    weekdays: dict = {}
    for d, _, r, _ in rows:
        weekdays.setdefault(d.weekday(), []).append(way * r)
    weekdays = {k: np.array(v) for k, v in weekdays.items()}
    chosen = [x for x in rows if SIGNALS[signal](x[1])]
    out = {"signal": signal, "market": b.name, "exit": exit_, "cases": len(chosen)}
    if not chosen:
        return out | {"p": 1.0, "money": False}
    events = np.array([way * r for _, _, r, _ in chosen])
    seen = float(events.mean())
    null = draws([weekdays[d.weekday()] for d, *_ in chosen], np.mean)
    above, below = int((null >= seen).sum()), int((null <= seen).sum())
    p = min(1.0, 2 * (min(above, below) + 1) / (len(null) + 1))
    found = 1 if seen >= float(null.mean()) else -1
    used = found if side is None else side
    net = used * events - np.array([c for *_, c in chosen])
    report = trade_report(net, [d for d, *_ in chosen], [d for d, *_ in rows], 252)
    return out | {"p": p, "money": bool(net.sum() > 0 and used == found), "side": used,
                  "trade": "carry on" if used > 0 else "fade",
                  "before costs %": round(seen * 100, 4), "ordinary days %": round(float(null.mean()) * 100, 4)} | report


def gap_after(b: Bars, moves: dict[date, float], signal: str) -> dict:
    """Description only: the opening gap after this signal."""
    sessions, way = sorted(moves), -1 if signal.startswith("fell") else 1
    gaps = []
    for d in b.days:
        move = known_move(moves, sessions, d)
        at = None if move is None or not SIGNALS[signal](move) else opening(b, d)
        if at:
            j, k, *_ = at
            gaps.append(float(b.o[k] / b.c[j] - 1))
    x = np.array(gaps)
    if not len(x):
        return {"signal": signal, "market": b.name, "days": 0}
    return {"signal": signal, "market": b.name, "days": len(x),
            "gap same way as US %": round(float((way * x > 0).mean() * 100), 1),
            "median gap %": round(float(np.median(x) * 100), 2)}


def tries() -> list[tuple[str, str, str]]:
    return [(s, m, e) for s in SIGNALS for m in MARKETS for e in EXITS]


def run(bars_of, moves: dict[date, float], older: dict | None = None) -> tuple[list[dict], list[dict]]:
    wanted, sides = tries(), {}
    if older is not None:
        sides = {(r["signal"], r["market"], r["exit"]): r["side"] for r in older["tries"] if r["passed"]}
        wanted = [w for w in wanted if w in sides]
    loaded: dict = {}
    rows: dict = {}
    results = []
    for signal, market, exit_ in wanted:
        if market not in loaded:
            loaded[market] = bars_of(market)
        if (market, exit_) not in rows:
            rows[market, exit_] = eligible(loaded[market], moves, EXITS[exit_])
        results.append(run_try(loaded[market], rows[market, exit_], signal, exit_, sides.get((signal, market, exit_))))
    gaps = [gap_after(b, moves, s) for b in loaded.values() for s in SIGNALS]
    return judge(results, TRIES if older is None else len(wanted)), gaps


def main(argv: list[str]) -> None:
    period, out = argv[0], Path(argv[1])
    older = None
    if period == "newer":
        if out.exists():
            raise SystemExit("The newer days have already been opened once. Not running again.")
        older = json.loads(Path(argv[2]).read_text())
        if older["period"] != "older" or len(older["tries"]) != TRIES:
            raise SystemExit("The third argument has to be the older days' result file.")
        if not any(r["passed"] for r in older["tries"]):
            raise SystemExit("Nothing passed on the older days, so the newer days stay closed.")
    elif period != "older":
        raise SystemExit("older or newer")
    lake = Lake.from_env()
    moves = us_moves(load(lake, "ES", period), load_adjusted(lake, period))
    print(f"ES: {len(moves)} moves, {min(moves)} to {max(moves)}", flush=True)

    def bars_of(market: str) -> Bars:
        b = load(lake, market, period)
        print(f"{market}: {len(b.days)} full days, {b.days[0]} to {b.days[-1]}", flush=True)
        return b

    results, gaps = run(bars_of, moves, older)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"period": period, "run at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                               "tries": results, "gaps": gaps}, indent=1) + "\n")
    print(f"{sum(r['passed'] for r in results)} of {len(results)} tries passed")
    for line in results + gaps:
        print(json.dumps(line))


if __name__ == "__main__":
    main(sys.argv[1:])
