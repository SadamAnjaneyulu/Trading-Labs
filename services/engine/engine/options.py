"""Live option chain analytics: implied forward, implied volatility, Greeks, order book imbalance,
an SVI fair curve and each quote's gap from it, Heston calibration,
GARCH(1,1) volatility forecast and Monte Carlo.

Conventions, all echoed to the page so nothing is hidden:

* Options are priced with Black-76 on the forward implied by put call parity, so no dividend yield or spot
  timestamp is needed. F = K + e^{rT} (C - P), the median over the strikes where C and P are closest.
* Time to expiry is calendar time to the exact expiry moment, T = seconds / (365 * 86400).
* Only two sided quotes are used (bid > 0 and ask >= bid). A last traded price is never used as a price,
  because it can be hours old.
* The fair curve and Heston are fitted to the out of the money quotes of the same chain they are compared
  with. A difference is therefore how far one quote sits from a smooth fitted line, not a forecast. It only
  counts when it is larger than half the bid ask spread.
* GARCH(1,1) is fitted by Gaussian maximum likelihood to daily close to close log returns. It says nothing
  about the direction of the market; Monte Carlo from it has zero drift.
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

import numpy as np

SECONDS_PER_YEAR = 365 * 86400
MIN_T = 60 / SECONDS_PER_YEAR              # under a minute to expiry there is no volatility to read
IV_LOW, IV_HIGH = 1e-4, 10.0
MIN_GARCH_RETURNS = 250
IST = timezone(timedelta(hours=5, minutes=30))


class OptionsError(ValueError):
    pass


# ---------------------------------------------------------------- Black-76
_erf = np.frompyfunc(math.erf, 1, 1)


def _cdf(x):
    return 0.5 * (1.0 + np.asarray(_erf(np.asarray(x, dtype=float) / math.sqrt(2.0)), dtype=float))


def _pdf(x):
    return np.exp(-0.5 * np.square(x)) / math.sqrt(2.0 * math.pi)


def black76(F, K, T: float, sigma, r: float, call):
    F, K, sigma = (np.asarray(a, dtype=float) for a in (F, K, sigma))
    sd = sigma * math.sqrt(T)
    d1 = (np.log(F / K) + 0.5 * sd * sd) / sd
    d2 = d1 - sd
    df = math.exp(-r * T)
    c = df * (F * _cdf(d1) - K * _cdf(d2))
    return np.where(call, c, c - df * (F - K))


def implied_vol(price, F: float, K, T: float, r: float, call):
    """Bisection. NaN where the price is outside what any volatility in [IV_LOW, IV_HIGH] gives."""
    price, K = np.asarray(price, dtype=float), np.asarray(K, dtype=float)
    call = np.broadcast_to(np.asarray(call, dtype=bool), K.shape)
    lo, hi = np.full(K.shape, IV_LOW), np.full(K.shape, IV_HIGH)
    inside = (price > black76(F, K, T, lo, r, call) + 1e-12) & (price < black76(F, K, T, hi, r, call))
    for _ in range(60):
        mid = 0.5 * (lo + hi)
        low = black76(F, K, T, mid, r, call) < price
        lo, hi = np.where(low, mid, lo), np.where(low, hi, mid)
    return np.where(inside, 0.5 * (lo + hi), np.nan)


def greeks(F: float, K, T: float, sigma, r: float, call) -> dict:
    """delta and gamma to the forward; theta per calendar day with the forward held; vega per 1 vol point."""
    K, sigma = np.asarray(K, dtype=float), np.asarray(sigma, dtype=float)
    call = np.asarray(call, dtype=bool)
    sd = sigma * math.sqrt(T)
    d1 = (np.log(F / K) + 0.5 * sd * sd) / sd
    df = math.exp(-r * T)
    price = black76(F, K, T, sigma, r, call)
    delta = np.where(call, df * _cdf(d1), -df * _cdf(-d1))
    gamma = df * _pdf(d1) / (F * sd)
    theta = (-df * F * _pdf(d1) * sigma / (2.0 * math.sqrt(T)) + r * price) / 365.0
    vega = df * F * _pdf(d1) * math.sqrt(T) / 100.0
    return {"delta": delta, "gamma": gamma, "theta": theta, "vega": vega}


def implied_forward(strikes: np.ndarray, call_mid: np.ndarray, put_mid: np.ndarray, T: float, r: float,
                    near: int = 5) -> tuple[float, int]:
    """Median of K + e^{rT}(C - P) over the `near` strikes where call and put are closest in price."""
    ok = np.isfinite(call_mid) & np.isfinite(put_mid)
    if not ok.any():
        raise OptionsError("No strike has both a two sided call and a two sided put, so there is no forward")
    k, diff = strikes[ok], call_mid[ok] - put_mid[ok]
    pick = np.argsort(np.abs(diff), kind="stable")[:near]
    return float(np.median(k[pick] + math.exp(r * T) * diff[pick])), int(len(pick))


# ---------------------------------------------------------------- skew
# (25 delta put IV - 25 delta call IV) / at the money IV. Delta is the Black 76 forward delta. An IV between two
# strikes is read on a straight line, in delta for the 25 delta points and in strike for the money. Nothing is
# extrapolated: a wing that stops short of 25 delta gives no figure. engine/skew.py reads the same figure
# through a day.
DELTA = 0.25


def _wing(delta: np.ndarray, iv: np.ndarray, K: np.ndarray, order: range) -> tuple[float, float] | None:
    """IV and strike at 25 delta, walking `order` from the money outwards to the first strike past it."""
    last = None
    for i in order:
        if not math.isfinite(iv[i]):
            continue
        if delta[i] <= DELTA:
            if last is None:
                return (float(iv[i]), float(K[i])) if delta[i] == DELTA else None
            share = (delta[last] - DELTA) / (delta[last] - delta[i])
            return (float(iv[last] + share * (iv[i] - iv[last])),
                    float(K[last] + share * (K[i] - K[last])))
        last = i
    return None


def smile(F: float, K, iv, T: float) -> dict | None:
    """Skew of one expiry. `K` rising; `iv` of the out of the money option at each strike (put below F, call at
    or above it), NaN where there is none. None when either wing or the money cannot be read."""
    K, iv = np.asarray(K, dtype=float), np.asarray(iv, dtype=float)
    ok = np.isfinite(iv) & (iv > 0)
    iv = np.where(ok, iv, np.nan)
    below, above = np.flatnonzero(ok & (K < F)), np.flatnonzero(ok & (K >= F))
    if not len(below) or not len(above):
        return None
    lo, hi = below[-1], above[0]
    atm = float(iv[lo] + (F - K[lo]) / (K[hi] - K[lo]) * (iv[hi] - iv[lo]))
    sd = np.where(ok, iv, 1.0) * math.sqrt(T)
    d1 = (np.log(F / K) + 0.5 * sd * sd) / sd
    split = int(np.searchsorted(K, F))
    put = _wing(_cdf(-d1), iv, K, range(split - 1, -1, -1))
    call = _wing(_cdf(d1), iv, K, range(split, len(K)))
    if put is None or call is None:
        return None
    return {"atm": atm, "put": put[0], "call": call[0], "put_strike": put[1], "call_strike": call[1],
            "skew": (put[0] - call[0]) / atm}


# ---------------------------------------------------------------- Heston
HESTON_KEYS = ("v0", "kappa", "theta", "xi", "rho")
HESTON_BOUNDS = {"v0": (1e-4, 9.0), "kappa": (0.05, 30.0), "theta": (1e-4, 9.0), "xi": (0.01, 10.0),
                 "rho": (-0.995, 0.995)}
def _gauss(n: int) -> tuple[np.ndarray, np.ndarray]:
    """Gauss-Legendre nodes and weights on [0, 1]."""
    x, w = np.polynomial.legendre.leggauss(n)
    return 0.5 * (x + 1.0), 0.5 * w


_NODES, _WEIGHTS = _gauss(16)


def _char(u: np.ndarray, T: float, v0: float, kappa: float, theta: float, xi: float, rho: float) -> np.ndarray:
    """E[exp(iu ln(F_T / F))], in the form that stays on one branch of the logarithm."""
    iu = 1j * u
    b = kappa - rho * xi * iu
    d = np.sqrt(b * b + xi * xi * (iu + u * u))
    g = (b - d) / (b + d)
    e = np.exp(-d * T)
    c = kappa * theta / xi ** 2 * ((b - d) * T - 2.0 * np.log((1.0 - g * e) / (1.0 - g)))
    dd = (b - d) / xi ** 2 * (1.0 - e) / (1.0 - g * e)
    return np.exp(c + dd * v0)


def heston_price(F: float, K, T: float, r: float, p: dict, call, *, verify=True) -> np.ndarray:
    """Lewis integral with the handoff's Black control variate and variance-normalized frequency.

    Calibration uses a coarse grid. Before publication compare finer grids and a second tail
    interval. Withhold individual unresolved wings instead of publishing quadrature noise.
    """
    K = np.asarray(K, dtype=float)
    v0, kappa, theta, xi, rho = (float(p[k]) for k in HESTON_KEYS)
    avg = theta + (v0 - theta) * (-math.expm1(-kappa * T) / (kappa * T))
    scale = math.sqrt(avg * T)
    df = math.exp(-r * T)
    base = black76(F, K, T, math.sqrt(avg), r, call)
    if xi == 0:
        return base
    k = np.log(F / K)
    factor = df * np.sqrt(F * K) / math.pi

    def integral(start, width, panels):
        step = width / panels
        u = (start + step * (np.arange(panels)[:, None] + _NODES).ravel()) / scale
        w = np.tile(_WEIGHTS, panels) * (step / scale) / (u * u + 0.25)
        black = np.exp(-0.5 * (u * u + 0.25) * scale ** 2)
        diff = black - _char(u - 0.5j, T, v0, kappa, theta, xi, rho)
        return factor * np.real(np.exp(1j * np.multiply.outer(k, u)) @ (diff * w))

    # Bound work even on extreme strikes. A far wing must resolve on both meshes.
    panels = min(32, max(8, math.ceil(1.5 * float(np.max(np.abs(k))) / scale)))
    coarse = integral(0, 16, panels)
    if not verify:
        return base + coarse
    fine = integral(0, 16, 2 * panels)
    tail = integral(16, 16, 2 * panels)
    tol = 1e-8 * F
    for i in range(3):
        if np.all(np.abs(tail) <= tol):
            break
        width = 16 * 2 ** i
        coarse += integral(width, width, panels)
        fine += tail
        tail = integral(2 * width, 2 * width, 2 * panels)
    price = base + fine + tail
    lower = df * np.maximum(np.where(call, F - K, K - F), 0)
    upper = df * np.where(call, F, K)
    ok = ((np.abs(fine - coarse) <= tol) & (np.abs(tail) <= tol)
          & (price >= lower - tol) & (price <= upper + tol))
    return np.where(ok, np.clip(price, lower, upper), np.nan)


def _pack(p: dict) -> np.ndarray:
    return np.array([math.log(p["v0"]), math.log(p["kappa"]), math.log(p["theta"]), math.log(p["xi"]),
                     math.atanh(p["rho"])])


def _unpack(x: np.ndarray) -> dict:
    raw = {"v0": math.exp(min(x[0], 50)), "kappa": math.exp(min(x[1], 50)), "theta": math.exp(min(x[2], 50)),
           "xi": math.exp(min(x[3], 50)), "rho": math.tanh(x[4])}
    return {k: float(min(max(v, HESTON_BOUNDS[k][0]), HESTON_BOUNDS[k][1])) for k, v in raw.items()}


def calibrate_heston(slices: list[dict], r: float, start: dict | None = None, max_iter: int = 40) -> dict:
    """Levenberg-Marquardt on (model price - mid) / vega, which is close to the error in volatility.

    Each slice is {"F", "T", "K", "mid", "call", "iv"} with one out of the money quote per strike.
    """
    n = sum(len(s["K"]) for s in slices)
    if n < len(HESTON_KEYS) + 1:
        raise OptionsError(f"Heston has 5 parameters and needs at least 6 quotes, got {n}")
    vega = [np.maximum(greeks(s["F"], s["K"], s["T"], s["iv"], r, s["call"])["vega"] * 100.0, s["F"] * 1e-4)
            for s in slices]

    def residuals(x):
        p = _unpack(x)
        return np.concatenate([(heston_price(s["F"], s["K"], s["T"], r, p, s["call"], verify=False) - s["mid"]) / v
                               for s, v in zip(slices, vega)])

    atm = float(slices[0]["iv"][np.argmin(np.abs(np.log(slices[0]["K"] / slices[0]["F"])))])
    cold = {"v0": atm ** 2, "kappa": 3.0, "theta": atm ** 2, "xi": max(atm * 3.0, 0.3), "rho": -0.4}
    x = _pack(_unpack(_pack(start or cold)))
    # A single smile cannot identify a term structure. Anchor the long-run
    # variance to ATM and hold the reversion speed fixed across warm starts.
    free = [0, 3, 4] if len(slices) == 1 else list(range(5))
    if len(slices) == 1:
        x[[1, 2]] = _pack(_unpack(_pack(cold)))[[1, 2]]
    res = residuals(x)
    cost, lam, done = float(res @ res), 1e-2, 0
    for done in range(1, max_iter + 1):
        J = np.empty((len(res), len(free)))
        for col, j in enumerate(free):
            h = 1e-5
            xh = x.copy()
            xh[j] += h
            J[:, col] = (residuals(xh) - res) / h
        A, g = J.T @ J, J.T @ res
        improved = False
        while lam < 1e8:
            try:
                step = np.linalg.solve(A + lam * np.diag(np.maximum(np.diag(A), 1e-8)), -g)
            except np.linalg.LinAlgError:
                lam *= 10
                continue
            step = np.clip(step, -1.5, 1.5)
            trial = x.copy()
            trial[free] += step
            trial = _pack(_unpack(trial))
            res_t = residuals(trial)
            cost_t = float(res_t @ res_t)
            if math.isfinite(cost_t) and cost_t < cost:
                gain = (cost - cost_t) / max(cost, 1e-30)
                x, res, cost, lam, improved = trial, res_t, cost_t, lam / 5, gain > 1e-5
                break
            lam *= 10
        if not improved:
            break
    p = _unpack(x)
    at_bound = [k for k in HESTON_KEYS
                if min(abs(p[k] - HESTON_BOUNDS[k][0]), abs(p[k] - HESTON_BOUNDS[k][1])) < 1e-6]
    return {"params": p, "rmse_vol_points": float(math.sqrt(cost / n) * 100.0), "quotes": n,
            "expiries": len(slices), "iterations": done, "at_bound": at_bound,
            "feller": bool(2 * p["kappa"] * p["theta"] > p["xi"] ** 2)}


# ---------------------------------------------------------------- the fair curve (SVI)
# One expiry's smile as Gatheral's SVI: total variance w(k) = a + b (rho (k - m) + sqrt((k - m)^2 + s^2)),
# k = ln(K / F). Five numbers, like Heston, but the shape is the smile itself, so it can follow a short dated
# one. It is the line quotes are compared with; Heston stays for simulation. Fitted in units of one standard
# deviation (k / atm sqrt(T), w / atm^2 T) so the same starting points serve any underlying and expiry.
CURVE_QUOTES = 8
_CURVE_STARTS = ((0.8, 0.2, -0.5, 0.0, 1.0), (0.5, 0.5, -0.2, 0.5, 2.0), (0.9, 0.1, 0.0, -0.5, 0.5))


def _svi(x: np.ndarray, k: np.ndarray) -> np.ndarray:
    a, log_b, z_rho, m, log_s = x
    b, rho, s = math.exp(min(max(log_b, -9.0), 4.0)), math.tanh(z_rho), math.exp(min(max(log_s, -4.6), 2.3))
    return a + b * (rho * (k - m) + np.sqrt((k - m) ** 2 + s * s))


def _least_squares(residuals, x: np.ndarray, iters: int = 60) -> tuple[np.ndarray, float]:
    """Levenberg-Marquardt with a numerical Jacobian: the point reached and its sum of squares."""
    res = residuals(x)
    cost, lam = float(res @ res), 1e-2
    for _ in range(iters):
        J = np.empty((len(res), len(x)))
        for j in range(len(x)):
            xh = x.copy()
            xh[j] += 1e-6
            J[:, j] = (residuals(xh) - res) / 1e-6
        A, g = J.T @ J, J.T @ res
        better = False
        while lam < 1e8:
            try:
                step = np.linalg.solve(A + lam * np.diag(np.maximum(np.diag(A), 1e-8)), -g)
            except np.linalg.LinAlgError:
                lam *= 10
                continue
            trial = x + np.clip(step, -1.0, 1.0)
            res_t = residuals(trial)
            cost_t = float(res_t @ res_t)
            if math.isfinite(cost_t) and cost_t < cost:
                better = cost - cost_t > 1e-7 * cost
                x, res, cost, lam = trial, res_t, cost_t, lam / 5
                break
            lam *= 10
        if not better:
            break
    return x, cost


def fit_curve(F: float, K, iv, T: float, r: float) -> dict | None:
    """The SVI smile through the implied volatilities `iv` at strikes `K`, weighted by vega so that strikes
    whose price barely depends on volatility do not steer it. None with fewer than CURVE_QUOTES of them."""
    K, iv = np.asarray(K, dtype=float), np.asarray(iv, dtype=float)
    ok = np.isfinite(iv) & (iv > 0)
    if ok.sum() < CURVE_QUOTES:
        return None
    K, iv = K[ok], iv[ok]
    atm = float(iv[np.argmin(np.abs(np.log(K / F)))])
    sd = atm * math.sqrt(T)
    k = np.log(K / F) / sd
    vega = greeks(F, K, T, iv, r, True)["vega"]
    weight = np.maximum(vega / vega.max(), 0.01)

    def residuals(x):
        return (np.sqrt(np.maximum(_svi(x, k), 1e-8)) - iv / atm) * weight

    found = []
    for a, b, rho, m, s in _CURVE_STARTS:
        found.append(_least_squares(residuals, np.array([a, math.log(b), math.atanh(rho), m, math.log(s)])))
    x, _ = min(found, key=lambda f: f[1])
    error = np.sqrt(np.maximum(_svi(x, k), 1e-8)) * atm - iv
    return {"x": x, "sd": sd, "atm": atm, "quotes": int(len(K)),
            "rmse_vol_points": float(math.sqrt(np.mean(error ** 2)) * 100.0)}


def curve_iv(curve: dict, F: float, K) -> np.ndarray:
    k = np.log(np.asarray(K, dtype=float) / F) / curve["sd"]
    return np.sqrt(np.maximum(_svi(curve["x"], k), 1e-8)) * curve["atm"]


# ---------------------------------------------------------------- the chain
def _moment(value: str) -> datetime:
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if t.tzinfo is None:
        raise OptionsError(f"{value!r} needs a time zone")
    return t


def _imbalance(depth: list | None) -> float | None:
    """(bid size - ask size) / total over the levels given, each [bid, bid size, ask, ask size]."""
    if not depth:
        return None
    bids, asks = sum(float(r[1]) for r in depth), sum(float(r[3]) for r in depth)
    return (bids - asks) / (bids + asks) if bids + asks > 0 else None


def _clean(v):
    return None if v is None or not math.isfinite(float(v)) else float(v)


def _side(q: dict | None) -> tuple[float, dict]:
    """Mid of a two sided quote (NaN otherwise) and the fields shown as they came."""
    if not q:
        return math.nan, {}
    bid, ask = q.get("bid"), q.get("ask")
    mid = (bid + ask) / 2 if bid and ask and bid > 0 and ask >= bid else math.nan
    out = {k: q.get(k) for k in ("bid", "ask", "bid_size", "ask_size", "ltp", "oi", "oi_change", "prev", "volume")
           if q.get(k) is not None}
    imb = _imbalance(q.get("depth"))
    if imb is None and q.get("bid_size") is not None and q.get("ask_size") is not None:
        total = q["bid_size"] + q["ask_size"]
        out["imbalance"], out["levels"] = ((q["bid_size"] - q["ask_size"]) / total if total > 0 else None), 1
    elif imb is not None:
        out["imbalance"], out["levels"] = imb, len(q["depth"])
    return mid, out


def _prev_vols(by: dict, K: np.ndarray, expiry: datetime, prev_at: datetime, r: float) -> tuple | None:
    """Implied volatility of each contract at the previous close, from the previous closing prices and the
    forward those prices imply, with that forward and the time to expiry then. None when the closes do not
    give a forward."""
    T = (expiry - prev_at).total_seconds() / SECONDS_PER_YEAR
    closes = {right: np.array([float((by[k].get(right) or {}).get("prev") or math.nan) for k in K]) for right in "CP"}
    try:
        F, _ = implied_forward(K, closes["C"], closes["P"], T, r)
    except OptionsError:
        return None
    if not (math.isfinite(F) and F > 0):
        return None
    return F, T, {right: implied_vol(closes[right], F, K, T, r, right == "C") for right in "CP"}


def _slice(raw: dict, now: datetime, r: float, prev_at: datetime | None = None) -> dict:
    expiry = _moment(raw["expiry"])
    T = (expiry - now).total_seconds() / SECONDS_PER_YEAR
    if T < MIN_T:
        raise OptionsError(f"Expiry {raw['expiry']} is not in the future")
    by: dict[float, dict] = {}
    for q in raw["quotes"]:
        by.setdefault(float(q["strike"]), {})[q["right"]] = q
    K = np.array(sorted(by))
    sides = {right: [_side(by[k].get(right)) for k in K] for right in ("C", "P")}
    mids = {right: np.array([m for m, _ in sides[right]]) for right in sides}
    F, used = implied_forward(K, mids["C"], mids["P"], T, r)
    if not math.isfinite(F) or F <= 0:
        raise OptionsError("Inconsistent call and put quotes imply a nonpositive forward")
    ivs, gk = {}, {}
    for right, call in (("C", True), ("P", False)):
        iv = implied_vol(mids[right], F, K, T, r, call)
        ivs[right] = iv
        gk[right] = greeks(F, K, T, np.where(np.isfinite(iv), iv, 1.0), r, call)
    before = _prev_vols(by, K, expiry, prev_at, r) if prev_at and prev_at < now else None
    otm_call = K >= F
    otm_mid = np.where(otm_call, mids["C"], mids["P"])
    otm_iv = np.where(otm_call, ivs["C"], ivs["P"])
    rows = []
    for i, k in enumerate(K):
        row = {"strike": float(k), "iv": _clean(otm_iv[i]), "otm": "C" if otm_call[i] else "P"}
        for right, name in (("C", "call"), ("P", "put")):
            mid, out = sides[right][i]
            if not out:
                row[name] = None
                continue
            iv = ivs[right][i]
            out |= {"mid": _clean(mid), "iv": _clean(iv)}
            if math.isfinite(iv):
                out |= {g: _clean(v[i]) for g, v in gk[right].items()}
            if before:
                out["iv_prev"] = _clean(before[2][right][i])
            row[name] = out
        rows.append(row)
    fit = np.isfinite(otm_iv)
    atm = None
    if fit.any():
        order = np.argsort(np.abs(np.log(K[fit] / F)))[:1]
        atm = float(otm_iv[fit][order][0])
    was = None
    if before:
        F0, T0, iv0 = before
        was = smile(F0, K, np.where(K >= F0, iv0["C"], iv0["P"]), T0)
    return {"expiry": raw["expiry"], "T": T, "forward": F, "forward_strikes": used, "atm_iv": atm, "rows": rows,
            "skew": smile(F, K, otm_iv, T) if used >= 2 else None, "skew_prev": was,
            "fit": {"F": F, "T": T, "K": K[fit], "mid": otm_mid[fit], "call": otm_call[fit], "iv": otm_iv[fit]},
            "_mids": {"K": K, "otm_call": otm_call, "otm_mid": otm_mid}}


def _compare(row: dict, key: str, m: dict, i: int, quoted: set, price: float, iv: float) -> None:
    """Adds to row[key] how far the strike's out of the money quote sits from `price`."""
    side = row["call" if m["otm_call"][i] else "put"]
    if not (side and math.isfinite(price) and float(m["K"][i]) in quoted):
        return
    diff = float(m["otm_mid"][i] - price)
    half = (side["ask"] - side["bid"]) / 2
    row[key] |= {"mispricing": _clean(diff), "beyond_spread": bool(abs(diff) > half),
                 "iv_points": _clean((row["iv"] - iv) * 100) if math.isfinite(iv) else None}


