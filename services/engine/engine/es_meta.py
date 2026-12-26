"""Read-only ES pass experiment. All exported measurements are aggregates."""

import json
from concurrent.futures import ThreadPoolExecutor
from itertools import product
import numpy as np
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import roc_auc_score
from .es_features import features
from .us_selective import load, START, SPLIT, END, clean

SIZES = (5, 10, 15, 20, 25, 30, 40)
BASE = "legacy.fixed20"
TARGET = 3000.0
DAILY = 1000.0
COST = 1.30


def paths(f, full):
    """Directional moves in points, measured from the delayed entry open."""
    row = np.arange(len(f["days"]))
    at = f["entry"][:, None] + np.arange(59)
    assert np.array_equal(at[:, -1], f["end"])
    o, h, l, c = (x[row[:, None], at] for x in full[:4])
    sign = f["side"][:, None]
    point = lambda a: (a - o[:, :1]) * sign
    return np.stack(
        [
            point(o),
            point(np.where(sign > 0, h, l)),
            point(np.where(sign > 0, l, h)),
            point(c),
        ]
    )


def trade(path, size, remaining=TARGET, stop=DAILY, bank=False, cost=COST):
    """One position, levels are net dollars, adverse first if order is unknown."""
    a, b, w, c = path
    usd = np.maximum(size, 1) * 5.0
    cap = np.minimum(remaining, 1500.0) if bank else remaining
    # Hard-account limits are touched on the first tick through the barrier.
    # A protective stop is rounded toward entry so its intended loss is not exceeded.
    upper = np.ceil((cost + cap / usd) * 4) / 4
    lower = (np.floor if stop == DAILY else np.ceil)((cost - stop / usd) * 4) / 4
    win = b >= np.asarray(upper)[..., None]
    lose = w <= np.asarray(lower)[..., None]
    cross = win | lose
    j = cross.argmax(axis=1)
    i = np.arange(len(j))
    opened = a[i, j]
    good = win[i, j] & (~lose[i, j] | (opened >= upper))
    bad = lose[i, j] & ~good
    ambiguous = win[i, j] & lose[i, j] & (opened > lower) & (opened < upper)
    raw = np.where(good, upper, np.where(bad, np.minimum(opened, lower), c[:, -1]))
    net = np.where(np.asarray(size) > 0, (raw - cost) * usd, 0.0)
    return net, ambiguous & (np.asarray(size) > 0)


def labels(path):
    return dict(
        win=path[3, :, -1] > COST,
        pass20=trade(path, 20)[0] >= TARGET - 1e-6,
        mae=-path[2].min(1),
        mfe=path[1].max(1),
    )


def forecast(f, y, train, seq):
    stats = {}
    preds = {}
    live = f["side"][seq] != 0
    scale = f["adr"]
    for name, raw in (("es", f["x"]), ("both", np.c_[f["x"], f["xn"]])):
        norm = StandardScaler().fit(raw[train])
        x = np.clip(norm.transform(raw), -4, 4)
        for key in ("win", "pass20"):
            fit = y[key][train].astype(int)
            observed = y[key][seq][live].astype(int)
            model = LogisticRegression(C=0.035, max_iter=500).fit(x[train], fit)
            p = model.predict_proba(x[seq])[:, 1]
            preds[name + "_" + key] = p
            stats[name + "_" + key] = dict(
                n=len(observed),
                rate=observed.mean(),
                pred=p[live].mean(),
                brier=((p[live] - observed) ** 2).mean(),
                base=((fit.mean() - observed) ** 2).mean(),
                auc=(
                    roc_auc_score(observed, p[live])
                    if len(np.unique(observed)) == 2
                    else None
                ),
            )
        for key in ("mae", "mfe"):
            z = np.log((y[key][train] + 0.25) / scale[train])
            model = Ridge(alpha=150).fit(x[train], z)
            resid = z - model.predict(x[train])
            middle = model.predict(x[seq])
            seen = y[key][seq][live]
            for q, t in ((0.5, "50"), (0.8, "80")):
                pred = np.maximum(
                    0, scale[seq] * np.exp(middle + np.quantile(resid, q)) - 0.25
                )
                base = np.maximum(0, scale[seq] * np.exp(np.quantile(z, q)) - 0.25)
                preds[name + "_" + key + t] = pred
                loss = lambda e: np.maximum(q * e, (q - 1) * e).mean()
                stats[name + "_" + key + t] = dict(
                    n=len(seen),
                    actual=seen.mean(),
                    pred=pred[live].mean(),
                    error=np.abs(seen - pred[live]).mean(),
                    base_error=np.abs(seen - base[live]).mean(),
                    coverage=(seen <= pred[live]).mean(),
                    loss=loss(seen - pred[live]),
                    base_loss=loss(seen - base[live]),
                )
    return preds, stats


