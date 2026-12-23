"""Does the 09:15 move forecast, set against the option price, pick the days to sell or buy a Nifty straddle?

The rules below were written before any option price was read for this test.

Data    NIFTY options, 1 minute, sessions from 10 July 2025 to 31 March 2026. Sessions from 1 April 2026 are not
        read. Nifty and India VIX before them are inputs.
Trade   The nearest expiry (that day's own on expiry day), call and put at the strike nearest Nifty at 09:20.
        The price known at 09:20 sets the signal; the trade is made at the open of the 09:20 minute and closed at
        the last price up to 15:15. No stop and no wings, one lot.
Model   The 09:15 card's forecast of the day's variance, fitted only before 18 November 2024.
Option  The variance a day that the straddle price implies: (straddle / (0.8 x Nifty)) squared, divided by the
        weekdays left to expiry, today counted.
Signal  Today's forecast over option variance, ranked among earlier days of this data (at least 20). Top third:
        buy. Bottom third: sell. Middle: wait.
Costs   Zerodha's published option charges on 23 December 2026, and 1 point of slippage a leg each way. Shown
        also at 0 and 2 points.
Pass    Selling and buying are judged apart. A side passes if its chosen days average more than zero after costs,
        more than doing it every day, by more than random picks of as many days would 97.5 times in 100, and
        above every day in both halves.
Rival   The same rule with the forecast replaced by the average realised variance of the last 5 days.

Writes nothing to the lake. Run: python -m engine.straddle_study OUTPUT.json
"""
from __future__ import annotations

import io
import json
import sys
from datetime import date, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from . import day_study as ds
from . import morning
from .lake import Lake
from .vol_study import HOURS, START, _clean

FIRST, LAST = date(2025, 7, 10), date(2026, 3, 31)
FROZEN_BEFORE = date(2024, 11, 18)
# Minutes after 09:15 at which a bar starts: the 09:19 bar, the 09:20 bar, and the 15:14 bar, the last to have
# closed by 15:15.
SIGNAL, ENTRY, EXIT = 4, 5, 359
WARM = 20
LOT = 65
SLIPPAGE = (0.0, 1.0, 2.0)
DRAWS = 20_000