def analyze_chain(slices: list[dict], now: str, rate: float, *, heston: bool = True,
                  start: dict | None = None, fit: list[str] | None = None, prev_at: str | None = None) -> dict:
    """One snapshot of one underlying. `rate` is the annual risk free rate as a fraction.

    slices: [{"expiry": ISO time with zone, "quotes": [{"strike", "right": "C"|"P", "bid", "ask",
    "bid_size"?, "ask_size"?, "ltp"?, "oi"?, "volume"?, "depth"?: [[bid, size, ask, size], ...]}]}]
    A slice that cannot be read (expired, no two sided pair) is reported under `skipped`.
    Heston is calibrated on the expiries listed in `fit`, or on all of them; model prices are given for all.
    """
    at = _moment(now)
    last = _moment(prev_at) if prev_at else None
    done, skipped = [], []
    for raw in slices:
        try:
            done.append(_slice(raw, at, rate, last))
        except OptionsError as e:
            skipped.append({"expiry": raw.get("expiry"), "why": str(e)})
    if not done:
        raise OptionsError("; ".join(s["why"] for s in skipped) or "No quotes")
    done.sort(key=lambda s: s["T"])
    model, why = None, None
    if heston:
        usable = [s["fit"] for s in done if len(s["fit"]["K"]) >= 3 and (fit is None or s["expiry"] in fit)]
        try:
            model = calibrate_heston(usable, rate, start)
        except OptionsError as e:
            why = str(e)
    for s in done:
        m, used = s.pop("_mids"), s.pop("fit")
        quoted = set(used["K"].tolist())
        # The fair curve is one expiry's own, so every expiry gets one, whatever Heston was fitted to.
        curve = fit_curve(s["forward"], used["K"], used["iv"], s["T"], rate) if s["forward_strikes"] >= 2 else None
        s["curve"] = None
        if curve:
            s["curve"] = {"quotes": curve["quotes"], "rmse_vol_points": curve["rmse_vol_points"]}
            fair_iv = curve_iv(curve, s["forward"], m["K"])
            fair = black76(s["forward"], m["K"], s["T"], fair_iv, rate, m["otm_call"])
            for i, row in enumerate(s["rows"]):
                row["fair"] = {"price": _clean(fair[i]), "iv": _clean(fair_iv[i])}
                _compare(row, "fair", m, i, quoted, fair[i], fair_iv[i])
        if not model:
            continue
        price = heston_price(s["forward"], m["K"], s["T"], rate, model["params"], m["otm_call"])
        iv = implied_vol(price, s["forward"], m["K"], s["T"], rate, m["otm_call"])
        s["fitted"] = len(quoted) >= 3 and (fit is None or s["expiry"] in fit)
        for i, row in enumerate(s["rows"]):
            row["model"] = {"price": _clean(price[i]), "iv": _clean(iv[i])}
            _compare(row, "model", m, i, quoted, price[i], iv[i])
    if model:
        # Do not pass an unresolved calibration to scenario simulation.
        checked = sum(row.get("model", {}).get("mispricing") is not None
                      for s in done if s.get("fitted") for row in s["rows"])
        if checked < model["quotes"]:
            model, why = None, "Heston did not converge for all fitted strikes. Pricing gaps are withheld."
            for s in done:
                s["fitted"] = False
                for row in s["rows"]:
                    row.pop("model", None)
    return {"at": now, "rate": rate, "slices": done, "skipped": skipped, "heston": model,
            "heston_skipped": why}


