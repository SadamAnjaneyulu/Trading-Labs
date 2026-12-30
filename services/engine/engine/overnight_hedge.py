"""The overnight trade with a put bought 200 points lower (docs/OVERNIGHT.md).

Approved on 30 December 2026, before this was run. A stop order cannot act while the market is closed, so the cap on a
bad night is a second put, bought and sold with the trade:

    base       long the call and short the put at the strike nearest the index (overnight_study)
    with put   the same, plus a long put 200 points below that strike, same expiry
    times      buy 15:20 sell 09:20, and buy 15:07 sell 09:15

Same days, expiries, fills, costs and size as overnight_study. The extra put pays its own two orders, charges and
slippage. A night needs all three options at both times, so both versions are compared on the same nights.
Prints summaries only.
"""
from __future__ import annotations

from datetime import date

import numpy as np

from .lake import Lake
from .metrics import compute_metrics
from .option_orb import EPOCH, charges
from .overnight_study import EXPIRY_DAYS, Rule, load_data, options_night
from .put_window_study import SEVEN, _open_at, minute_of
from .trades import Trade

PAIRS = (("15:20", "09:20"), ("15:07", "09:15"))
BELOW = 200.0
VERSIONS = ("no put", "with put")


def put_night(price: tuple[float, float], slip: float, lot: float) -> float:
    """Net points a unit of the bought put. `price` is (at entry, at exit)."""
    buy, sell = price[0] + slip, max(price[1] - slip, 0.0)
    return sell - buy - charges(buy, sell, lot)


def nights(rule: Rule, entry: str, leave: str, index: list, expiries: list, load_expiry) -> tuple:
    """(the filled nights, how many were skipped and why, the sessions read)."""
    first, last = date.fromisoformat(rule.start), date.fromisoformat(rule.end)
    spot = {d.n: d for d in index}
    calendar = sorted(n for n in spot if first <= date.fromordinal(EPOCH.toordinal() + n) <= last)
    sessions = [date.fromordinal(EPOCH.toordinal() + n) for n in calendar]
    found, skipped, held = [], {}, {}
    times = (minute_of(entry), minute_of(leave))

    def skip(why: str) -> None:
        skipped[why] = skipped.get(why, 0) + 1

    for n, after, today, then in zip(calendar, calendar[1:], sessions, sessions[1:]):
        d = spot[n]
        at = _open_at((d.minute, d.o), times[0])
        expiry = next((x for x in expiries if x > then), None)
        if at is None:
            skip("no index price at the entry")
            continue
        if expiry is None or (expiry - then).days > EXPIRY_DAYS:
            skip("no stored expiry within 8 days of the exit")
            continue
        if expiry not in held:
            held = {expiry: load_expiry(expiry)}
        strike = float(np.floor(at[0] / rule.strike_step + 0.5) * rule.strike_step)
        chains = [held[expiry].get(x, {}) for x in (n, after)]
        legs = {}
        for name, key in (("call", (strike, "C")), ("put", (strike, "P")), ("low", (strike - BELOW, "P"))):
            fills = [_open_at(c[key], m) if key in c else None for c, m in zip(chains, times)]
            if fills[0] and fills[1]:
                legs[name] = (fills[0][0], fills[1][0])
        if "call" not in legs or "put" not in legs:
            skip("no price for the call or the put")
        elif "low" not in legs:
            skip("no price for the lower put")
        else:
            found.append({"day": today, **legs})
    return found, skipped, sessions


def net(rule: Rule, found: list, times: int) -> dict:
    """{version: net points a night} at `times` x the option slippage."""
    slip = times * rule.option_slippage
    base = np.array([options_night(x["call"], x["put"], slip, rule.units)["net"] for x in found], dtype=float)
    low = np.array([put_night(x["low"], slip, rule.units) for x in found], dtype=float)
    return {"no put": base, "with put": base + low}


def over_cap(found: list, slack: float = 5.0) -> int:
    """A data check. Before costs, the trade with the put can lose at most 200 points plus what it was worth at entry.
    Counts nights that lost more than that by over `slack` points, which would mean a stale or wrong price."""
    bad = 0
    for x in found:
        enter = x["call"][0] - x["put"][0] + x["low"][0]
        leave = x["call"][1] - x["put"][1] + x["low"][1]
        bad += enter - leave > BELOW + enter + slack
    return int(bad)


def measures(rule: Rule, days: list, values: np.ndarray, sessions: list) -> tuple:
    """(the seven numbers, average winning night, average losing night, worst night), money in rupees."""
    money = values * rule.units
    m = compute_metrics([Trade(d, d.isoformat(), v, idx=i) for i, (d, v) in enumerate(zip(days, money))],
                        rule.capital, 252, window=(sessions[0], sessions[-1])).to_dict()
    wins, losses = money[money > 0], money[money < 0]
    return ({k: m[k] for k in SEVEN}, float(wins.mean()) if len(wins) else None,
            float(losses.mean()) if len(losses) else None, float(money.min()))


def _line(name: str, got: tuple) -> str:
    seven, win, loss, worst = got
    cells = [f"{seven['total_trades']:>7}"]
    cells += [f"{'-':>10}" if seven[k] is None else f"{seven[k]:>10.2f}" for k in SEVEN[1:]]
    cells += [f"{'-':>10}" if v is None else f"{v:>10.0f}" for v in (win, loss, worst)]
    return f"{name:16}" + "".join(cells)


def report(rule: Rule, index: list, futures: dict, expiries: list, load_expiry) -> None:
    head = f"{'':16}{'trades':>7}" + "".join(f"{h:>10}" for h in (
        "win %", "PF", "Sharpe", "return %", "max DD %", "a day", "avg win", "avg loss", "worst"))
    for entry, leave in PAIRS:
        found, skipped, sessions = nights(rule, entry, leave, index, expiries, load_expiry)
        print(f"\n== buy {entry}, sell {leave}: {sessions[0]} to {sessions[-1]}, {len(found)} nights ==", flush=True)
        for why, count in sorted(skipped.items()):
            print(f"Skipped, {why}: {count}")
        if not found:
            continue
        print(f"Data check, nights losing more than the put allows: {over_cap(found)}")
        days = [x["day"] for x in found]
        for times in (1, 2):
            values = net(rule, found, times)
            print(f"\n-- slippage {times * rule.option_slippage} point an order, money in rupees --")
            print(head)
            for name in VERSIONS:
                print(_line(name, measures(rule, days, values[name], sessions)))
            for year in sorted({d.year for d in days}):
                use = np.array([d.year == year for d in days])
                own = [s for s in sessions if s.year == year]
                for name in VERSIONS:
                    print(_line(f"{year} {name}", measures(rule, [d for d in days if d.year == year],
                                                           values[name][use], own)))
        low = np.array([x["low"][1] - x["low"][0] for x in found])
        print(f"Extra, the lower put alone before costs: {low.mean():+.2f} points a night, "
              f"price paid {np.mean([x['low'][0] for x in found]):.1f} points on average", flush=True)


def main() -> None:
    rule = Rule()
    report(rule, *load_data(Lake.from_env(), rule))


if __name__ == "__main__":
    main()
