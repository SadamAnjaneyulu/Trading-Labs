"""How close does a fitted Heston model come to stored Nifty option prices it was not fitted to?

A pricing check, not a strategy test. The rules were approved by the user before any price was read.

Days       22 Jun 2023 to 13 Nov 2024, all already seen.
Times      09:30, 12:00 and 14:30 IST. A contract's price is the close of its last 1 minute bar that closed in the
           5 minutes up to the reading. The stored history has no bid or ask.
Expiries   The two nearest that have not expired. Expiry day sessions are reported apart.
Forward    From put call parity (options.implied_forward). Rate 6.5%.
Quotes     Out of the money, at least 0.5 points (10 ticks), within 3 at the money standard deviations, and at
           least 6 in each expiry.
Fit        Every other strike of each expiry, both expiries together.
Score      The strikes left out: price miss in points, implied volatility miss in volatility points, and the share
           beyond 10 points and beyond 2 volatility points.

Prints summary numbers only: the log of a public repository is public. Writes nothing to the lake.
Run: python -m engine.heston_check OUTPUT.json [FROM TO]
"""
from __future__ import annotations

import io
import json
import math
import multiprocessing
import sys
from collections import Counter
from datetime import date, datetime, time, timedelta

import numpy as np
import pyarrow.parquet as pq

from .lake import Lake
from .options import (IST, SECONDS_PER_YEAR, OptionsError, calibrate_heston, heston_price, implied_forward,
                      implied_vol)
from .straddle_study import minute_of_day

FIRST, LAST = date(2023, 6, 22), date(2024, 11, 13)
TIMES = ("09:30", "12:00", "14:30")
RATE = 0.065
STALE = 5
FLOOR_PRICE = 0.5
REACH = 3.0
PRICE_LIMIT, IV_LIMIT = 10.0, 2.0
PREFIX = "options/market=nse/underlying=NIFTY/expiry="
OPEN = 9 * 60 + 15


def snapshot(chains: list[tuple[date, dict]], now: datetime) -> tuple[list[dict] | None, str]:
    """`chains` is [(expiry, {(strike, is_call): price})] nearest first. Returns one slice per expiry, or why not."""
    slices = []
    for expiry, prices in chains:
        T = (datetime.combine(expiry, time(15, 30), IST) - now).total_seconds() / SECONDS_PER_YEAR
        K = np.array(sorted({k for k, _ in prices}))
        if T <= 0 or not len(K):
            return None, "an expiry has no recent price"
        call = np.array([prices.get((k, True), np.nan) for k in K])
        put = np.array([prices.get((k, False), np.nan) for k in K])
        try:
            F, _ = implied_forward(K, call, put, T, RATE)
        except OptionsError:
            return None, "no forward"
        otm = K >= F
        price = np.where(otm, call, put)
        keep = np.isfinite(price) & (price >= FLOOR_PRICE)
        K, price, otm = K[keep], price[keep], otm[keep]
        iv = implied_vol(price, F, K, T, RATE, otm) if len(K) else np.array([])
        good = np.isfinite(iv)
        K, price, otm, iv = K[good], price[good], otm[good], iv[good]
        if not len(K):
            return None, "no usable quote"
        atm = float(iv[np.argmin(np.abs(np.log(K / F)))])
        near = np.abs(np.log(K / F)) <= REACH * atm * math.sqrt(T)
        s = {"F": F, "T": T, "K": K[near], "mid": price[near], "call": otm[near], "iv": iv[near], "atm": atm}
        if len(s["K"]) < 6:                                  # three to fit on and three to score
            return None, "fewer than 6 quotes in an expiry"
        slices.append(s)
    return slices, ""


def halves(s: dict) -> tuple[dict, dict]:
    """Every other strike to fit on, the rest to score."""
    take = lambda i: {**s, **{k: s[k][i::2] for k in ("K", "mid", "call", "iv")}}
    return take(0), take(1)