# ---------------------------------------------------------------- GARCH(1,1)
def _garch_path(x: np.ndarray, omega: float, alpha: float, beta: float, h0: float) -> np.ndarray:
    """h[t] is the variance of x[t] given everything before it; h has one extra, the next day's."""
    sq = (x * x).tolist()
    h = [h0]
    for v in sq:
        h.append(omega + alpha * v + beta * h[-1])
    return np.array(h)


def _nelder_mead(f, x0: np.ndarray, step: float = 0.5, iters: int = 600, tol: float = 1e-9) -> np.ndarray:
    n = len(x0)
    pts = [x0] + [x0 + step * np.eye(n)[i] for i in range(n)]
    vals = [f(p) for p in pts]
    for _ in range(iters):
        order = np.argsort(vals)
        pts, vals = [pts[i] for i in order], [vals[i] for i in order]
        if abs(vals[-1] - vals[0]) < tol:
            break
        centre = np.mean(pts[:-1], axis=0)
        refl = centre + (centre - pts[-1])
        fr = f(refl)
        if fr < vals[0]:
            exp = centre + 2.0 * (centre - pts[-1])
            fe = f(exp)
            pts[-1], vals[-1] = (exp, fe) if fe < fr else (refl, fr)
        elif fr < vals[-2]:
            pts[-1], vals[-1] = refl, fr
        else:
            con = centre + 0.5 * (pts[-1] - centre)
            fc = f(con)
            if fc < vals[-1]:
                pts[-1], vals[-1] = con, fc
            else:
                pts = [pts[0]] + [pts[0] + 0.5 * (p - pts[0]) for p in pts[1:]]
                vals = [vals[0]] + [f(p) for p in pts[1:]]
    return pts[int(np.argmin(vals))]


