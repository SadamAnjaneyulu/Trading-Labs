"""Buy Nifty at 15:20 and sell the next trading day after the open: options against futures.

Rules fixed on 30 December 2026, before any result (docs/OVERNIGHT.md). Idea from A. Yadav, "Overnight Returns"
(SSRN 7808202), which measures close to open on the index. This trades 15:20 to 09:20 on things that can be bought.

Nights     every trading day and the one after it, 2020-01-01 to 2026-12-24. A trading day is one with index or
           futures bars. Days after `end` are held back and are not read.
Options    at 15:20 buy the call and sell the put at the strike nearest the index, in the nearest expiry after the
           exit day. Close both at the exit.
Futures    at 15:20 buy the near month: the first contract that has not expired before the exit day.
Fills      open of the entry or exit minute, up to 2 minutes late, else the night is skipped and listed.
Exits      09:20, and 09:16 and 09:30 beside it.
Costs      Zerodha's published charges read 30 December 2026 (zerodha.com/charges), Rs 20 an order, used for every
           year. Slippage 0.5 point an option order and 1 point a futures order, and each doubled.
Money      65 units a night on Rs 2,00,000, no compounding. Return and drawdown are against that money.

A trade counts on the day of the buy. The job prints summaries only, never data rows.
"""
from __future__ import annotations

import io
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from .lake import Lake
from .metrics import compute_metrics
from .option_orb import EPOCH, HOURS, charges, index_days
from .put_window_study import SEVEN, _open_at, minute_of, option_chain
from .trades import Trade

FUTURES_PREFIX = "bars/market=nse/symbol=NIFTY_FUT_"
OPTIONS_UNDER = "options/market=nse/underlying=NIFTY/"
EXPIRY_DAYS = 8             # a holiday can put the following weekly expiry 8 days after the exit day
NEAR_MONTH_DAYS = 35        # further than this and the near month itself is not stored


@dataclass(frozen=True)
class Rule:
    start: str = "2020-01-01"
    end: str = "2026-12-24"
    entry: str = "15:20"
    exits: tuple[str, ...] = ("09:20", "09:16", "09:30")        # the first is the main one
    strike_step: float = 50.0
    option_slippage: float = 0.5
    future_slippage: float = 1.0
    units: float = 65.0
    capital: float = 200_000.0


def futures_charges(bought: float, sold: float, lot: float) -> float:
    """NSE index futures, in points a unit, for one buy and one sell: brokerage the lower of Rs 20 and 0.03% an
    order, STT 0.05% of the sale, NSE 0.00183% and SEBI Rs 10 a crore of both, GST 18% on those three, stamp 0.002%
    of the buy."""
    brokerage = sum(np.minimum(20.0, 0.0003 * price * lot) for price in (bought, sold)) / lot
    turnover = bought + sold
    return (brokerage + (0.0000183 + 0.000001) * turnover) * 1.18 + 0.0005 * sold + 0.00002 * bought


def options_night(call: tuple[float, float], put: tuple[float, float], slip: float, lot: float) -> dict:
    """Long call and short put. `call` and `put` are (price at entry, price at exit)."""
    call_buy, call_sell = call[0] + slip, np.maximum(call[1] - slip, 0.0)
    put_sell, put_buy = np.maximum(put[0] - slip, 0.0), put[1] + slip
    gross = (call[1] - call[0]) + (put[0] - put[1])
    fees = charges(call_buy, call_sell, lot) + charges(put_buy, put_sell, lot)
    filled = (call_sell - call_buy) + (put_sell - put_buy)
    return {"gross": gross, "slippage": gross - filled, "charges": fees, "net": filled - fees}


def futures_night(price: tuple[float, float], slip: float, lot: float) -> dict:
    buy, sell = price[0] + slip, price[1] - slip
    gross = price[1] - price[0]
    fees = futures_charges(buy, sell, lot)
    return {"gross": gross, "slippage": 2 * slip, "charges": fees, "net": sell - buy - fees}


def _day(n: int) -> date:
    return EPOCH + timedelta(days=n)