def score(fit: dict, test: list[dict]) -> list[tuple]:
    """Per scored quote: (expiry rank, sd from the forward, price miss, volatility miss in points or nan)."""
    rows = []
    for rank, s in enumerate(test):
        price = heston_price(s["F"], s["K"], s["T"], RATE, fit, s["call"])
        finite = np.isfinite(price)
        iv = np.full(price.shape, np.nan)
        if finite.any():
            iv[finite] = implied_vol(price[finite], s["F"], s["K"][finite], s["T"], RATE, s["call"][finite])
        away = np.abs(np.log(s["K"] / s["F"])) / (s["atm"] * math.sqrt(s["T"]))
        for a, p, m, v, w in zip(away, price, s["mid"], iv, s["iv"]):
            rows.append((rank, float(a), float(abs(p - m)), float(abs(v - w) * 100)))
    return rows


def site_fit(slices: list[dict]) -> dict:
    out = calibrate_heston(slices, RATE)
    return {"params": out["params"], "accepted": None, "reasons": [f"{k} at limit" for k in out["at_bound"]]}


FITTERS = {"site": site_fit}


def one(task: tuple) -> dict:
    """One reading: fit on half the strikes with each fitter and score the other half."""
    day, clock, expiry_day, slices = task
    fit, test = zip(*(halves(s) for s in slices))
    out = {"day": day, "time": clock, "expiry_day": expiry_day, "fits": {}}
    for name, fitter in FITTERS.items():
        try:
            f = fitter(list(fit))
            out["fits"][name] = {**f, "rows": score(f["params"], list(test))}
        except (OptionsError, ValueError, ArithmeticError) as e:
            out["fits"][name] = {"failed": type(e).__name__}
    return out


def last_prices(t, day: int, minute: int) -> dict:
    """{(strike, is_call): close} for one expiry at `minute` (after midnight, IST) of `day` (days since 1970)."""
    days, minutes, strike, call, close = t
    at = minute - OPEN
    rows = np.flatnonzero((days == day) & (minutes >= at - STALE) & (minutes < at))
    rows = rows[np.argsort(minutes[rows], kind="stable")]
    return {(float(strike[i]), bool(call[i])): float(close[i]) for i in rows}     # the latest bar wins


def tasks(lake: Lake, first: date, last: date, coverage: Counter):
    bars = lake.read_bars("nse", "NIFTY", "1m", first.isoformat(), f"{last.isoformat()}T23:59:00+00:00",
                          hours="09:15-15:30 Asia/Kolkata")
    sessions = sorted({date(1970, 1, 1) + timedelta(days=int(d)) for d in minute_of_day(bars["ts"])[0]})
    prefix = PREFIX
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0])
                      for k, _ in lake.store.list(prefix[:-len("expiry=")]) if k.startswith(prefix))
    if not sessions or not expiries:
        raise RuntimeError("Nifty 1 minute bars or option files are not stored.")  # SystemExit hangs a pool
    loaded: dict[date, tuple] = {}

    def load(e: date) -> tuple:
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        t = pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "close"])
        days, minutes = minute_of_day(t["ts"])
        return (days, minutes, np.asarray(t["strike"].to_numpy(zero_copy_only=False), dtype=float),
                np.array([r == "C" for r in t["right"].to_pylist()], dtype=bool),
                np.asarray(t["close"].to_numpy(zero_copy_only=False), dtype=float))

    for today in sessions:
        ahead = [e for e in expiries if e >= today][:2]
        coverage["sessions"] += 1
        if len(ahead) < 2 or (ahead[0] - today).days > 10 or (ahead[1] - ahead[0]).days > 21:
            coverage["skipped session: no two stored expiries close ahead"] += 1
            continue
        for e in [e for e in loaded if e not in ahead]:
            del loaded[e]
        for e in ahead:
            if e not in loaded:
                loaded[e] = load(e)
        day = (today - date(1970, 1, 1)).days
        for clock in TIMES:
            hour, mins = map(int, clock.split(":"))
            chains = [(e, last_prices(loaded[e], day, hour * 60 + mins)) for e in ahead]
            slices, why = snapshot(chains, datetime.combine(today, time(hour, mins), IST))
            if slices is None:
                coverage[f"skipped reading: {why}"] += 1
                continue
            coverage["readings"] += 1
            coverage["expiry day readings"] += ahead[0] == today
            yield today.isoformat(), clock, ahead[0] == today, slices