def fit_garch(closes, days_per_year: int = 252, near: tuple[float, float, float] | None = None) -> dict:
    """`near` is an earlier fit as (omega in percent squared, alpha, beta). The search then starts there."""
    closes = np.asarray(closes, dtype=float)
    if closes.ndim != 1 or not np.isfinite(closes).all() or (closes <= 0).any():
        raise OptionsError("Closes must be positive numbers")
    r = np.diff(np.log(closes))
    if len(r) < MIN_GARCH_RETURNS:
        raise OptionsError(f"GARCH needs at least {MIN_GARCH_RETURNS} daily returns, got {len(r)}")
    mu = float(r.mean())
    x = (r - mu) * 100.0                                   # in percent, to keep the numbers near 1
    var = float(x.var())
    if var <= 0:
        raise OptionsError("The closes never move")
    sig = lambda v: 1.0 / (1.0 + math.exp(-max(min(v, 30.0), -30.0)))

    def unpack(z):
        persistence, share = 0.9999 * sig(z[1]), sig(z[2])
        return math.exp(max(min(z[0], 20.0), -30.0)), persistence * share, persistence * (1 - share)

    def nll(z):
        omega, alpha, beta = unpack(z)
        h = _garch_path(x, omega, alpha, beta, var)[:-1]
        return 0.5 * float(np.sum(np.log(h) + x * x / h))

    starts = [np.array([math.log(var * 0.05), math.log(0.95 / 0.05), math.log(0.1 / 0.9)]),
              np.array([math.log(var * 0.2), math.log(0.8 / 0.2), math.log(0.2 / 0.8)])]
    if near and near[0] > 0 and near[1] > 0 and near[2] > 0:
        share, held = near[1] / (near[1] + near[2]), (near[1] + near[2]) / 0.9999
        if held < 1:
            logit = lambda v: math.log(max(v, 1e-12) / max(1 - v, 1e-12))
            starts = [np.array([math.log(near[0]), logit(held), logit(share)])]
    best = min((_nelder_mead(nll, z) for z in starts), key=nll)
    omega, alpha, beta = unpack(best)
    h = _garch_path(x, omega, alpha, beta, var)
    persistence = alpha + beta
    scale = days_per_year / 1e4
    return {"mu": mu, "omega": omega / 1e4, "alpha": alpha, "beta": beta, "persistence": persistence,
            "next_var": float(h[-1] / 1e4), "next_vol": float(math.sqrt(h[-1] * scale)),
            "long_run_vol": float(math.sqrt(omega / (1 - persistence) * scale)),
            "returns": int(len(r)), "days_per_year": days_per_year}


