"""The "Triple EMA" crossover of D. Borole, run unchanged on NIFTY, BANKNIFTY, SENSEX, ES and NQ.

Paper: "A Triple EMA Trend Following Strategy on the NIFTY 50 Index" (preprint, 3 December 2026). Rules fixed before
any result on 30 December 2026 (docs/TRIPLE_EMA.md). Nothing is tuned here.

Signal    bars of 60 and 15 minutes counted from the session's open. Long when 2 x EMA5(close) - EMA5(EMA5(close))
          crosses above the 3 bar average of EMA3(open) and the close is above EMA5(close). Short is the mirror.
Orders    filled at the open of the first 1 minute bar after the signal bar closes. An opposite signal closes and
          reverses, a same side one is ignored. Target 2% of the entry price, checked from the minute after the entry,
          filled at the open if the open is already past it. No stop. Positions are held overnight.
India     09:15 to 15:30. "index": the paper's way, on the index, before costs. "futures": the same entry and exit
          times filled on the near month future (a target is filled at the next minute's open), moved to the next
          month at 15:20 on expiry day, with today's charges and 1 point of slippage an order, then 2.
ES, NQ    the whole Globex day, 17:00 to 16:00 Chicago (nearly 24 hours), bars counted from 17:00, every stored
          session, on the back-adjusted front contract. 5.14 dollars a round trip and 0.5 point a fill, then 1. A roll
          while holding costs one more round trip.
Money     position equal to the account, no leverage, no compounding: a trade's return is its points over its entry
          price. Return and drawdown are sums of those, on closed trades, counted on the day of the exit.

The job prints summaries only, never data rows.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta

import numpy as np
import pandas as pd

from .lake import Lake
from .metrics import compute_metrics
from .overnight_study import futures_charges
from .put_window_study import SEVEN
from .trades import Trade
from .window_study import US_COSTS

START, END = date(2020, 1, 1), date(2026, 12, 24)        # later days are held back and never read
PAPER_END = date(2026, 5, 15)
TIMEFRAMES = (60, 15)
TARGET = 0.02
INDIA = {"NIFTY": ("nse", 65), "BANKNIFTY": ("nse", 30), "SENSEX": ("bse", 20)}        # market, futures lot
US = ("ES", "NQ")
IN_HOURS = "09:15-15:30 Asia/Kolkata"
IN_OPEN = 9 * 60 + 15
GLOBEX_OPEN = 17 * 60       # Chicago time; a session starts the evening before its date
ROLL_AT = 15 * 60 + 20
LATE_FILL = 2
NSE_FUTURES_EXCHANGE = 0.0000183    # BSE charges none on futures (zerodha.com/charges, 30 December 2026)


@dataclass
class Minutes:
    """1 minute bars in time order. `day` is the session's date as days since 1970. `minute` is minutes after
    midnight in India, and minutes after the session's open for ES and NQ."""
    day: np.ndarray
    minute: np.ndarray
    o: np.ndarray
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray

    def key(self) -> np.ndarray:
        return self.day * 1440 + self.minute


def minutes_of(frame: pd.DataFrame, zone: str) -> Minutes:
    local = pd.to_datetime(frame["ts"], utc=True).dt.tz_convert(zone)
    day = (local.dt.tz_localize(None).dt.normalize() - pd.Timestamp("1970-01-01")).dt.days.to_numpy(np.int64)
    minute = (local.dt.hour * 60 + local.dt.minute).to_numpy(np.int64)
    order = np.lexsort((minute, day))
    return Minutes(day[order], minute[order], *(frame[k].to_numpy(float)[order] for k in ("open", "high", "low", "close")))


def as_date(n: int) -> date:
    return date(1970, 1, 1) + timedelta(days=int(n))


def globex_minutes(frame: pd.DataFrame) -> Minutes:
    """CME bars by their stored session_date, minutes counted from the 17:00 Chicago open."""
    local = pd.to_datetime(frame["ts"], utc=True).dt.tz_convert("America/Chicago")
    day = (pd.to_datetime(frame["session_date"]) - pd.Timestamp("1970-01-01")).dt.days.to_numpy(np.int64)
    minute = ((local.dt.hour * 60 + local.dt.minute - GLOBEX_OPEN) % 1440).to_numpy(np.int64)
    order = np.lexsort((minute, day))
    return Minutes(day[order], minute[order], *(frame[k].to_numpy(float)[order] for k in ("open", "high", "low", "close")))