def run(rule: Rule, index: list, futures: dict, expiries: list[date], load_expiry) -> dict:
    """index: the index's sessions (option_orb.Day). futures: {expiry: {day number: Day}}. expiries: the option
    expiries, ascending. load_expiry(date) gives that expiry's option_chain()."""
    first, last = date.fromisoformat(rule.start), date.fromisoformat(rule.end)
    entry = minute_of(rule.entry)
    spot = {d.n: d for d in index}
    calendar = sorted(n for n in set(spot).union(*futures.values()) if first <= _day(n) <= last)
    monthly = sorted(futures)
    rows = {(kind, leave): [] for kind in ("options", "futures") for leave in rule.exits}
    skipped = {key: [] for key in rows}
    held: dict = {}

    def skip(kind: str, leave: str, day: date, why: str, move: float | None) -> None:
        skipped[kind, leave].append((day.isoformat(), why, move))

    for n, after in zip(calendar, calendar[1:]):
        today, then = _day(n), _day(after)
        d, e = spot.get(n), spot.get(after)
        at = _open_at((d.minute, d.o), entry) if d else None

        def index_move(leave: str) -> float | None:
            out = _open_at((e.minute, e.o), minute_of(leave)) if e else None
            return out[0] - at[0] if at and out else None

        future = next((x for x in monthly if x >= then), None)
        if future and (future - then).days > NEAR_MONTH_DAYS:
            future = None
        expiry = next((x for x in expiries if x > then), None)
        if expiry and (expiry - then).days > EXPIRY_DAYS:
            expiry = None
        for leave in rule.exits:
            out_at, move = minute_of(leave), index_move(leave)
            # futures
            days = futures.get(future, {})
            legs = [days.get(n), days.get(after)]
            fills = [_open_at((x.minute, x.o), m) if x else None for x, m in zip(legs, (entry, out_at))]
            if future is None:
                skip("futures", leave, today, "near month not stored", move)
            elif fills[0] is None:
                skip("futures", leave, today, "no futures price at the entry", move)
            elif fills[1] is None:
                skip("futures", leave, today, "no futures price at the exit", move)
            else:
                rows["futures", leave].append({"day": today, "move": move, "prices": (fills[0][0], fills[1][0])})
            # options
            if at is None:
                skip("options", leave, today, "no index price at the entry", None)
                continue
            if expiry is None:
                skip("options", leave, today, "no stored expiry within 8 days of the exit", move)
                continue
            if expiry not in held:
                held = {expiry: load_expiry(expiry)}
            strike = float(np.floor(at[0] / rule.strike_step + 0.5) * rule.strike_step)
            chains = [held[expiry].get(x, {}) for x in (n, after)]
            fills = [[_open_at(c[(strike, right)], m) if (strike, right) in c else None
                      for c, m in zip(chains, (entry, out_at))] for right in ("C", "P")]
            if any(leg[0] is None for leg in fills):
                skip("options", leave, today, "no option price at the entry", move)
            elif any(leg[1] is None for leg in fills):
                skip("options", leave, today, "no option price at the exit", move)
            else:
                rows["options", leave].append({"day": today, "move": move,
                                               "call": (fills[0][0][0], fills[0][1][0]),
                                               "put": (fills[1][0][0], fills[1][1][0])})

    sessions = [_day(n) for n in calendar]
    out = {"rule": asdict(rule), "sessions": len(sessions), "nights": max(len(sessions) - 1, 0), "results": [],
           "skipped": skipped, "check": {}}
    if not sessions:
        return out
    out["first"], out["last"] = sessions[0].isoformat(), sessions[-1].isoformat()
    for (kind, leave), found in rows.items():
        for times in (1, 2):
            slip = times * (rule.option_slippage if kind == "options" else rule.future_slippage)
            trades = [{**r, **(options_night(r["call"], r["put"], slip, rule.units) if kind == "options"
                               else futures_night(r["prices"], slip, rule.units))} for r in found]
            years = sorted({s.year for s in sessions})
            out["results"].append({
                "instrument": kind, "exit": leave, "slippage": slip,
                "all": _seven(rule, trades, sessions),
                "years": {str(y): _seven(rule, [t for t in trades if t["day"].year == y],
                                         [s for s in sessions if s.year == y]) for y in years},
                "points": _points(trades),
            })
    out["check"] = {leave: _agreement(rows["options", leave], rows["futures", leave]) for leave in rule.exits}
    return out


def _seven(rule: Rule, trades: list[dict], sessions: list[date]) -> dict | None:
    if not trades:
        return None
    m = compute_metrics([Trade(t["day"], t["day"].isoformat(), t["net"] * rule.units, idx=i)
                         for i, t in enumerate(trades)],
                        rule.capital, 252, window=(sessions[0], sessions[-1])).to_dict()
    return {k: m[k] for k in SEVEN}


def _points(trades: list[dict]) -> dict | None:
    """Average points a night: the index's own move, the trade's before costs, and what the costs take."""
    if len(trades) < 2:
        return None
    gross = np.array([t["gross"] for t in trades])
    sd = float(gross.std(ddof=1))
    moves = [t["move"] for t in trades if t["move"] is not None]
    return {"index": float(np.mean(moves)) if moves else None, "before_costs": float(gross.mean()),
            "t": float(gross.mean() / sd * len(gross) ** 0.5) if sd > 0 else None,
            **{k: float(np.mean([t[k] for t in trades])) for k in ("slippage", "charges", "net")}}


