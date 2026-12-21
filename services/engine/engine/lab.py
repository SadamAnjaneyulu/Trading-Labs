"""Numeric payloads for interactive research views, independent of the renderer."""
from datetime import date, timedelta
from collections import defaultdict
import hashlib

import numpy as np

from .trades import daily_map, MAX_SPAN_DAYS
from .fingerprint import ENGINE_COMMIT
from .funded import EvalRules, simulate_attempts, pool_from_days, pool_from_trade_days, wilson, PASS, DD, DLL
from .trades import trade_days, has_excursions


def calendar(maps, start, end, weekdays):
    length = (end - start).days + 1
    if length < 1 or length > MAX_SPAN_DAYS:
        raise ValueError("Choose overlapping histories within 60 years")
    days = [start + timedelta(days=i) for i in range(length)]
    return [d for d in days if not weekdays or d.weekday() < 5 or any(d in m for m in maps)]


def diagnostic(trades, capital, annual, window, extra):
    daily = daily_map(trades)
    count = defaultdict(int)
    for t in trades:
        count[t.day] += 1
    days = calendar([daily], min(daily), max(daily), annual == 252)
    net = np.array([daily.get(d, 0.) - count[d] * extra for d in days])
    ret = net / capital
    eq = net.cumsum()
    peak = np.maximum.accumulate(np.maximum(eq, 0))
    dd = (peak - eq) / (capital + peak)
    cutoff = np.quantile(ret, .05)
    hist, edges = np.histogram(ret, bins=min(32, max(1, int(len(ret)**.5))))
    months = defaultdict(float)
    points = []
    for i, d in enumerate(days):
        months[d.isoformat()[:7]] += ret[i]
        roll = ret[i+1-window:i+1] if i >= window-1 else None
        sd = roll.std(ddof=1) if roll is not None else None
        points.append(dict(label=d.isoformat(), equity=eq[i], drawdown=-dd[i],
                           rolling=None if roll is None else roll.sum(),
                           volatility=None if sd is None else sd*np.sqrt(annual),
                           sharpe=None if not sd else roll.mean()/sd*np.sqrt(annual)))
    return dict(points=points[-1500:], days=len(days), start=days[0].isoformat(), net=eq[-1], worst=dd.max(),
                cost=extra*len(trades), months=months, var=-cutoff, es=-ret[ret <= cutoff].mean(),
                histogram=[dict(low=a, high=b, count=int(n)) for a, b, n in zip(edges, edges[1:], hist)])


def regime(days, prices, window, annual):
    if len(prices) <= window or not np.isfinite(prices).all() or min(prices) <= 0:
        raise ValueError("Need positive session closes and at least one session beyond the window")
    log = np.diff(np.log(prices))
    points = []
    for i in range(max(window, len(prices) - 1500), len(prices)):
        span = log[i-window:i]
        distance = np.abs(span).sum()
        efficiency = abs(span.sum()) / distance if distance else 0.
        signal = ("Uptrend" if span.sum() > 0 else "Downtrend") if efficiency >= .5 else "Range" if efficiency <= .2 else "Mixed"
        points.append(dict(label=days[i].isoformat(), price=prices[i], efficiency=efficiency, regime=signal,
                           volatility=span.std(ddof=1)*np.sqrt(annual), change=np.expm1(span.sum())))
    return dict(points=points, latest=points[-1], days=len(days))


