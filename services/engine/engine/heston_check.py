"""How close does a fitted Heston model come to stored Nifty option prices it was not fitted to?

A pricing check, not a strategy test. The rules were approved by the user before any price was read.

Days       22 Jun 2023 to 13 Nov 2024, all already seen.
Times      09:30, 12:00 and 14:30 IST. A contract's price is the close of its last 1 minute bar that closed in the
           5 minutes up to the reading. The stored history has no bid or ask.
Expiries   The two nearest that have not expired. Expiry day sessions are reported apart.
Forward    From put call parity (options.implied_forward). Rate 6.5%.
Quotes     Out of the money, at least 0.5 points (10 ticks), within 3 at the money standard deviations, and at
           least 6 in each expiry.
Fit        Every other strike of each expiry: both expiries together, or each expiry on its own with kappa and
           theta held (3 and the at the money variance, as the live page does).
Package    A calibrator supplied at run time in HESTON_PKG (base64 of a tar.gz of heston_from_scratch.py and
           heston_numpy.py) is run on the same quotes, two expiries and one, with spread and with vega weights.
           The history has no bid or ask, so bid = ask = price and its 0.25 point floor sets the scale. It is
           not in the repository: nothing of it, and no traceback from it, is printed.
Score      The strikes left out: price miss in points, implied volatility miss in volatility points, and the share
           beyond 10 points and beyond 2 volatility points.

Prints summary numbers only: the log of a public repository is public. Writes nothing to the lake.
Run: python -m engine.heston_check OUTPUT.json [FROM TO]
"""
from __future__ import annotations

import base64
import io
import json
import math
import multiprocessing
import os
import sys
import tarfile
import tempfile
import warnings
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


def score(params: list[dict], test: list[dict]) -> list[tuple]:
    """`params` holds one set for each expiry. Per scored quote: (expiry rank, sd from the forward, price miss,
    volatility miss in points or nan)."""
    rows = []
    for rank, (p, s) in enumerate(zip(params, test)):
        if p is None:
            continue
        price = heston_price(s["F"], s["K"], s["T"], RATE, p, s["call"])
        finite = np.isfinite(price)
        iv = np.full(price.shape, np.nan)
        if finite.any():
            iv[finite] = implied_vol(price[finite], s["F"], s["K"][finite], s["T"], RATE, s["call"][finite])
        away = np.abs(np.log(s["K"] / s["F"])) / (s["atm"] * math.sqrt(s["T"]))
        for a, x, m, v, w in zip(away, price, s["mid"], iv, s["iv"]):
            rows.append((rank, float(a), float(abs(x - m)), float(abs(v - w) * 100)))
    return rows


def site_both(slices: list[dict]) -> dict:
    out = calibrate_heston(slices, RATE)
    return {"params": [out["params"]] * len(slices), "accepted": [], "failed": [],
            "reasons": [f"{k} at limit" for k in out["at_bound"]]}


def site_one(slices: list[dict]) -> dict:
    fits = [calibrate_heston([s], RATE) for s in slices]
    return {"params": [f["params"] for f in fits], "accepted": [], "failed": [],
            "reasons": [f"{k} at limit" for f in fits for k in f["at_bound"] if k not in ("kappa", "theta")]}


FITTERS = {"site, two expiries": site_both, "site, one expiry": site_one}


# ------------------------------------------------------------------ the package given at run time
LOWER, UPPER = (1e-5, 0.05, 1e-5, 1e-4, -0.98), (2.0, 30.0, 2.0, 5.0, 0.98)     # its default limits
NAMES = ("v0", "kappa", "theta", "xi", "rho")


def start_values(atm: float) -> list[float]:
    """The site's cold start, kept inside the package's limits."""
    v = [atm * atm, 3.0, atm * atm, max(3 * atm, 0.3), -0.4]
    return [min(hi, max(lo, x)) for x, lo, hi in zip(v, LOWER, UPPER)]