# ------------------------------------------------------------------ signals
def ema(x: np.ndarray, length: int) -> np.ndarray:
    return pd.Series(x).ewm(span=length, adjust=False).mean().to_numpy()


def signals(m: Minutes, size: int, session_open: int) -> list[tuple[int, int]]:
    """[(index of the 1 minute bar that fills it, +1 long or -1 short)] for signal bars of `size` minutes."""
    bucket = m.day * 1000 + (m.minute - session_open) // size
    first = np.flatnonzero(np.concatenate([[True], np.diff(bucket) != 0]))
    last = np.concatenate([first[1:], [len(bucket)]]) - 1
    o, c = m.o[first], m.c[last]
    if len(c) < 4:
        return []
    fast = ema(c, 5)
    fast = 2 * fast - ema(fast, 5)
    slow = pd.Series(ema(o, 3)).rolling(3).mean().to_numpy()
    trend = ema(c, 5)
    up = (fast[1:] > slow[1:]) & (fast[:-1] <= slow[:-1]) & (c[1:] > trend[1:])
    down = (fast[1:] < slow[1:]) & (fast[:-1] >= slow[:-1]) & (c[1:] < trend[1:])
    out = []
    for k in np.flatnonzero(up | down) + 1:
        fill = int(last[k]) + 1                   # the next 1 minute bar: after the close, or the next session
        if fill < len(m.o):
            out.append((fill, 1 if up[k - 1] else -1))
    return out


# ------------------------------------------------------------------ positions
@dataclass
class Position:
    side: int
    entry: int                  # 1 minute index
    entry_price: float
    target: float               # price


def _target_hit(m: Minutes, p: Position, stop_before: int) -> tuple[int, float] | None:
    a = p.entry + 1
    if a >= stop_before:
        return None
    hit = np.flatnonzero(m.h[a:stop_before] >= p.target if p.side > 0 else m.l[a:stop_before] <= p.target)
    if not len(hit):
        return None
    i = a + int(hit[0])
    past = m.o[i] >= p.target if p.side > 0 else m.o[i] <= p.target
    return i, float(m.o[i] if past else p.target)


def positions(m: Minutes, sig: list[tuple[int, int]], level: np.ndarray | None = None) -> list[dict]:
    """Closed trades as {side, entry, exit, entry_price, exit_price, reason}. `level` is the price the 2% target is
    measured on when it is not the traded one (ES and NQ: the contract as traded)."""
    out: list[dict] = []
    held: Position | None = None

    def close(i: int, price: float, reason: str) -> None:
        nonlocal held
        out.append({"side": held.side, "entry": held.entry, "exit": i, "entry_price": held.entry_price,
                    "exit_price": price, "reason": reason})
        held = None

    for fill, side in [*sig, (len(m.o), 0)]:
        if held:
            hit = _target_hit(m, held, fill)
            if hit:
                close(*hit, "target")
        if side == 0:
            break                               # a trade still open at the end is left out
        if held and held.side == side:
            continue
        if held:
            close(fill, float(m.o[fill]), "reverse")
        price = float(m.o[fill])
        base = price if level is None else float(level[fill])
        held = Position(side, fill, price, price + side * TARGET * base)
    return out


# ------------------------------------------------------------------ India on futures
def _at(m: Minutes, key: np.ndarray, day: int, minute: int, late: int | None) -> float | None:
    """The open at (day, minute) or the next one that day (within `late` minutes when given); for an exit
    (late None) with nothing after it, the day's last close before."""
    k = int(np.searchsorted(key, day * 1440 + minute))
    if k < len(key) and m.day[k] == day and (late is None or m.minute[k] <= minute + late):
        return float(m.o[k])
    if late is None and k > 0 and m.day[k - 1] == day:
        return float(m.c[k - 1])
    return None


