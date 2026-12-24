"""How close does the page's new fair curve come to the quotes? Run once on stored 1 minute option closes (June 2023 to
November 2024, days already read). Prints totals only."""
import io, json, math, sys
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow.parquet as pq

import engine.api  # noqa: F401  (import order)
from engine import options as op
from engine.lake import Lake
from engine.straddle_study import minute_of_day

EPOCH = date(1970, 1, 1)
RATE, STEP, EACH = 0.0613, 50, 20
TIMES = {"10:00": 45, "12:30": 195, "15:00": 345}          # minutes after 09:15
SESSIONS = 120
FIRST, LAST = date(2023, 6, 22), date(2024, 11, 13)
rng = np.random.default_rng(0)


def fit(s, x0, free, iters):
    """The page's own objective, (model - price) / vega, from a given start with the given free parameters."""
    vega = np.maximum(op.greeks(s["F"], s["K"], s["T"], s["iv"], RATE, s["call"])["vega"] * 100.0, s["F"] * 1e-4)
    res_of = lambda x: (op.heston_price(s["F"], s["K"], s["T"], RATE, op._unpack(x), s["call"], verify=False) - s["mid"]) / vega
    x = op._pack(op._unpack(op._pack(x0)))
    res = res_of(x); cost = float(res @ res); lam = 1e-2
    for _ in range(iters):
        J = np.empty((len(res), len(free)))
        for col, j in enumerate(free):
            xh = x.copy(); xh[j] += 1e-5
            J[:, col] = (res_of(xh) - res) / 1e-5
        A, g = J.T @ J, J.T @ res
        better = False
        while lam < 1e8:
            try:
                step = np.linalg.solve(A + lam * np.diag(np.maximum(np.diag(A), 1e-8)), -g)
            except np.linalg.LinAlgError:
                lam *= 10; continue
            trial = x.copy(); trial[free] += np.clip(step, -1.5, 1.5)
            trial = op._pack(op._unpack(trial))
            rt = res_of(trial); ct = float(rt @ rt)
            if math.isfinite(ct) and ct < cost:
                better = (cost - ct) / max(cost, 1e-30) > 1e-7
                x, res, cost, lam = trial, rt, ct, lam / 5
                break
            lam *= 10
        if not better:
            break
    return op._unpack(x), cost


def best_of(s, free, atm):
    starts = [{"v0": atm ** 2 * a, "kappa": k, "theta": atm ** 2 * b, "xi": xi, "rho": rho}
              for a, k, b, xi, rho in [(1, 3, 1, max(3 * atm, .3), -.4), (1, 3, 1, 2.0, -.6), (.5, 3, 1, 5.0, -.3),
                                       (1, 10, 1, 3.0, -.5), (1.5, 1, 1, 1.0, 0.0)]]
    found = []
    for st in starts:
        if len(free) < 5:
            st["kappa"], st["theta"] = 3.0, atm ** 2
        found.append(fit(s, st, free, 100))
    return min(found, key=lambda f: f[1] if math.isfinite(f[1]) else 1e99)


def measure(s, price):
    """Errors in price points and vol points, and the share outside each half spread."""
    iv = op.implied_vol(price, s["F"], s["K"], s["T"], RATE, s["call"])
    err = np.abs(s["mid"] - price)
    ok = np.isfinite(err)
    vol = np.abs(iv - s["iv"]) * 100
    out = {"median_points": float(np.median(err[ok])), "median_volpts": float(np.nanmedian(vol)),
           "rmse_volpts": float(np.sqrt(np.nanmean(vol ** 2))), "no_price": float(1 - ok.mean())}
    for h in (0.1, 0.25, 0.5, 1.0, 2.0):
        out[f"outside_{h}"] = float((err[ok] > h).mean())
    return out


def smooth(s, degree):
    """A plain curve in log moneyness with `degree`+1 numbers: how smooth the quotes themselves are."""
    k = np.log(s["K"] / s["F"]) / (math.sqrt(s["T"]) * s["atm"])
    w = np.maximum(op.greeks(s["F"], s["K"], s["T"], s["iv"], RATE, s["call"])["vega"], s["F"] * 1e-6)
    c = np.polyfit(k, s["iv"], degree, w=w / w.max())
    return op.black76(s["F"], s["K"], s["T"], np.maximum(np.polyval(c, k), 1e-3), RATE, s["call"])