# ------------------------------------------------------------------ data
def minute_of_day(ts: pa.ChunkedArray) -> tuple[np.ndarray, np.ndarray]:
    """The day (days since 1970) and the minutes after 09:15 of each bar."""
    second = np.asarray(ts.cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    return second // 86400, (second % 86400 - ds.OPEN_UTC) // 60


def quotes(t: pa.Table) -> dict[int, dict]:
    """One expiry's bars as {day: {(strike, right): (minutes, opens, closes)}}, in time order, those closed by 15:15."""
    day, minute = minute_of_day(t["ts"])
    strike = np.asarray(t["strike"].to_numpy(zero_copy_only=False), dtype=float)
    call = np.array([r == "C" for r in t["right"].to_pylist()])
    o, c = (np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("open", "close"))
    keep = np.flatnonzero((minute >= 0) & (minute <= EXIT))
    order = keep[np.lexsort((minute[keep], call[keep], strike[keep], day[keep]))]
    out: dict[int, dict] = {}
    if not len(order):
        return out
    cut = np.flatnonzero((np.diff(day[order]) != 0) | (np.diff(strike[order]) != 0) | (np.diff(call[order]) != 0)) + 1
    for part in np.split(order, cut):
        i = part[0]
        leg = (float(strike[i]), "C" if call[i] else "P")
        out.setdefault(int(day[i]), {})[leg] = (minute[part], o[part], c[part])
    return out


def straddle(chain: dict, spot: float) -> dict | None:
    """The at the money call and put: price known at 09:20, price paid at 09:20 and price at 15:15."""
    strikes = sorted({k for k, r in chain if (k, "C") in chain and (k, "P") in chain})
    if not strikes:
        return None
    strike = min(strikes, key=lambda k: abs(k - spot))
    known = entry = exit_ = 0.0
    for right in "CP":
        minute, opens, closes = chain[(strike, right)]
        before, at = np.flatnonzero(minute <= SIGNAL), np.flatnonzero(minute == ENTRY)
        if not len(before) or not len(at):
            return None
        price = opens[at[0]] if np.isfinite(opens[at[0]]) else closes[at[0]]
        known, entry, exit_ = known + closes[before[-1]], entry + price, exit_ + closes[-1]
    return {"strike": strike, "known": float(known), "entry": float(entry), "exit": float(exit_)}


# ------------------------------------------------------------------ the two forecasts and the trade
def forecasts(d: ds.Days, vix_by_day: dict[date, float]) -> dict[date, tuple[float, float]]:
    """Each day's variance as the frozen 09:15 model and the last 5 days would have had it at the open."""
    s = ds.shape(d)
    tomorrow = d.dates[-1] + timedelta(days=1)
    p = morning._prepare(d, vix_by_day, tomorrow, float(s["close"][-1]), FROZEN_BEFORE)
    recent = ds.mean_before(np.maximum(s["rv"], 1e-12), 5)
    return {x: (float(p["var"][i]), float(recent[i])) for i, x in enumerate(d.dates)}


def implied(price: float, spot: float, today: date, expiry: date) -> float:
    left = int(np.busday_count(today, expiry)) + 1
    return (price / (0.8 * spot)) ** 2 / left


def charges(sold: float, bought: float) -> float:
    """Points a straddle: 4 orders of Rs 20, STT on what is sold, exchange and SEBI fees, GST and stamp."""
    turnover = sold + bought
    fees = 4 * 20 / LOT + 0.0003553 * turnover + 0.000001 * turnover
    return float(fees * 1.18 + 0.0015 * sold + 0.00003 * bought)


def signal(ratio: np.ndarray) -> np.ndarray:
    """-1 sell, +1 buy, 0 wait, NaN while there are too few earlier days."""
    out = np.full(len(ratio), np.nan)
    for t in range(WARM, len(ratio)):
        rank = float((ratio[:t] <= ratio[t]).mean())
        out[t] = -1 if rank <= 1 / 3 else 1 if rank > 2 / 3 else 0
    return out


def metrics(pnl: np.ndarray, taken: np.ndarray) -> dict:
    """The seven numbers for the trades taken, in points after costs; days not taken earn nothing."""
    trades, daily = pnl[taken], np.where(taken, pnl, 0.0)
    if not len(trades):
        return {"trades": 0}
    lost = -trades[trades < 0].sum()
    total = np.cumsum(daily)
    return {"trades": int(len(trades)), "win_rate": float((trades > 0).mean()),
            "profit_factor": float(trades[trades > 0].sum() / lost) if lost else None,
            "sharpe": float(daily.mean() / daily.std() * np.sqrt(252)) if daily.std() else None,
            "return_points": float(total[-1]), "max_drawdown_points": float((np.maximum.accumulate(np.r_[0, total]) - np.r_[0, total]).max()),
            "trades_a_day": float(len(trades) / len(pnl)), "worst": float(trades.min())}


def judge(pnl: np.ndarray, taken: np.ndarray) -> dict:
    """Chosen days against doing it every day."""
    k = int(taken.sum())
    if k < 2:
        return {"days": k, "passes": False}
    rng = np.random.default_rng(0)
    draws = np.array([rng.choice(pnl, k, replace=False).mean() for _ in range(DRAWS)])
    mine, half = float(pnl[taken].mean()), len(pnl) // 2
    gaps = [float(pnl[a][taken[a]].mean() - pnl[a].mean()) if taken[a].any() else None
            for a in (slice(0, half), slice(half, None))]
    luck = float((draws >= mine).mean())
    return {"days": k, "average": mine, "every_day": float(pnl.mean()), "luck": luck, "halves": gaps,
            "passes": bool(mine > 0 and mine > pnl.mean() and luck < 0.025 and all(g is not None and g > 0 for g in gaps))}


def study(rows: list[dict]) -> dict:
    """rows: one per day with today, expiry, spot, known, entry, exit, model, recent. In date order."""
    option = np.array([implied(r["known"], r["spot"], r["today"], r["expiry"]) for r in rows])
    out: dict = {"days": len(rows)}
    move = np.array([r["exit"] - r["entry"] for r in rows])
    cost = {side: np.array([charges(r["entry"], r["exit"]) if side == "sell" else charges(r["exit"], r["entry"])
                            for r in rows]) for side in ("sell", "buy")}
    for name in ("model", "recent"):
        says = signal(np.array([r[name] for r in rows]) / option)
        on = np.isfinite(says)
        for slip in SLIPPAGE:
            part = {}
            for side, way, want in (("sell", -1, -1), ("buy", 1, 1)):
                pnl = (way * move - cost[side] - 4 * slip)[on]
                taken = says[on] == want
                part[side] = {"signal": metrics(pnl, taken), "every_day": metrics(pnl, np.ones(len(pnl), bool)),
                              "test": judge(pnl, taken)}
            out[f"{name}_slip_{slip:g}"] = part
        left = np.array([int(np.busday_count(r["today"], r["expiry"])) + 1 for r in rows])[on]
        out[name + "_by_days_left"] = {int(n): {"sell": int((says[on][left == n] == -1).sum()),
                                               "buy": int((says[on][left == n] == 1).sum()),
                                               "days": int((left == n).sum())} for n in np.unique(left)}
    out["signal_days"] = max(len(rows) - WARM, 0)
    return out


# ------------------------------------------------------------------ one run
def rows(lake: Lake) -> tuple[list[dict], dict]:
    end = f"{LAST.isoformat()}T23:59:00+00:00"
    read = lambda symbol: lake.read_bars("nse", symbol, "1m", START, end, hours=HOURS)
    bars, v = read("NIFTY"), read("INDIAVIX")
    d = ds.to_days(bars)
    vix = {x: float(c) for x, c in zip(v["session_date"].to_pylist(), v["close"].to_pylist()) if c and c > 0}
    f = forecasts(d, vix)
    day, minute = minute_of_day(bars["ts"])
    close = np.asarray(bars["close"].to_numpy(zero_copy_only=False), dtype=float)
    spot = {int(x): float(c) for x, m, c in zip(day, minute, close) if m == SIGNAL}

    under = "options/market=nse/underlying=NIFTY/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(key[len(prefix):].split("/")[0])
                      for key, _ in lake.store.list(under) if key.startswith(prefix))   # a folder lists, half a name does not
    wanted = [x for x in d.dates if FIRST <= x <= LAST]
    epoch = date(1970, 1, 1)
    out, dropped, held = [], {"no expiry": 0, "no Nifty at 09:20": 0, "no option prices": 0, "no forecast": 0}, {}
    for today in wanted:
        n = (today - epoch).days
        expiry = next((e for e in expiries if e >= today), None)
        if expiry is None or (expiry - today).days > 7:
            dropped["no expiry"] += 1
            continue
        if expiry not in held:
            data = lake.store.get(f"{prefix}{expiry.isoformat()}/data.parquet")
            t = pq.read_table(io.BytesIO(data), columns=["ts", "strike", "right", "open", "close"])
            day_of, _ = minute_of_day(t["ts"])             # an early April expiry also holds days not to be read
            held = {expiry: quotes(t.filter(pa.array(day_of <= (LAST - epoch).days)))}
        if n not in spot:
            dropped["no Nifty at 09:20"] += 1
            continue
        trade = straddle(held[expiry].get(n, {}), spot[n])
        if trade is None:
            dropped["no option prices"] += 1
            continue
        model, recent = f[today]
        if not (np.isfinite(model) and np.isfinite(recent)):
            dropped["no forecast"] += 1
            continue
        out.append({"today": today, "expiry": expiry, "spot": spot[n], "model": model, "recent": recent} | trade)
    return out, dropped


def run(lake: Lake) -> dict:
    found, dropped = rows(lake)
    print(f"Days with a trade: {len(found)}. Dropped: {dropped}", flush=True)
    out = study(found) | {"dropped": dropped}
    print(json.dumps(_clean(out)), flush=True)
    return out


if __name__ == "__main__":
    result = _clean(run(Lake.from_env()))
    with open(sys.argv[1], "w") as fh:
        json.dump(result, fh, allow_nan=False)