def weights(f, train, seq):
    # Motion, time of day, recent volume, cross-market features and range scale.
    raw = np.c_[f["x"], f["xn"], np.log(np.maximum(0.25, f["adr"]))]
    z = StandardScaler().fit(raw[train]).transform(raw)
    dist = (
        (np.clip(z[seq], -4, 4)[:, None] - np.clip(z[train], -4, 4)[None, :]) ** 2
    ).mean(2)
    k = min(50, train.sum())
    top = np.argpartition(dist, k - 1, axis=1)[:, :k]
    wt = np.full(dist.shape, 0.5 / train.sum())
    wt[np.arange(len(seq))[:, None], top] += 0.5 / k
    return wt


def probability(w, peak, gap):
    return (w * (peak[None, :] >= np.asarray(gap)[..., None] - 1e-6)).sum(1)


def planner(f, path, train, seq, cost):
    """Two-stage rollout. Learn values on training only. Never use tomorrow's quotes at entry."""
    hist = path[:, train]
    wt = weights(f, train, seq)
    signal = f["side"][seq] != 0
    # Distribution of next-session opportunities includes days with no trade.
    prior = np.flatnonzero((f["days"] < f["days"][seq[0]]) & f["valid"])
    live = f["side"][prior] != 0

    def peak(rows, n, stop):
        a, b, w, c = rows
        lower = (np.ceil if stop < DAILY else np.floor)((cost - stop / (n * 5)) * 4) / 4
        touched = w <= lower
        before = touched.cumsum(1) == 0
        first = touched & (touched.cumsum(1) == 1)
        high = np.maximum(
            np.where(before, b, -np.inf).max(1), np.where(first, a, -np.inf).max(1)
        )
        return (high - cost) * (n * 5)

    tomorrow = np.sort(np.where(live, peak(path[:, prior], 20, 850), -np.inf))

    def continuation(gap):
        return 1.0 - np.searchsorted(tomorrow, gap - 1e-6) / len(tomorrow)

    actions = list(product(SIZES, (850, 1000)))
    peaks = np.stack([peak(hist, n, s) for n, s in actions])
    value = []
    risk = []
    for n, s in actions:
        net = trade(hist, n, stop=s, cost=cost)[0]
        score = np.where(
            net >= TARGET - 1e-6,
            1.0,
            np.where(net <= -DAILY + 1e-6, 0.0, continuation(TARGET - net)),
        )
        value.append(wt @ score)
        risk.append(wt @ (net <= -DAILY + 1e-6).astype(float))
    actions = np.array(actions)

    # For each remaining balance choose a size without seeing actual future paths.
    def choose(penalty):
        v = np.stack(value) - penalty * np.stack(risk)
        i = v.argmax(0)
        take = signal & (v.max(0) > continuation(TARGET))
        first = np.where(take, actions[i, 0], 0)
        stop = actions[i, 1]
        return first, stop

    def decide2(gap, penalty):
        scores = np.stack(
            [
                probability(wt[1:], hi, gap) - penalty * r[1:]
                for hi, r in zip(peaks, risk)
            ]
        )
        k = scores.argmax(0)
        size = np.where(signal[1:] & (scores.max(0) > 0), actions[k, 0], 0)
        return size, actions[k, 1]

    return choose, decide2


def run_orders(path, size, gap, stop, bank, cost):
    if np.ndim(stop) == 0:
        return trade(path, size, gap, stop, bank, cost)
    soft = trade(path, size, gap, 850, bank, cost)
    hard = trade(path, size, gap, 1000, bank, cost)
    return tuple(np.where(stop == 850, x, y) for x, y in zip(soft, hard))