def surface(rows):
    cells = {}
    for r in rows:
        k = (r.days, r.strike)
        if k in cells:
            raise ValueError("Duplicate strike and maturity. Use one snapshot, underlying and option side.")
        cells[k] = r.iv
    maturities = sorted({k[0] for k in cells})
    strikes = sorted({k[1] for k in cells})
    if min(len(strikes), len(maturities)) < 2 or max(len(strikes), len(maturities)) > 60:
        raise ValueError("Use 2–60 unique strikes and maturities")
    data, flags = [], []
    for d in maturities:
        values = [cells.get((d, k)) for k in strikes]
        data.append(values)
        for j in range(1, len(strikes)-1):
            a, b, c = values[j-1:j+2]
            if None in (a, b, c):
                continue
            left, mid, right = strikes[j-1:j+2]
            offset = b - (a + (c-a) * (mid-left) / (right-left))
            if abs(offset) >= 2:
                flags.append(dict(days=d, strike=mid, iv=b, offset=offset))
    return dict(x=strikes, y=maturities, z=data, flags=sorted(flags, key=lambda f: -abs(f["offset"]))[:10])


def book_depth(bids, asks):
    if any(a.price <= b.price for a, b in zip(bids, bids[1:])) or any(a.price >= b.price for a, b in zip(asks, asks[1:])):
        raise ValueError("Order levels from the best price outward, without duplicates.")
    if bids[0].price >= asks[0].price or len(bids) != len(asks):
        raise ValueError("Use equal depth and a positive spread.")
    b, a = bids[0], asks[0]
    def side(rows):
        cumulative = 0
        out = []
        for r in rows:
            cumulative += r.qty
            out.append(dict(price=r.price, qty=r.qty, cumulative=cumulative))
        return out
    buy, sell = side(bids), side(asks)
    total_b, total_a = buy[-1]["cumulative"], sell[-1]["cumulative"]
    return dict(bids=buy, asks=sell, imbalance=(total_b-total_a)/(total_b+total_a), spread=a.price-b.price,
                microprice=(a.price*b.qty+b.price*a.qty)/(a.qty+b.qty))


def compare(lists, plans, cutoff, horizon, block, annual):
    """Compare a common date window. Firm examples apply to one evaluation phase only."""
    maps = [daily_map(ts, units) for _, ts, units in lists]
    days = calendar(maps, max(cutoff, max(map(min, maps))), min(map(max, maps)), annual == 252)
    if len(days) < max(30, block*2):
        raise ValueError("Need at least 30 shared days after the cutoff")
    runs = []
    for plan in plans:
        r = EvalRules(**plan.rules.model_dump())
        r.validate()
        deadline = min(horizon, r.max_days or horizon)
        group = []
        for (name, ts, units), m in zip(lists, maps):
            if r.needs_trades:
                if not has_excursions(ts):
                    raise ValueError(f"{name} needs MAE and MFE for these rules")
                by_day, traded = trade_days([(units, ts)], days[0], days[-1], False)
                indices = [(d-days[0]).days for d in days]
                if max(len(by_day[i]) for i in indices) > 30:
                    raise ValueError("Intraday comparison supports up to 30 trades per day")
                pool = pool_from_trade_days([by_day[i] for i in indices], traded[indices])
            else:
                pool = pool_from_days(np.array([m.get(d, 0.) for d in days]), np.array([d in m for d in days]))
            if pool.traded.sum() < 10:
                raise ValueError(f"{name} has fewer than 10 active days in the shared window")
            n = 3000
            out, elapsed = simulate_attempts(pool, r, n, np.random.default_rng(1), block,
                                             min_day_profit=plan.min_day_profit, horizon=deadline)
            won = elapsed[out == PASS]
            prob = len(won) / n
            # A structural zero has no Monte Carlo uncertainty.
            lo, hi = (0., 0.) if deadline < r.min_days else wilson(prob, n)
            group.append(dict(name=name, units=units, active=int(pool.traded.sum()), probability=prob, low=lo, high=hi,
                              breach=float(np.mean((out == DD) | (out == DLL))), median=float(np.median(won)) if len(won) else None,
                              curve=[float(np.sum(won <= d) / n) for d in range(1, deadline+1)]))
        runs.append(dict(name=plan.name, horizon=deadline, rows=sorted(group, key=lambda x: (-x["low"], x["breach"]))))
    return dict(start=days[0].isoformat(), end=days[-1].isoformat(), days=len(days), runs=runs, n=3000, seed=1)


