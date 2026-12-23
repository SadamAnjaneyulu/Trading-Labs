"""What a Nifty straddle sold for a week earns, left alone and hedged. A description of past weeks, not a test of a rule.

Trade   For each expiry, sell the call and put at the strike nearest Nifty at 09:20 on the first session after the
        previous expiry, at the open of the 09:20 minute. Buy both back at the last price up to 15:15 on expiry day.
Hedge   Three ways, each shown: not at all, once a day at 15:15, every 30 minutes. The hedge holds the straddle's
        delta in the index, from each leg's own price at that moment (Black 76, Nifty as the forward, rate 0).
        Index prices stand in for the future's, so basis changes are left out. Any fraction of a lot can be held,
        which needs a position of many lots.
Costs   Zerodha's published charges on 23 December 2026 (zerodha.com/charges): options as in straddle_study, futures
        STT 0.05% on sales, exchange 0.00183%, SEBI Rs 10 a crore, GST on those two, stamp 0.002% on buys,
        Rs 20 an order spread over one lot. 1 point of slippage a unit on every option leg and every hedge trade.
Read    Only sessions from --from to --to. A week is used only when all of it is inside.

Figures are index points for one straddle. Writes nothing to the lake.
Run: python -m engine.hedged_straddle FROM TO OUTPUT.json
"""
from __future__ import annotations

import argparse
import io
import json
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from .lake import Lake
from .options import greeks, implied_vol
from .straddle_study import ENTRY, EXIT, LOT, charges, minute_of_day
from .vol_study import HOURS, _clean

YEAR = 365 * 86400
EPOCH = date(1970, 1, 1)
EXCHANGE, SEBI, GST = 0.0000183, 0.000001, 1.18
SELL_RATE = 0.0005 + (EXCHANGE + SEBI) * GST
BUY_RATE = 0.00002 + (EXCHANGE + SEBI) * GST
ORDER = 20 / LOT * GST
SLIP = 1.0
SCHEDULES = {"none": "Not hedged", "daily": "Hedged once a day", "half_hour": "Hedged every 30 minutes"}


def years_left(at: np.ndarray, expiry: float) -> np.ndarray:
    return np.maximum(expiry - at, 60) / YEAR


def straddle_delta(index: float, strike: float, T: float, call: float, put: float) -> float:
    """Delta of one call plus one put, read from the out of the money leg's price. Past any sensible volatility
    (a price with no time value left), the legs are worth their intrinsic value and so is their delta."""
    is_call = strike >= index
    iv = float(implied_vol(call if is_call else put, index, strike, T, 0.0, is_call))
    if not (np.isfinite(iv) and iv > 0):
        return float(np.sign(index - strike))
    return float(sum(greeks(index, strike, T, iv, 0.0, side)["delta"] for side in (True, False)))


def schedule(name: str, day: np.ndarray, minute: np.ndarray) -> np.ndarray:
    """The bars at which the hedge is reset. Entry is one of them whenever there is a hedge at all."""
    out = np.zeros(len(day), dtype=bool)
    if name == "none":
        return out
    last = np.r_[day[1:] != day[:-1], True]
    out[0] = True
    return out | last | ((minute % 30 == 29) if name == "half_hour" else False)


def hedge(at: np.ndarray, index: np.ndarray, call: np.ndarray, put: np.ndarray, strike: float, expiry: float,
          reset: np.ndarray) -> dict:
    """The index hedge of a sold straddle. `reset` marks the bars where the holding is brought back to delta;
    the last bar closes it. Returns what the holding made, what trading it cost and how many orders it took."""
    held = made = cost = 0.0
    orders = 0
    left = years_left(at, expiry)
    for i in range(len(at)):
        if i:
            made += held * (index[i] - index[i - 1])
        closing = i == len(at) - 1
        if not (reset[i] or closing):
            continue
        want = 0.0 if closing else straddle_delta(index[i], strike, left[i], call[i], put[i])
        trade = want - held
        if abs(trade) < 1e-9:
            continue
        cost += abs(trade) * (index[i] * (BUY_RATE if trade > 0 else SELL_RATE) + SLIP) + ORDER
        orders, held = orders + 1, want
    return {"made": float(made), "cost": float(cost), "orders": orders}