def package_fit(H, fast, single: bool, weighting: str):
    def quotes(s):
        market = H.Market(float(s["F"]), RATE, RATE)
        return [H.CalibrationQuote(H.Option(float(k), s["T"], "call" if c else "put"), market, float(m), float(m))
                for k, m, c in zip(s["K"], s["mid"], s["call"])]

    def run(groups: list[list[dict]]) -> dict:
        params, accepted, reasons, failed = [], [], [], []
        for group in groups:
            start = start_values(group[0]["atm"])
            extra = {}
            if single:      # kappa and theta held at their starting values
                lower, upper = list(LOWER), list(UPPER)
                for i in (1, 2):
                    lower[i] = upper[i] = start[i]
                extra = {"single_expiry": True, "lower": tuple(lower), "upper": tuple(upper)}
            try:
                with fast():
                    fit = H.calibrate([q for s in group for q in quotes(s)], H.Parameters(*start),
                                      weighting=weighting, **extra)
            except Exception as e:                  # the type only: a traceback would print the file's source
                failed.append(type(e).__name__)
                params += [None] * len(group)
                continue
            values = fit.parameters.values()
            params += [dict(zip(NAMES, values))] * len(group)
            accepted.append(bool(fit.acceptable_fit))
            reasons += [x for x in fit.rejected_because.split(",") if x]
            reasons += [f"{n} at limit" for n, x, lo, hi in zip(NAMES, values, LOWER, UPPER)
                        if not (single and n in ("kappa", "theta")) and min(x - lo, hi - x) <= 1e-9 * max(1.0, hi)]
        return {"params": params, "accepted": accepted, "reasons": reasons, "failed": failed}

    return (lambda slices: run([[s] for s in slices])) if single else (lambda slices: run([slices]))


def load_package(blob: str) -> None:
    """Unpack outside the repository and add the package's calibrator to the fitters."""
    folder = tempfile.mkdtemp()
    try:
        with tarfile.open(fileobj=io.BytesIO(base64.b64decode(blob)), mode="r:gz") as tar:
            for name in ("heston_from_scratch.py", "heston_numpy.py"):
                with open(os.path.join(folder, name), "wb") as f:
                    f.write(tar.extractfile(name).read())
        sys.path.insert(0, folder)
        import heston_from_scratch as H
        import heston_numpy as HN
    except Exception as e:
        raise SystemExit(f"The package in HESTON_PKG could not be loaded: {type(e).__name__}") from None
    for single in (False, True):
        for weighting in ("spread", "vega"):
            name = f"package, {'one expiry' if single else 'two expiries'}, {weighting} weights"
            FITTERS[name] = package_fit(H, HN.fast_pricer, single, weighting)


def one(task: tuple) -> dict:
    """One reading: fit on half the strikes with each fitter and score the other half."""
    day, clock, expiry_day, slices = task
    fit, test = zip(*(halves(s) for s in slices))
    out = {"day": day, "time": clock, "expiry_day": expiry_day, "fits": {}}
    for name, fitter in FITTERS.items():
        try:
            f = fitter(list(fit))
            out["fits"][name] = {**f, "rows": score(f["params"], list(test))}
        except Exception as e:                                  # the type only, see package_fit
            out["fits"][name] = {"rows": [], "accepted": [], "reasons": [], "failed": [type(e).__name__]}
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
        groups: dict[str, list] = {}
        for r, f in fits:
            kind = "expiry day" if r["expiry_day"] else "other days"
            for row in f["rows"]:
                rank, away = ("nearest", "next")[row[0]], "within 1 sd" if row[1] <= 1 else "1 to 3 sd"
                for key in ("all", f"{kind}, {rank} expiry", f"{kind}, {rank} expiry, {r['time']}",
                            f"{kind}, {rank} expiry, {away}"):
                    groups.setdefault(key, []).append(row)
        judged = [x for _, f in fits for x in f["accepted"]]
        out["fitters"][name] = {
            "readings": sum(bool(f["rows"]) for _, f in fits),
            "failed": dict(Counter(x for _, f in fits for x in f["failed"])),
            "judged": len(judged), "accepted": sum(judged),
            "reasons": dict(Counter(x for _, f in fits for x in f["reasons"])),
            "groups": {k: numbers(v) for k, v in sorted(groups.items())}}
    return out


def table(result: dict) -> str:
    lines = [f"Coverage: {json.dumps(result['coverage'])}"]
    for name, f in result["fitters"].items():
        accepted = f", accepted {f['accepted']} of {f['judged']} fits" if f["judged"] else ""
        lines += ["", f"== {name}: readings {f['readings']}{accepted}, failed {json.dumps(f['failed'])}",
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
    warnings.filterwarnings("ignore")                       # a warning prints the line of source it came from
    blob = os.environ.pop("HESTON_PKG", "").strip()
    if blob:
        load_package(blob)
    print("Fitting with: " + "; ".join(FITTERS), flush=True)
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
