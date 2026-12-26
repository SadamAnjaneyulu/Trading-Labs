"""Exploratory consistency, execution and loss-budget stress tests."""

from concurrent.futures import ThreadPoolExecutor
import json
import numpy as np
from .es_meta import (
    COST,
    DAILY,
    TARGET,
    SIZES,
    features,
    paths,
    labels,
    forecast,
    trade,
    load,
    clean,
    START,
    SPLIT,
    END,
    paired,
)


def attempts(path, size, cost, consistency=100, slip=0.0):
    """One entry per day. At 50/55%, place identical net half-targets both days."""

    def fill(prices, n, goal):
        net, _ = trade(prices, n, goal, 850, False, cost)
        # Conservatively charge additional adverse execution to every losing exit.
        return net - np.where(net < 0, slip * 5 * n, 0.0)

    split = consistency < 100
    first = fill(path, size, TARGET / 2 if split else TARGET)
    a = first[:-1]
    done = (a >= TARGET - 1e-6) | (a <= -DAILY + 1e-6)
    if split:
        # Even with the most favorable day-two profit, a below this amount
        # cannot satisfy both the target and the consistency test.
        done |= a < TARGET * (1 - consistency / 100) - 1e-6
    b = fill(
        path[:, 1:],
        np.where(done, 0, size[1:]),
        TARGET / 2 if split else np.maximum(0.01, TARGET - a),
    )
    total = a + b
    hit = total >= TARGET - 1e-6
    if split:
        hit &= np.maximum(a, b) <= (consistency / 100) * total + 1e-6
    failed = (a <= -DAILY + 1e-6) | (b <= -DAILY + 1e-6)
    return (first >= TARGET - 1e-6), hit, failed, total


def study(es, nq):
    f = features(es, nq)
    path = paths(f, es[1])
    y = labels(path)
    days = f["days"]
    saved = {}
    for phase, lo, hi in (("validation", START, SPLIT), ("evaluation", SPLIT, END)):
        train = (days < np.datetime64(lo)) & f["valid"] & (f["side"] != 0)
        seq = np.flatnonzero(
            (days >= np.datetime64(lo)) & (days < np.datetime64(hi)) & f["valid"]
        )
        broad = f["side"][seq] != 0
        legacy = f["legacy"][seq]
        nq_ok = f["nq_ok"][seq]
        p, _ = forecast(f, y, train, seq)
        for cost, slip, env in (
            (COST, 0, "base"),
            (2 * COST, 0, "double"),
            (COST, 0.25, "slip"),
        ):
            for rule, mask in (
                ("legacy", legacy),
                ("legacy_nq", legacy & nq_ok),
                ("broad", broad),
                ("broad_nq", broad & nq_ok),
            ):
                for cap in (100, 55, 50):
                    actions = {str(n): mask * n for n in SIZES}
                    if cap == 100:
                        for model in ("es", "both"):
                            need = np.ceil(
                                TARGET
                                / (5 * np.maximum(0.25, p[model + "_mfe80"] - cost))
                            )
                            actions[model] = mask * np.clip(need, 5, 40)
                    for name, n in actions.items():
                        first, hit, failed, total = attempts(
                            path[:, seq], n, cost, cap, slip
                        )
                        key = f"{rule}.{name}"
                        saved[phase, env, cap, key] = hit
                        row = dict(
                            sessions=len(seq),
                            signals=mask.sum(),
                            pairs=(mask[:-1] & mask[1:]).sum(),
                            day1=first.sum(),
                            passes=hit.sum(),
                            breaches=failed.sum(),
                            deep=(total <= -800).sum(),
                            mean=total.mean(),
                            active=mask[:-1].sum(),
                            active_pass=(hit & mask[:-1]).sum(),
                            common=(hit & legacy[:-1]).sum(),
                            avg_size=n[mask].mean(),
                        )
                        yield phase, env, str(cap), key, row
    for comparator in ("broad.20", "broad.30", "broad.40", "broad.es", "legacy.20"):
        a = saved["evaluation", "base", 100, "broad.both"]
        b = saved["evaluation", "base", 100, comparator]
        yield "paired", "base", "100", comparator, paired(a, b, np.ones(len(a), bool))


if __name__ == "__main__":
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            es, nq = pool.map(load, ("ES", "NQ"))
        for phase, env, cap, key, row in study(es, nq):
            print(
                "ESRULE",
                phase,
                env,
                cap,
                key,
                json.dumps(row, default=clean, separators=(",", ":")),
            )
    except Exception as exc:
        import traceback

        print(
            "Failure",
            type(exc).__name__,
            [(a.name, a.lineno) for a in traceback.extract_tb(exc.__traceback__)],
        )
        raise SystemExit(1)
