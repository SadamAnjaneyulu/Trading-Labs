"""What is behind the overnight gap result? Written and run AFTER the approved test was scored.

Nothing here is a pass mark and nothing here changes one. The newer days had been seen once already, so these figures
explain the result and cannot prove anything new.

Questions
  1. Is it the opening print? Score the same forecast against the price at 9:20 and 9:30 instead of the first price.
  2. Is it how the close is made? Before 3 August 2026 NSE's official close was the average of the last 30 minutes, not
     the last trade. Score the gap from the average of the 15:00 to 15:30 minute closes, a stand-in for that close.
  3. Is it direction (up against down) or only size (flat against not)?
  4. Which inputs move with the gap, on the learning days and on the newer days?
  5. Does it differ from 3 August 2026, when NSE's closing auction began?

Run: python -m engine.forecasting.overnight_gap_checks
"""
from __future__ import annotations

import dataclasses
import json
import math
from datetime import date, datetime, timedelta, timezone

import numpy as np

from .. import day_study as ds
from ..lake import Lake
from . import overnight_gap as og
from .evaluation import beats, clean

AUCTION = date(2026, 8, 3)


def prices(bars) -> dict:
    out = {}
    for day, (m, o, h, l, c) in og._minutes(bars).items():
        late = c[m >= 345]
        out[day] = {"9:20": og._upto(m, c, 5, 5), "9:30": og._upto(m, c, 15, 5),
                    "average": float(late.mean()) if len(late) >= 20 else math.nan}
    return out


def targets(t: og.Table, p: dict) -> dict:
    log = lambda a, b: math.log(a / b) if a > 0 and b > 0 else math.nan
    n = len(t.dates)
    later = lambda k: np.array([log(p[t.next_date[i]][k], t.close[i]) if t.next_date[i] else math.nan for i in range(n)])
    from_average = t.gap + np.array([log(t.close[i], p[d]["average"]) for i, d in enumerate(t.dates)])
    return {"first price (the approved gap)": t.gap, "price at 9:20": later("9:20"), "price at 9:30": later("9:30"),
            "first price, from the 15:00 to 15:30 average": from_average}


def auc(score: np.ndarray, yes: np.ndarray) -> float | None:
    """The chance a random yes day was scored above a random no day. 0.5 is no skill."""
    a, b = int(yes.sum()), int((~yes).sum())
    if a < 10 or b < 10:
        return None
    rank = score.argsort().argsort() + 1
    return float((rank[yes].sum() - a * (a + 1) / 2) / (a * b))


def rank_corr(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.corrcoef(a.argsort().argsort(), b.argsort().argsort())[0, 1])


def checks(t: og.Table, p: dict) -> dict:
    ok = og.usable(t)
    learn = ok & np.array([x is not None and x < og.LEARN_END for x in t.next_date])
    new = ok & np.array([d >= og.FIRST and x is not None and x <= og.LAST for d, x in zip(t.dates, t.next_date)])
    fit, rows = np.flatnonzero(learn), np.flatnonzero(new)
    H = og._har_inputs(t.gap)
    frozen = og.forecasts(t, fit, rows, H, ("logistic",), ())["logistic"]

    out: dict = {"targets": {}}
    for name, gap in targets(t, p).items():
        other = dataclasses.replace(t, gap=gap)
        keep = np.isfinite(gap[rows])
        at, k = rows[keep], og.which(gap[rows][keep])
        share = og.rivals(other, (learn | new) & np.isfinite(gap), at)["usual shares"]
        refit = og.forecasts(other, fit[np.isfinite(gap[fit])], at, H, ("logistic",), ())["logistic"]
        walk = og.learning(other, chances=("logistic",), bands=("GARCH width",))["scores"]["chance"]
        flat = k == 1
        row = {"days": int(len(at)), "shares": {c: float((k == j).mean()) for j, c in enumerate(og.CLASSES)},
               "learning days gain": walk["usual shares"] - walk["logistic"]}
        for label, q in (("same forecast", frozen[keep]), ("refitted on this target", refit)):
            m = beats(og.brier(share, k) - og.brier(q, k), 0.025, halves=True)
            row[label] = {x: m.get(x) for x in ("gain", "luck", "first_half", "second_half")}
            row[label]["direction"] = auc(q[~flat, 2] / (q[~flat, 2] + q[~flat, 0]), k[~flat] == 2)
            row[label]["size"] = auc(1 - q[:, 1], ~flat)
        out["targets"][name] = row

    share = og.rivals(t, learn | new, rows)["usual shares"]
    k = og.which(t.gap[rows])
    gain = og.brier(share, k) - og.brier(frozen, k)
    late = np.array([t.dates[i] >= AUCTION for i in rows])
    out["auction"] = {name: {x: v for x, v in beats(gain[m], 0.025).items() if x in ("days", "gain", "luck")}
                      for name, m in (("before 3 Aug 2026", ~late), ("from 3 Aug 2026", late)) if m.any()}
    out["inputs, rank correlation with the gap"] = {
        name: {"learning": rank_corr(t.X[fit, j], t.gap[fit]), "newer": rank_corr(t.X[rows, j], t.gap[rows])}
        for j, name in enumerate(og.NAMES)}
    return out


if __name__ == "__main__":
    end = min(datetime.now(timezone.utc).date(), og.LAST + timedelta(days=1))
    lake = Lake.from_env()
    start, stop = datetime.fromisoformat(ds.START), datetime.combine(end, datetime.min.time(), timezone.utc)
    get = lambda s: lake.read_bars("nse", s, "1m", start.isoformat(), stop.isoformat(), hours=ds.HOURS)
    bars = get("NIFTY")
    print("CHECKS", json.dumps(clean(checks(og.table(bars, get("INDIAVIX")), prices(bars))), separators=(",", ":")),
          flush=True)