def on_futures(index: Minutes, trades: list[dict], contracts: dict[date, Minutes]) -> tuple[list[dict], int]:
    """The index's trades filled on the near month future. Each comes back with `legs` [(buy or sell price at the
    start, at the end)] in trade order, one leg a contract. Returns (trades, how many could not be filled)."""
    expiries = sorted(contracts)
    keys = {e: m.key() for e, m in contracts.items()}

    def near(day: int, minute: int) -> date | None:
        d = as_date(day)
        e = next((x for x in expiries if x > d or (x == d and minute < ROLL_AT)), None)
        return e if e and (e - d).days <= 35 else None

    out, unfilled = [], 0
    for t in trades:
        day, minute = int(index.day[t["entry"]]), int(index.minute[t["entry"]])
        x_day, x_minute = int(index.day[t["exit"]]), int(index.minute[t["exit"]])
        if t["reason"] == "target":             # a market order once the index is seen at the target
            gap = t["exit_price"] == index.o[t["exit"]]
            j = t["exit"] if gap else min(t["exit"] + 1, len(index.o) - 1)
            x_day, x_minute = int(index.day[j]), int(index.minute[j])
        c = near(day, minute)
        price = _at(contracts[c], keys[c], day, minute, LATE_FILL) if c else None
        legs = []
        while price is not None and c is not None:
            roll_day = (c - date(1970, 1, 1)).days
            if (roll_day, ROLL_AT) >= (x_day, x_minute):
                end = _at(contracts[c], keys[c], x_day, x_minute, None)
                if end is None:
                    price = None
                else:
                    legs.append((price, end))
                break
            end = _at(contracts[c], keys[c], roll_day, ROLL_AT, None)
            c = near(roll_day, ROLL_AT)
            following = _at(contracts[c], keys[c], roll_day, ROLL_AT, None) if c else None
            if end is None or following is None:
                price = None
                break
            legs.append((price, end))
            price = following
        if price is None or c is None or not legs:
            unfilled += 1
            continue
        out.append({**t, "legs": legs, "exit_day": x_day})
    return out, unfilled


def futures_net(t: dict, market: str, lot: float, slip: float) -> float:
    """Points a unit after slippage and charges, over every contract the trade used."""
    net = 0.0
    for start, end in t["legs"]:
        side = t["side"]
        first, second = start + side * slip, end - side * slip
        bought, sold = (first, second) if side > 0 else (second, first)
        fee = futures_charges(bought, sold, lot)
        if market == "bse":
            fee -= NSE_FUTURES_EXCHANGE * (bought + sold) * 1.18
        net += sold - bought - fee
    return net


# ------------------------------------------------------------------ numbers
def rows_of(trades: list[dict]) -> list[tuple[date, float, float]]:
    """(day of the exit, return as a share of the entry price, points)."""
    return [(t["day"], t["points"] / t["entry_price"], t["points"]) for t in trades]


def seven(rows: list, first: date, last: date) -> dict | None:
    rows = [r for r in rows if first <= r[0] <= last]
    if not rows:
        return None
    m = compute_metrics([Trade(d, d.isoformat(), r, idx=i) for i, (d, r, _) in enumerate(rows)], 1.0, 252,
                        window=(first, last)).to_dict()
    return {**{k: m[k] for k in SEVEN}, "points": float(np.mean([p for _, _, p in rows]))}


def summarise(trades: list[dict], first: date, last: date) -> list[tuple[str, dict | None]]:
    rows = rows_of(trades)
    out = [("All", seven(rows, first, last))]
    for y in range(first.year, last.year + 1):
        a, b = max(first, date(y, 1, 1)), min(last, date(y, 12, 31))
        out.append((str(y), seven(rows, a, b)))
    if first <= PAPER_END < last:
        out.append(("to May26", seven(rows, first, PAPER_END)))
        out.append(("after", seven(rows, PAPER_END + timedelta(days=1), last)))
    return out


def india(index: Minutes, contracts: dict[date, Minutes], market: str, lot: int) -> list[dict]:
    first, last = as_date(index.day[0]), as_date(index.day[-1])
    out = []
    for size in TIMEFRAMES:
        found = positions(index, signals(index, size, IN_OPEN))
        plain = [{**t, "day": as_date(index.day[t["exit"]]),
                  "points": t["side"] * (t["exit_price"] - t["entry_price"])} for t in found]
        out.append({"size": size, "way": "index, before costs", "rows": summarise(plain, first, last), "note": ""})
        if not contracts:
            continue
        since = as_date(min(m.day[0] for m in contracts.values()))
        filled, unfilled = on_futures(index, found, contracts)
        for slip in (1.0, 2.0):
            trades = [{**t, "day": as_date(t["exit_day"]), "entry_price": t["legs"][0][0],
                       "points": futures_net(t, market, lot, slip)} for t in filled]
            out.append({"size": size, "way": f"near month future after costs, slippage {slip:g} a order",
                        "rows": summarise(trades, max(first, since), last),
                        "note": f"{unfilled} of {len(found)} trades had no futures price and are left out"})
    return out