def _agreement(options: list[dict], futures: list[dict]) -> dict | None:
    """A check on the data: before costs the two instruments should make nearly the same on the same night."""
    theirs = {r["day"]: r["prices"][1] - r["prices"][0] for r in futures}
    pairs = np.array([((r["call"][1] - r["call"][0]) + (r["put"][0] - r["put"][1]), theirs[r["day"]])
                      for r in options if r["day"] in theirs])
    if len(pairs) < 3:
        return None
    gap = np.abs(pairs[:, 0] - pairs[:, 1])
    return {"nights": len(pairs), "correlation": float(np.corrcoef(pairs.T)[0, 1]),
            "median_gap": float(np.median(gap)), "gap_99": float(np.quantile(gap, 0.99))}


def from_lake(lake: Lake, rule: Rule) -> dict:
    return run(rule, *load_data(lake, rule))


def load_data(lake: Lake, rule: Rule) -> tuple:
    """(index sessions, {futures expiry: {day: Day}}, option expiries, load_expiry), nothing after `rule.end`."""
    cut = f"{(date.fromisoformat(rule.end) + timedelta(days=1)).isoformat()}T00:00:00+00:00"
    index = index_days(lake.read_bars("nse", "NIFTY", "1m", rule.start, cut, hours=HOURS))
    folder = "bars/market=nse/"
    contracts = sorted({key[len(FUTURES_PREFIX):].split("/")[0] for key, _ in lake.store.list(folder)
                        if key.startswith(FUTURES_PREFIX)})
    futures = {}
    for e in contracts:
        if e < rule.start:
            continue
        bars = lake.read_bars("nse", f"NIFTY_FUT_{e}", "1m", rule.start, cut, hours=HOURS)
        if bars.num_rows:
            futures[date.fromisoformat(e)] = {d.n: d for d in index_days(bars)}
    prefix = OPTIONS_UNDER + "expiry="
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0])
                      for k, _ in lake.store.list(OPTIONS_UNDER) if k.startswith(prefix))
    if not index or not futures or not expiries:
        raise SystemExit("Nifty index, futures or option files are not stored.")
    print(f"Stored: {len(index)} index sessions, {len(futures)} futures contracts, {len(expiries)} option expiries",
          flush=True)
    limit = pa.scalar(datetime.fromisoformat(cut), pa.timestamp("us", tz="UTC"))

    def load(e: date) -> dict:
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        t = pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "high", "close"])
        return option_chain(t.filter(pc.less(t["ts"], limit)))         # an expiry file can reach held back days

    return index, futures, expiries, load


def _cell(value) -> str:
    return f"{'-':>10}" if value is None else f"{value:>10.2f}"


def table(result: dict) -> str:
    """The result as plain text: coverage, the seven numbers, then points a night and the data check."""
    r = result
    lines = [f"Days read: {r['first']} to {r['last']}, {r['sessions']} sessions, {r['nights']} nights"]
    for (kind, leave), found in r["skipped"].items():
        reasons: dict = {}
        for _, why, move in found:
            reasons.setdefault(why, []).append(move)
        lines.append(f"Skipped, {kind} {leave}: {len(found)}")
        for why, moves in sorted(reasons.items()):
            known = [m for m in moves if m is not None]
            avg = f", index moved {np.mean(known):+.1f} points on average, largest {max(known, key=abs):+.0f}" \
                if known else ""
            lines.append(f"  {why}: {len(moves)}{avg}")
        if leave == r["rule"]["exits"][0]:
            lines.append("  nights: " + ", ".join(day for day, _, _ in found))
    head = f"{'':8}" + "".join(f"{h:>10}" for h in ("trades", "win %", "PF", "Sharpe", "return %", "max DD %",
                                                   "a day"))
    for x in r["results"]:
        lines += ["", f"== {x['instrument']}, exit {x['exit']}, slippage {x['slippage']} point an order ==", head]
        for name, m in [("All", x["all"]), *x["years"].items()]:
            if m:
                lines.append(f"{name:8}{m['total_trades']:>10}" + "".join(_cell(m[k]) for k in SEVEN[1:]))
        if x["points"]:
            lines.append("Extra, points a night: " + ", ".join(
                f"{k.replace('_', ' ')} {v:.2f}" for k, v in x["points"].items() if v is not None))
    lines += ["", "Data check, options against futures before costs, same nights:"]
    for leave, c in r["check"].items():
        if c:
            lines.append(f"  exit {leave}: {c['nights']} nights, correlation {c['correlation']:.4f}, "
                         f"median gap {c['median_gap']:.2f} points, 99th percentile {c['gap_99']:.2f}")
    return "\n".join(lines)


if __name__ == "__main__":
    print(table(from_lake(Lake.from_env(), Rule())))