def main():
    lake = Lake.from_env()
    under = "options/market=nse/underlying=NIFTY/"
    expiries = sorted(date.fromisoformat(k[len(under) + 7:].split("/")[0]) for k, _ in lake.store.list(under)
                      if k.startswith(under + "expiry="))
    start = datetime.combine(FIRST, datetime.min.time(), timezone.utc)
    end = datetime.combine(LAST + timedelta(days=1), datetime.min.time(), timezone.utc)
    bars = lake.read_bars("nse", "NIFTY", "1m", FIRST.isoformat(), LAST.isoformat() + "T23:59:00+00:00")
    day, _ = minute_of_day(bars["ts"])
    all_days = [EPOCH + timedelta(days=int(d)) for d in np.unique(day)]
    picked = [all_days[i] for i in np.linspace(0, len(all_days) - 1, SESSIONS).astype(int)]
    cache, rows, skipped = {}, [], 0
    for today in picked:
        ahead = [e for e in expiries if e >= today]
        if not ahead or (ahead[0] - today).days > 10:
            skipped += 1; continue
        # One expiry a session, taken in turn from the nearest two, so both short and longer ones are seen.
        expiry = ahead[min(len(rows) // 3 % 2, len(ahead) - 1)]
        if expiry not in cache:
            data = lake.store.get(f"{under}expiry={expiry.isoformat()}/data.parquet")
            t = pq.read_table(io.BytesIO(data), columns=["ts", "strike", "right", "close"],
                              filters=[("ts", ">=", start), ("ts", "<", end)])
            od, om = minute_of_day(t["ts"])
            cache[expiry] = (od, om, np.asarray(t["strike"].to_numpy(zero_copy_only=False), float),
                             np.array([r == "C" for r in t["right"].to_pylist()]),
                             np.asarray(t["close"].to_numpy(zero_copy_only=False), float))
        od, om, strike, call, close = cache[expiry]
        d = (today - EPOCH).days
        for label, m in TIMES.items():
            keep = (od == d) & (om < m) & (om >= m - 5) & (close > 0)
            if not keep.any():
                skipped += 1; continue
            px = {}
            for i in np.flatnonzero(keep)[np.argsort(om[keep], kind="stable")]:
                px[(strike[i], call[i])] = close[i]
            K = np.array(sorted({k for k, _ in px}))
            C = np.array([px.get((k, True), np.nan) for k in K]); P = np.array([px.get((k, False), np.nan) for k in K])
            now = datetime.combine(today, datetime.min.time(), op.IST) + timedelta(minutes=9 * 60 + 15 + m)
            T = (datetime.combine(expiry, datetime.min.time(), op.IST) + timedelta(hours=15, minutes=30) - now).total_seconds() / op.SECONDS_PER_YEAR
            if T < op.MIN_T:
                skipped += 1; continue
            try:
                F, pairs = op.implied_forward(K, C, P, T, RATE)
            except op.OptionsError:
                skipped += 1; continue
            both = np.isfinite(C) & np.isfinite(P)
            near = np.argsort(np.abs(K[both] - F))[:8]
            parity = (K[both] + math.exp(RATE * T) * (C[both] - P[both]))[near]
            atm_at = int(np.argmin(np.abs(K - F)))
            sel = slice(max(0, atm_at - EACH), atm_at + EACH + 1)
            K, C, P = K[sel], C[sel], P[sel]
            is_call = K >= F
            mid = np.where(is_call, C, P)
            iv = op.implied_vol(mid, F, K, T, RATE, is_call)
            ok = np.isfinite(iv)
            if ok.sum() < 15:
                skipped += 1; continue
            s = {"F": F, "T": T, "K": K[ok], "mid": mid[ok], "call": is_call[ok], "iv": iv[ok]}
            atm = float(s["iv"][np.argmin(np.abs(np.log(s["K"] / F)))])
            s["atm"] = atm
            lines = {"svi": op.black76(F, s["K"], T, op.curve_iv(op.fit_curve(F, s["K"], s["iv"], T, RATE), F, s["K"]), RATE, s["call"]),
                     "quartic": smooth(s, 4), "sextic": smooth(s, 6)}
            kept = op._CURVE_STARTS
            op._CURVE_STARTS = kept + tuple((a, b, rho, m, w) for a, b, rho, m, w in
                                            ((0.6, 0.3, -0.8, 1.0, 1.0), (0.6, 0.3, 0.5, -1.0, 1.0),
                                             (0.9, 0.05, 0.0, 0.0, 0.2), (0.3, 1.0, -0.3, 0.0, 3.0),
                                             (0.95, 0.5, -0.9, 0.3, 0.3)))
            real = op._least_squares
            op._least_squares = lambda f, x, iters=60: real(f, x, 300)
            lines["svi_harder"] = op.black76(F, s["K"], T, op.curve_iv(op.fit_curve(F, s["K"], s["iv"], T, RATE), F, s["K"]), RATE, s["call"])
            op._CURVE_STARTS, op._least_squares = kept, real
            row = {"dte": (expiry - today).days, "n": int(ok.sum())}
            for name, price in lines.items():
                got = op.implied_vol(price, F, s["K"], T, RATE, s["call"])
                pts, vol = np.abs(s["mid"] - price), np.abs(got - s["iv"]) * 100
                typical = float(np.nanmedian(vol))
                row[name] = {"points": float(np.median(pts)), "vol": typical,
                             "flagged": {str(h): float(np.mean(pts > np.maximum(h, 3 * np.median(pts)))) for h in (0.1, 0.25, 0.5)}}
            rows.append(row)

    def summary(part):
        out = {"snapshots": len(part)}
        for name in ("svi", "svi_harder", "quartic", "sextic"):
            pts = np.array([r[name]["points"] for r in part]); vol = np.array([r[name]["vol"] for r in part])
            out[name] = {"points_50_90": [round(float(np.percentile(pts, q)), 3) for q in (50, 90)],
                         "vol_50_90": [round(float(np.nanpercentile(vol, q)), 3) for q in (50, 90)],
                         "share_vol_within": {str(t): round(float(np.mean(vol <= t)), 3) for t in (0.15, 0.25, 0.5)},
                         "share_points_within": {str(t): round(float(np.mean(pts <= t)), 3) for t in (0.5, 1.0)},
                         "mean_share_flagged_3x": {h: round(float(np.mean([r[name]["flagged"][h] for r in part])), 3) for h in ("0.1", "0.25", "0.5")}}
        return out

    result = {"skipped": skipped, "all": summary(rows)}
    for label, lo, hi in (("expiry_day", 0, 0), ("dte_1_4", 1, 4), ("dte_5_plus", 5, 99)):
        part = [r for r in rows if lo <= r["dte"] <= hi]
        if part:
            result[label] = summary(part)
    print("RESULT " + json.dumps(result))


main()