def realised(at: np.ndarray, index: np.ndarray) -> float:
    """Yearly volatility of the holding period from 5 minute moves, nights and weekends inside, on the same
    calendar clock the implied volatility uses."""
    five = np.log(index[::5] if (len(index) - 1) % 5 == 0 else np.r_[index[::5], index[-1]])
    return float(np.sqrt(np.sum(np.diff(five) ** 2) * YEAR / (at[-1] - at[0])))


def week(at: np.ndarray, day: np.ndarray, minute: np.ndarray, index: np.ndarray, call: np.ndarray, put: np.ndarray,
         strike: float, expiry: float, sold: float) -> dict:
    """One expiry, from the sale (`sold` is both legs' price) to the buy back at the last bar."""
    bought = float(call[-1] + put[-1])
    option = sold - bought
    option_cost = charges(sold, bought) + 4 * SLIP
    is_call = strike >= index[0]
    iv = float(implied_vol(call[0] if is_call else put[0], index[0], strike, float(years_left(at[:1], expiry)[0]),
                           0.0, is_call))
    out = {"sold": float(sold), "bought": bought, "option": option, "option_cost": float(option_cost),
           "implied": iv, "realised": realised(at, index)}
    for name in SCHEDULES:
        h = hedge(at, index, call, put, strike, expiry, schedule(name, day, minute))
        out[name] = h | {"net": option - option_cost + h["made"] - h["cost"]}
    return out


def summary(net: np.ndarray) -> dict:
    """The seven figures, one trade a week."""
    lost = -net[net < 0].sum()
    total = np.cumsum(net)
    return {"trades": int(len(net)), "win_rate": float((net > 0).mean()),
            "profit_factor": float(net[net > 0].sum() / lost) if lost else None,
            "sharpe": float(net.mean() / net.std(ddof=1) * np.sqrt(52)) if len(net) > 1 and net.std() > 0 else None,
            "return_points": float(total[-1]),
            "max_drawdown_points": float((np.maximum.accumulate(np.r_[0, total]) - np.r_[0, total]).max()),
            "trades_a_week": 1.0}