def session_weights(now: datetime, expiry: datetime, days_per_year: int) -> list[float]:
    """Variance shares in time order, including fractional opening and expiry days."""
    crypto = days_per_year == 365
    zone = timezone.utc if crypto else IST
    now, expiry = now.astimezone(zone), expiry.astimezone(zone)
    day = now.date()
    length = timedelta(minutes=1440 if crypto else 375)
    shares = []
    while day <= expiry.date():
        if crypto or day.weekday() < 5:
            start = datetime.combine(day, datetime.min.time(), zone)
            if not crypto:
                start += timedelta(minutes=555)
            part = (min(expiry, start + length) - max(now, start)) / length
            if part > 0:
                shares.append(part)
        day += timedelta(days=1)
    return shares


def sessions_left(now: datetime, expiry: datetime, days_per_year: int) -> float:
    """India follows regular cash weekdays, excluding no exchange holidays. Crypto trades 24/7."""
    return sum(session_weights(now, expiry, days_per_year))


def garch_variances(fit: dict, n: int) -> np.ndarray:
    """Expected variance of each of the next n days."""
    long_run = fit["omega"] / (1 - fit["persistence"])
    return long_run + (fit["next_var"] - long_run) * fit["persistence"] ** np.arange(n)


# ---------------------------------------------------------------- Monte Carlo
def simulate_garch(F: float, fit: dict, days: float, paths: int, rng: np.random.Generator,
                   weights: list[float] | None = None) -> np.ndarray:
    """Terminal prices with no drift: E[F_T] = F. A part day uses that share of the day's variance."""
    if weights is None:
        weights = [1.] * int(days) + [days - int(days)]
    z = rng.standard_normal((paths // 2, len(weights)))
    z = np.concatenate([z, -z])
    h = np.full(len(z), fit["next_var"])
    log = np.zeros(len(z))
    for k, share in enumerate(weights):
        e = np.sqrt(h) * z[:, k]
        log += math.sqrt(share) * e - 0.5 * share * h
        h = fit["omega"] + fit["alpha"] * e * e + fit["beta"] * h
    return F * np.exp(log)


def simulate_heston(F: float, T: float, p: dict, paths: int, rng: np.random.Generator,
                    steps: int | None = None) -> np.ndarray:
    """Terminal prices under the calibrated (risk neutral) model, full truncation Euler with antithetic draws."""
    steps = steps or int(min(max(math.ceil(T * 365 * 8), 64), 512))
    dt = T / steps
    half = paths // 2
    v = np.full(2 * half, p["v0"])
    log = np.zeros(2 * half)
    rho, other = p["rho"], math.sqrt(1 - p["rho"] ** 2)
    for _ in range(steps):
        a, b = rng.standard_normal(half), rng.standard_normal(half)
        z1, z2 = np.concatenate([a, -a]), np.concatenate([b, -b])
        vp = np.maximum(v, 0.0)
        root = np.sqrt(vp * dt)
        log += -0.5 * vp * dt + root * z1
        v += p["kappa"] * (p["theta"] - vp) * dt + p["xi"] * root * (rho * z1 + other * z2)
    return F * np.exp(log)


def _distribution(end: np.ndarray, F: float, strikes: np.ndarray, T: float, r: float, edges: np.ndarray) -> dict:
    otm_call = strikes >= F
    pay = np.where(otm_call, np.maximum(end[:, None] - strikes, 0), np.maximum(strikes - end[:, None], 0))
    df = math.exp(-r * T)
    q = {str(k): float(np.percentile(end, k)) for k in (1, 5, 25, 50, 75, 95, 99)}
    hist = np.histogram(np.clip(end, edges[0], edges[-1]), bins=edges)[0] / len(end)
    paired = (pay[:len(end) // 2] + pay[len(end) // 2:]) / 2
    return {"percentiles": q, "histogram": hist.tolist(), "above": (end[:, None] > strikes).mean(axis=0).tolist(),
            "value": (df * pay.mean(axis=0)).tolist(),
            "value_error": (df * paired.std(axis=0, ddof=1) / math.sqrt(len(paired))).tolist()}


def forecast(closes, days_per_year: int, now: str, expiry: str, F: float, rate: float, strikes: list[float],
             heston: dict | None = None, paths: int = 20_000, seed: int = 7) -> dict:
    """GARCH volatility to expiry and the spread of where the underlying could finish.

    `value` is the out of the money option at each strike: a call at or above the forward, a put below it.
    """
    at, end = _moment(now), _moment(expiry)
    T = (end - at).total_seconds() / SECONDS_PER_YEAR
    if T < MIN_T:
        raise OptionsError("The expiry is not in the future")
    if T > 2:
        raise OptionsError("Forecasts are limited to expiries within two years")
    fit = fit_garch(closes, days_per_year)
    weights = session_weights(at, end, days_per_year)
    days = sum(weights)
    if days <= 0:
        raise OptionsError("No trading time is left before this expiry")
    total = float(garch_variances(fit, len(weights)) @ weights)
    vol = math.sqrt(total / T)                               # per calendar year, like implied volatility
    K = np.array(sorted(strikes), dtype=float)
    rng = np.random.default_rng(seed)
    sims = {"garch": simulate_garch(F, fit, days, paths, rng, weights)}
    if heston:
        sims["heston"] = simulate_heston(F, T, heston, paths, rng)
    # Wide enough for the wider model, so that no tail piles up in an end bar.
    spread = max([float(np.std(np.log(s / F))) for s in sims.values()] + [1e-4])
    edges = F * np.exp(np.linspace(-4 * spread, 4 * spread, 41))
    return {"garch": fit, "days_left": days, "T": T, "vol_to_expiry": vol, "strikes": K.tolist(),
            "edges": edges.tolist(), "paths": len(sims["garch"]), "seed": seed,
            "models": {name: _distribution(s, F, K, T, rate, edges) for name, s in sims.items()}}