def us(adjusted: Minutes, raw: Minutes, symbol: str) -> list[dict]:
    point_value, round_trip, slippage = US_COSTS[symbol]
    if not np.array_equal(adjusted.key(), raw.key()):
        raise SystemExit(f"{symbol} and {symbol}_RAW do not hold the same minutes")
    first, last = as_date(adjusted.day[0]), as_date(adjusted.day[-1])
    offset = adjusted.c - raw.c
    rolls = np.concatenate([[0], np.cumsum((np.abs(np.diff(offset)) > 0.01) & (np.diff(adjusted.day) != 0))])
    out = []
    for size in TIMEFRAMES:
        found = positions(adjusted, signals(adjusted, size, 0), level=raw.o)
        for times in (1, 2):
            trades = []
            for t in found:
                legs = 1 + int(rolls[t["exit"]] - rolls[t["entry"]])
                cost = legs * (round_trip / point_value + 2 * slippage * times)
                trades.append({**t, "day": as_date(adjusted.day[t["exit"]]), "entry_price": float(raw.o[t["entry"]]),
                               "points": t["side"] * (t["exit_price"] - t["entry_price"]) - cost})
            out.append({"size": size, "way": f"future after costs, slippage {slippage * times:g} a fill",
                        "rows": summarise(trades, first, last), "note": ""})
    return out


# ------------------------------------------------------------------ reading
def _upto_end(m: Minutes) -> Minutes:
    keep = m.day <= (END - date(1970, 1, 1)).days
    return Minutes(*(x[keep] for x in (m.day, m.minute, m.o, m.h, m.l, m.c)))


def _read(lake: Lake, market: str, symbol: str, hours: str | None):
    cut = (END + timedelta(days=1)).isoformat()
    t = lake.read_bars(market, symbol, "1m", START.isoformat(), cut, hours=hours)
    return t.select(["ts", "session_date", "open", "high", "low", "close"]).to_pandas() if t.num_rows else None


def _bars(lake: Lake, market: str, symbol: str) -> Minutes | None:
    frame = _read(lake, market, symbol, IN_HOURS)
    return None if frame is None else _upto_end(minutes_of(frame, "Asia/Kolkata"))


def _globex(lake: Lake, symbol: str) -> Minutes | None:
    frame = _read(lake, "cme", symbol, None)
    return None if frame is None else _upto_end(globex_minutes(frame))


def _contracts(lake: Lake, market: str, symbol: str) -> dict[date, Minutes]:
    prefix = f"bars/market={market}/symbol={symbol}_FUT_"
    names = sorted({key[len(prefix):].split("/")[0] for key, _ in lake.store.list(f"bars/market={market}/")
                    if key.startswith(prefix)})
    out = {}
    for e in names:
        if e < START.isoformat():
            continue
        m = _bars(lake, market, f"{symbol}_FUT_{e}")
        if m is not None and len(m.o):
            out[date.fromisoformat(e)] = m
    return out


def text(symbol: str, span: str, results: list[dict]) -> str:
    heads = ("trades", "win %", "PF", "Sharpe", "return %", "max DD %", "a day", "pts/trade")     # the last is extra
    lines = [f"######## {symbol}: {span}"]
    for r in results:
        lines += ["", f"== {symbol} {r['size']} minute, {r['way']} ==", f"{'':9}" + "".join(f"{h:>10}" for h in heads)]
        if r["note"]:
            lines.insert(-1, r["note"])
        for name, m in r["rows"]:
            if m:
                cells = [f"{m['total_trades']:>10}"] + [f"{'-':>10}" if m[k] is None else f"{m[k]:>10.2f}"
                                                        for k in (*SEVEN[1:], "points")]
                lines.append(f"{name:9}" + "".join(cells))
    return "\n".join(lines)


def main() -> None:
    lake = Lake.from_env()
    print(f"Run {datetime.now():%Y-%m-%d %H:%M}. Days after {END} are not read.", flush=True)
    for symbol, (market, lot) in INDIA.items():
        index = _bars(lake, market, symbol)
        if index is None:
            print(f"{symbol}: no index bars stored", flush=True)
            continue
        contracts = _contracts(lake, market, symbol)
        span = f"index {as_date(index.day[0])} to {as_date(index.day[-1])}, {len(contracts)} futures contracts"
        print(text(symbol, span, india(index, contracts, market, lot)), flush=True)
    for symbol in US:
        adjusted = _globex(lake, symbol)
        raw = _globex(lake, f"{symbol}_RAW")
        if adjusted is None or raw is None:
            print(f"{symbol}: no bars stored", flush=True)
            continue
        span = f"{as_date(adjusted.day[0])} to {as_date(adjusted.day[-1])}"
        print(text(symbol, span, us(adjusted, raw, symbol)), flush=True)


if __name__ == "__main__":
    main()