def weeks(lake: Lake, first: date, last: date) -> tuple[list[dict], dict]:
    under = "options/market=nse/underlying=NIFTY/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(key[len(prefix):].split("/")[0])
                      for key, _ in lake.store.list(under) if key.startswith(prefix))
    bars = lake.read_bars("nse", "NIFTY", "1m", first.isoformat(), f"{last.isoformat()}T23:59:00+00:00", hours=HOURS)
    day, minute = minute_of_day(bars["ts"])
    seconds = np.asarray(bars["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    open_, close = (np.asarray(bars[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("open", "close"))
    dropped = {"starts before the first day": 0, "no week before it": 0, "no Nifty prices": 0, "no option prices": 0}
    out = []
    for before, expiry in zip([None, *expiries], expiries):
        if expiry < first or expiry > last:
            continue
        if before is None or (expiry - before).days > 8:
            dropped["no week before it"] += 1
            continue
        if before < first:
            dropped["starts before the first day"] += 1
            continue
        a, b = (before - EPOCH).days, (expiry - EPOCH).days
        rows = np.flatnonzero((day > a) & (day <= b) & (minute >= 0) & (minute <= EXIT))
        if len(rows):
            rows = rows[np.flatnonzero((day[rows] > day[rows[0]]) | (minute[rows] >= ENTRY))]
        if not len(rows) or minute[rows[0]] != ENTRY or day[rows[-1]] != b or minute[rows[-1]] != EXIT:
            dropped["no Nifty prices"] += 1
            continue
        data = lake.store.get(f"{prefix}{expiry.isoformat()}/data.parquet")
        t = pq.read_table(io.BytesIO(data), columns=["ts", "strike", "right", "open", "close"])
        if missing_first_day(t, a, int(day[rows[0]])):
            dropped["no Nifty prices"] += 1
            continue
        legs = price_legs(t, seconds[rows], open_[rows[0]])
        if legs is None:
            dropped["no option prices"] += 1
            continue
        strike, call, put, sold = legs
        ends = datetime.combine(expiry, datetime.min.time(), timezone.utc) + timedelta(hours=10)   # 15:30 IST
        # Each bar is stamped with its start; its close is a minute later. The path starts at the sale itself,
        # the first bar's open, so the hedge is on from that moment.
        at = np.r_[seconds[rows[0]], seconds[rows] + 60]
        out.append({"expiry": expiry.isoformat(), "sessions": int(len(np.unique(day[rows]))), "strike": strike} |
                   week(at, np.r_[day[rows[0]], day[rows]], np.r_[minute[rows[0]], minute[rows]],
                        np.r_[open_[rows[0]], close[rows]], call, put, strike, ends.timestamp(), sold))
    return out, dropped


def missing_first_day(t: pa.Table, before: int, entry: int) -> bool:
    """True when the options traded on a day between the previous expiry and the entry day: the index bars then
    lack the week's first session, and the week would be sold late."""
    day, minute = minute_of_day(t["ts"])
    return bool(((day > before) & (day < entry) & (minute >= 0) & (minute <= EXIT)).any())


def price_legs(t: pa.Table, seconds: np.ndarray, spot: float) -> tuple[float, np.ndarray, np.ndarray, float] | None:
    """The strike nearest `spot` that traded on both sides in the first minute. Each leg comes as its price at the
    sale (that minute's open) followed by its latest trade as of every bar of `seconds`, whenever that trade was.
    Last, what the two sold for."""
    when = np.asarray(t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    strike = np.asarray(t["strike"].to_numpy(zero_copy_only=False), dtype=float)
    call = np.array([r == "C" for r in t["right"].to_pylist()])
    open_, close = (np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("open", "close"))
    first = when == seconds[0]
    both = np.intersect1d(strike[first & call], strike[first & ~call])
    if not len(both):
        return None
    chosen = float(both[np.argmin(np.abs(both - spot))])
    prices, sold = [], 0.0
    for side in (call, ~call):
        mine = np.flatnonzero((strike == chosen) & side & np.isfinite(close))
        mine = mine[np.argsort(when[mine], kind="stable")]
        if not (when[mine] == seconds[0]).any():
            return None
        entry = mine[when[mine] == seconds[0]][0]
        price = float(open_[entry] if np.isfinite(open_[entry]) else close[entry])
        latest = np.searchsorted(when[mine], seconds, side="right") - 1
        sold += price
        prices.append(np.r_[price, close[mine][latest]])
    return chosen, prices[0], prices[1], sold


def run(lake: Lake, first: date, last: date) -> dict:
    found, dropped = weeks(lake, first, last)
    if not found:
        return {"weeks": 0, "dropped": dropped}
    out = {"weeks": len(found), "from": found[0]["expiry"], "to": found[-1]["expiry"], "dropped": dropped,
           "implied_above_realised": int(sum(w["implied"] > w["realised"] for w in found)),
           "average_implied": float(np.mean([w["implied"] for w in found])),
           "average_realised": float(np.mean([w["realised"] for w in found]))}
    for name in SCHEDULES:
        out[name] = summary(np.array([w[name]["net"] for w in found])) | {
            "average_hedge_cost": float(np.mean([w[name]["cost"] for w in found]))}
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("first", type=date.fromisoformat)
    ap.add_argument("last", type=date.fromisoformat)
    ap.add_argument("output")
    args = ap.parse_args()
    result = _clean(run(Lake.from_env(), args.first, args.last))
    print(json.dumps(result), flush=True)          # totals only: logs of this repository are public
    with open(args.output, "w") as fh:
        json.dump(result, fh, allow_nan=False)