def outcomes(path, size, cost, stop=1000, bank=False, adjust="same", day2=None):
    first, tie = run_orders(path, size, TARGET, stop, bank, cost)
    win = first >= TARGET - 1e-6
    fail = first <= -DAILY + 1e-6
    result = [(win, fail, size > 0, tie, first)]
    gap = np.maximum(0.01, TARGET - first[:-1])
    remaining = ~(win | fail)[:-1]
    size2 = size[1:].copy()
    stop2 = stop if np.ndim(stop) == 0 else stop[1:]
    if day2 is not None:
        size2, stop2 = day2(gap)
    elif adjust == "protect":
        size2 = np.where(first[:-1] < 0, 0, size2)
    elif adjust == "scale":
        size2 = np.where(
            size2 > 0, np.clip(np.rint(size2 * gap / TARGET / 5) * 5, 5, 40), 0
        )
    size2 = np.where(remaining, size2, 0)
    second, tie2 = run_orders(path[:, 1:], size2, gap, stop2, False, cost)
    total = first[:-1] + second
    result.append(
        (
            total >= TARGET - 1e-6,
            fail[:-1] | (second <= -DAILY + 1e-6),
            size[:-1] > 0,
            tie[:-1] | tie2,
            total,
        )
    )
    return result


def counts(out, mask):
    win, fail, active, tie, pnl = out
    assert not (win & fail).any()
    return dict(
        n=mask.sum(),
        passes=(win & mask).sum(),
        breaches=(fail & mask).sum(),
        down=(mask & (pnl < 0)).sum(),
        deep=(mask & (pnl <= -800)).sum(),
        open=(mask & ~(win | fail)).sum(),
        ambiguous=(tie & mask).sum(),
        avg=pnl[mask].mean() if mask.any() else None,
    )