def version(text):
    return {"engine": ENGINE_COMMIT, "sha256": hashlib.sha256(text.encode()).hexdigest()}


def _rank(x):
    # Average ranks for ties, without a scipy dependency.
    _, idx, counts = np.unique(x, return_inverse=True, return_counts=True)
    return (counts.cumsum() - .5 * (counts - 1))[idx]


def _corr(x, y):
    a, b = x-x.mean(), y-y.mean()
    denominator = np.linalg.norm(a) * np.linalg.norm(b)
    return float(np.clip(a @ b / denominator, -1, 1)) if denominator else None


def factors(csv_text, cost_bps):
    """Balanced point-in-time panel. Score must be known before the row's executable price."""
    import csv
    import io
    panel = defaultdict(dict)
    lines = csv.reader(io.StringIO(csv_text))
    try:
        for i, row in enumerate(lines):
            if i == 0 and [v.strip().lower() for v in row] == ["date", "symbol", "score", "price"]:
                continue
            if len(row) != 4 or i > 30000:
                raise ValueError
            d, symbol, score, price = row
            day = date.fromisoformat(d.strip())
            symbol = symbol.strip()
            price, score = float(price), float(score)
            if not symbol or len(symbol) > 64 or not (1e-8 <= price <= 1e12 and abs(score) <= 1e12):
                raise ValueError
            if symbol in panel[day]:
                raise ValueError
            panel[day][symbol] = (score, price)
    except (ValueError, csv.Error):
        raise ValueError("Expected up to 30,000 unique date,symbol,score,price rows with positive prices")
    days = sorted(panel)
    if not 22 <= len(days) <= 1500:
        raise ValueError("Use 22–1,500 dates so the 20-session horizon is observable")
    symbols = sorted(panel[days[0]])
    if len(symbols) < 5 or any(sorted(panel[d]) != symbols for d in days):
        raise ValueError("Use the same five or more symbols on every date. Missing prices cannot be filled safely.")
    data = np.array([[panel[d][s] for s in symbols] for d in days])
    scores, prices = data[:, :, 0], data[:, :, 1]
    ranks = [_rank(s) for s in scores]
    decay, points, groups = [], [], []
    prev = None
    for h in (1, 5, 10, 20):
        ic, ric = [], []
        for i, future in enumerate(prices[h:]):
            r = future/prices[i] - 1
            a, b = _corr(scores[i], r), _corr(ranks[i], _rank(r))
            if a is not None and b is not None:
                ic.append(a)
                ric.append(b)
            if h != 1:
                continue
            bins = np.floor(5*(ranks[i]-.5)/len(symbols)).astype(int)
            valid = all(np.any(bins == j) for j in range(5))
            turnover = spread = None
            if valid:
                means = [r[bins == j].mean() for j in range(5)]
                groups.append(means)
                weights = (bins == 4)/np.sum(bins == 4) - (bins == 0)/np.sum(bins == 0)
                turnover = np.abs(weights - (prev if prev is not None else 0)).sum()
                spread = means[4] - means[0] - turnover*cost_bps/10000
                prev = weights
            else:
                prev = None
            points.append(dict(label=days[i].isoformat(), ic=a, rank=b, spread=spread, turnover=turnover,
                               rolling=float(np.mean(ric[-20:])) if len(ric) >= 20 and b is not None else None))
        decay.append(dict(horizon=h, n=len(ic), ic=float(np.mean(ic)) if ic else None, rank=float(np.mean(ric)) if ric else None))
    if not groups:
        raise ValueError("Tied scores prevent five distinct groups. Use a more granular score.")
    return dict(points=points, decay=decay, groups=np.mean(groups, axis=0).tolist(), valid=len(groups), assets=len(symbols),
                net=np.mean([p["spread"] for p in points if p["spread"] is not None]), version=version(csv_text))