def numbers(rows: list[tuple]) -> dict:
    price = np.array([r[2] for r in rows])
    iv = np.array([r[3] for r in rows])
    p, v = price[np.isfinite(price)], iv[np.isfinite(iv)]
    return {"quotes": len(rows), "no_model_price": int((~np.isfinite(price)).sum()),
            "price_median": float(np.median(p)), "price_p95": float(np.percentile(p, 95)),
            "iv_median": float(np.median(v)), "iv_p95": float(np.percentile(v, 95)),
            "over_price_limit": float(np.mean(p > PRICE_LIMIT)),
            # No model volatility counts as beyond the limit, as it does in the package.
            "over_iv_limit": float(np.mean(~(iv <= IV_LIMIT)))}


def summarise(results: list[dict], coverage: Counter) -> dict:
    out = {"coverage": dict(coverage), "fitters": {}}
    for name in FITTERS:
        fits = [(r, r["fits"][name]) for r in results]
        good = [(r, f) for r, f in fits if "rows" in f]
        groups: dict[str, list] = {}
        for r, f in good:
            kind = "expiry day" if r["expiry_day"] else "other days"
            for row in f["rows"]:
                rank, away = ("nearest", "next")[row[0]], "within 1 sd" if row[1] <= 1 else "1 to 3 sd"
                for key in ("all", f"{kind}, {rank} expiry", f"{kind}, {rank} expiry, {r['time']}",
                            f"{kind}, {rank} expiry, {away}"):
                    groups.setdefault(key, []).append(row)
        judged = [f for _, f in good if f["accepted"] is not None]
        out["fitters"][name] = {
            "fits": len(good), "failed": dict(Counter(f["failed"] for _, f in fits if "failed" in f)),
            "accepted": sum(f["accepted"] for f in judged) if judged else None,
            "reasons": dict(Counter(x for _, f in good for x in f["reasons"])),
            "groups": {k: numbers(v) for k, v in sorted(groups.items())}}
    return out


def table(result: dict) -> str:
    lines = [f"Coverage: {json.dumps(result['coverage'])}"]
    for name, f in result["fitters"].items():
        accepted = "" if f["accepted"] is None else f", accepted {f['accepted']}"
        lines += ["", f"== {name}: fits {f['fits']}{accepted}, failed {json.dumps(f['failed'])}",
                  f"   reasons {json.dumps(f['reasons'])}",
                  f"{'':44}{'quotes':>8}{'pts med':>9}{'pts p95':>9}{'vol med':>9}{'vol p95':>9}{'>10 pts':>9}{'>2 vol':>8}{'none':>6}"]
        for key, g in f["groups"].items():
            lines.append(f"{key:44}{g['quotes']:>8}{g['price_median']:>9.2f}{g['price_p95']:>9.2f}{g['iv_median']:>9.2f}"
                         f"{g['iv_p95']:>9.2f}{g['over_price_limit']:>9.1%}{g['over_iv_limit']:>8.1%}{g['no_model_price']:>6}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> None:
    args = sys.argv[1:] if argv is None else argv
    first, last = (date.fromisoformat(a) for a in args[1:3]) if len(args) > 2 else (FIRST, LAST)
    first, last = max(first, FIRST), min(last, LAST)        # never past the days already seen
    coverage: Counter = Counter()
    results = []
    with multiprocessing.get_context("fork").Pool() as pool:
        for r in pool.imap_unordered(one, tasks(Lake.from_env(), first, last, coverage), chunksize=4):
            results.append(r)
            if len(results) % 100 == 0:
                print(f"{len(results)} readings fitted", flush=True)
    results.sort(key=lambda r: (r["day"], r["time"]))
    if not results:
        raise SystemExit(f"No reading could be fitted: {dict(coverage)}")
    result = summarise(results, coverage)
    with open(args[0], "w") as f:
        json.dump(result, f, indent=1)
    print(table(result))


if __name__ == "__main__":
    main()