def evaluation(es, nq, night_only=False):
    f = features(es, nq, night_only)
    days = f["days"]
    path = paths(f, es[1])
    y = labels(path)
    output = {}
    samples = {}
    for phase, lo, hi in (("validation", START, SPLIT), ("evaluation", SPLIT, END)):
        train = (days < np.datetime64(lo)) & f["valid"] & (f["side"] != 0)
        seq = np.flatnonzero(
            (days >= np.datetime64(lo)) & (days < np.datetime64(hi)) & f["valid"]
        )
        sub = path[:, seq]
        p, scores = forecast(f, y, train, seq)
        broad = f["side"][seq] != 0
        legacy = f["legacy"][seq]
        gates = {}
        for key, mask in (("legacy", legacy), ("broad", broad)):
            gates[key] = mask
            for label in ("nq_ok", "nq_break", "overnight"):
                gates[key + "_" + label] = mask & f[label][seq]
            for model in ("es", "both"):
                for event, cut in (("win", 0.5), ("pass20", 0.25)):
                    gates[key + "_" + model + "_" + event] = mask & (
                        p[model + "_" + event] >= cut
                    )
            gates[key + "_path"] = mask & (p["both_mfe50"] >= 1.5 * p["both_mae50"])
            gates[key + "_joint"] = mask & f["nq_ok"][seq] & (p["both_win"] >= 0.5)
        stats = {}
        sim = {}
        results = {}
        for label, mask in gates.items():
            v = sub[3, mask, -1] - COST
            stats[label] = dict(
                n=len(v),
                net=v.mean() if len(v) else None,
                win=(v > 0).mean() if len(v) else None,
                mae=y["mae"][seq][mask].mean() if len(v) else None,
                mfe=y["mfe"][seq][mask].mean() if len(v) else None,
            )
        for cost in (COST, COST * 2):
            prefix = "base" if cost == COST else "double"
            plans = {}
            for label, mask in gates.items():
                for n in SIZES:
                    plans[label + ".fixed" + str(n)] = (mask * n, {})
                for n in (10, 20, 30, 40):
                    plans[label + ".stop" + str(n)] = (mask * n, dict(stop=850))
                if label in ("legacy", "broad", "broad_both_win", "legacy_both_win"):
                    for n in (10, 20, 30, 40):
                        for tag, kw in (
                            ("scale", dict(adjust="scale")),
                            ("protect", dict(adjust="protect")),
                            ("bank", dict(bank=True)),
                            ("bank_scale", dict(bank=True, adjust="scale")),
                        ):
                            plans[label + "." + tag + str(n)] = (mask * n, kw)
                for q in ("50", "80"):
                    size = np.clip(
                        np.floor(850 / (5 * (p["both_mae" + q] + cost))), 0, 40
                    )
                    plans[label + ".mae" + q] = (mask * size, dict(stop=850))
                need = np.ceil(TARGET / (5 * np.maximum(0.25, p["both_mfe80"] - cost)))
                plans[label + ".mfe80"] = (mask * np.clip(need, 5, 40), dict(stop=850))
            choose, decide2 = planner(f, path, train, seq, cost)
            for tag, penalty in (("rollout", 0.0), ("rollout_penalty", 0.25)):
                n, s = choose(penalty)
                plans["broad." + tag] = (
                    n,
                    dict(
                        stop=s, day2=lambda gap, penalty=penalty: decide2(gap, penalty)
                    ),
                )
            for label, (size, kw) in plans.items():
                r = outcomes(sub, size, cost, **kw)
                rows = []
                for win, fail, active, tie, pnl in r:
                    row = {}
                    for case, mask in [
                        ("all", np.ones(len(win), bool)),
                        ("common", legacy[: len(win)]),
                        ("signal", active),
                    ]:
                        row[case] = counts((win, fail, active, tie, pnl), mask)
                    rows.append(row)
                key = prefix + "." + label
                sim[key] = dict(rows=rows, avg_size=size.mean(), max_size=size.max())
                results[key] = r
        output[phase] = dict(
            info=dict(
                sessions=len(seq),
                training=train.sum(),
                signals=broad.sum(),
                legacy=legacy.sum(),
                repeat=(legacy[:-1] & legacy[1:]).sum(),
                broad_repeat=(broad[:-1] & broad[1:]).sum(),
                unmatched=(~f["matched"][seq]).sum(),
                first=str(days[seq[0]]),
                last=str(days[seq[-1]]),
            ),
            models=scores,
            signals=stats,
            policies=sim,
        )
        samples[phase] = (legacy, results)
    sel = {}
    compare = {}
    for group, cap in product(("all", "common"), (False, True)):
        key = group + ("_capped" if cap else "_max")

        def rank(pair):
            label, x = pair
            z = x["rows"][1][group]
            return (-z["passes"], z["breaches"], x["avg_size"], label)

        options = [
            (k, x)
            for k, x in output["validation"]["policies"].items()
            if k.startswith("base.")
            and (
                not cap
                or x["rows"][1][group]["breaches"] <= 0.10 * x["rows"][1][group]["n"]
            )
        ]
        selected = min(options, key=rank)[0]
        sel[key] = selected
        legacy, r = samples["evaluation"]
        left = r[selected][1]
        right = r["base." + BASE][1]
        mask = legacy[:-1] if group == "common" else np.ones(len(left[0]), bool)
        compare[key] = paired(left[0], right[0], mask)
    output["decisions"] = dict(selections=sel, paired=compare)
    return output


def paired(win, base, mask):
    n = len(mask)
    rng = np.random.default_rng(731)
    i = (rng.integers(n, size=(10000, (n + 9) // 10, 1)) + np.arange(10)) % n
    i = i.reshape(len(i), -1)[:, :n]
    diff = (win.astype(int) - base.astype(int)) * mask
    num = diff[i].sum(1)
    den = mask[i].sum(1)
    draws = num[den > 0] / den[den > 0]
    return dict(
        delta=diff.sum() / mask.sum(),
        lo=np.quantile(draws, 0.00625),
        hi=np.quantile(draws, 0.99375),
        gained=(mask & win & ~base).sum(),
        lost=(mask & base & ~win).sum(),
    )


if __name__ == "__main__":
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            es, nq = list(pool.map(load, ("ES", "NQ")))
        out = evaluation(es, nq)
        out.update(
            {
                "night_" + k: v
                for k, v in evaluation(es, nq, True).items()
                if k != "decisions"
            }
        )
        for part, fields in out.items():
            for section, values in fields.items():
                for k, value in values.items():
                    print(
                        "ESMETA",
                        part,
                        section,
                        k,
                        json.dumps(
                            value, default=clean, separators=(",", ":"), allow_nan=False
                        ),
                    )
    except Exception as exc:
        import traceback

        print(
            "Failure",
            type(exc).__name__,
            [(a.name, a.lineno) for a in traceback.extract_tb(exc.__traceback__)],
        )
        raise SystemExit(1)
