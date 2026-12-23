"""Does a forecast that updates every 5 minutes beat keeping the 09:15 number?

At 09:20, 09:25 and so on to 15:00 the question is the same: how much will the index still move before the close
(the sum of squared 5 minute log moves from now on). No trade and no direction is called.

Kept     The 09:15 forecast of the day's variance (day_study.py), times how much of such a forecast was usually
         still to come at that time on earlier days.
Updated  day_study.py's updated forecast, unchanged: a regression of the variance still to come on the variance so
         far, the 09:15 forecast and India VIX, fitted on earlier days, then rescaled the same way as Kept.
Score    QLIKE, lower is better. One number per day: the average over all 69 times of Kept's score less Updated's.
Pass     On NIFTY that number is above zero beyond luck (one sided, Newey-West, p below 0.05), above zero in both
         halves of the days, and above zero on BANKNIFTY and SENSEX too.
Scored   The same days for both, at every time. Sessions that stop early are left out.

Seen before these rules were written: day_study.py's run had already scored the same two forecasts at 09:30, 09:45
and 10:15, and Updated was ahead at all three on all three indices. The other 66 times had not been looked at.

Tougher rivals (added 23 Dec 2026 after a review said Kept never looks at today, so beating it shows little). Both
use how far the day has moved so far, as a ratio to what 09:15 and earlier days expected by that time:
Half      Kept times the average of 1 and that ratio.
Best      Kept times (1 - w) + w * ratio, w from 0, 0.1 ... 1, taken each day as the one that had scored best at that
          time on earlier days only.
Each is rescaled like Kept and Updated, and all are scored on the same days. Updated survives only if it passes the
Pass rule against BOTH. These rules were written before the rivals were first run on real data.

Data as day_study.py: 2020-01 up to 2024-11-14. The held back days are not read. Writes nothing to the lake.
Run: python -m engine.update_study OUTPUT.json
"""
from __future__ import annotations

import base64
import gzip
import json
import sys
from datetime import date

import numpy as np

from . import day_study as ds
from .lake import Lake
from .nextday import qlike
from .vol_study import _clean, newey_west_chance

TIMES = tuple(range(1, 70))                     # 5 minute bars already closed: 09:20 to 15:00
SHOWN = {12: "10:15", 24: "11:15", 36: "12:15", 48: "13:15", 60: "14:15"}
GROUPS = ("calmer than 09:15 expected", "about as expected", "hotter than 09:15 expected")


def clock(k: int) -> str:
    minutes = 9 * 60 + 15 + 5 * k
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def rescale(forecast: np.ndarray, actual: np.ndarray) -> np.ndarray:
    """A forecast times how large the outcome was against it on earlier days."""
    ratio = actual / forecast
    return forecast * ds.past_share_of_mean(ratio, np.isfinite(ratio))


def forecasts(d: ds.Days, vix_by_day: dict[date, float]) -> dict:
    """For every time and day: what was still to come, what Kept said and what Updated said."""
    s = ds.shape(d)
    vix = np.array([vix_by_day.get(x, np.nan) for x in d.dates])
    m = ds.morning(d, s, vix)
    moves = np.diff(np.log(np.column_stack([s["open"], d.c])), axis=1)
    full = d.bars == ds.BARS_A_DAY
    shape = (len(TIMES), d.n)
    actual, kept, updated, raw = (np.full(shape, np.nan) for _ in range(4))
    for i, k in enumerate(TIMES):
        rest = np.where(full, np.maximum(np.nansum(moves[:, k:] ** 2, axis=1), 1e-12), np.nan)
        so_far = np.maximum(np.nansum(moves[:, :k] ** 2, axis=1), 1e-12)
        X = np.column_stack([np.ones(d.n), np.log(so_far), np.log(m["model"]), np.log(m["vix"])])
        fit, spread = ds.walk_ols(X, np.log(rest), ds.FIT_VARIANCE)
        raw[i] = np.exp(fit + spread / 2)
        actual[i], kept[i], updated[i] = rest, rescale(m["model"], rest), rescale(raw[i], rest)
    return {"s": s, "moves": moves, "actual": actual, "kept": kept, "updated": updated, "raw": raw, "model": m["model"]}


def study(d: ds.Days, vix_by_day: dict[date, float]) -> dict:
    f = forecasts(d, vix_by_day)
    s, actual, kept, updated = f["s"], f["actual"], f["kept"], f["updated"]
    use = np.isfinite(actual).all(axis=0) & np.isfinite(kept).all(axis=0) & np.isfinite(updated).all(axis=0)
    y, a, b = actual[:, use], kept[:, use], updated[:, use]
    old, new = qlike(y, a), qlike(y, b)
    gain = (old - new).mean(axis=0)                            # one number a day
    half = len(gain) // 2
    by_time = [{"time": clock(k), "kept": float(old[i].mean()), "updated": float(new[i].mean()),
                "luck": newey_west_chance(old[i] - new[i])} for i, k in enumerate(TIMES)]

    # What a hot or calm reading was followed by: each reading ranked against the 250 before it at the same time.
    reading = updated / kept
    group = np.stack([ds.thirds(ds.past_rank(np.where(use, r, np.nan))) for r in reading])
    readings = []
    for g, name in enumerate(GROUPS):
        pick = (group == g) & use
        readings.append({"reading": name, "count": int(pick.sum()),
                         "typical_reading": float(np.sqrt(np.median(reading[pick]))),
                         "moved_against_915": float(np.sqrt(np.mean(actual[pick] / kept[pick]))),
                         "moved_against_updated": float(np.sqrt(np.mean(actual[pick] / updated[pick])))})

    levels = {}
    stated = use & (np.arange(d.n) >= np.flatnonzero(use)[0] + ds.LEAST)    # once a past frequency can be stated
    for k, label in SHOWN.items():
        price = d.c[:, k - 1]
        high, low = np.nanmax(d.h[:, k:], axis=1), np.nanmin(d.l[:, k:], axis=1)
        levels[label] = {name: ds.reach(price, high, low, s["close"], v, stated)[0]
                         for name, v in (("kept", f["model"] * ds.past_share_of_mean(
                             f["actual"][k - 1] / f["model"], np.isfinite(f["actual"][k - 1] / f["model"]))),
                             ("updated", f["raw"][k - 1]))}

    kept_days = [x for x, u in zip(d.dates, use) if u]
    return {"sessions": d.n, "short_sessions_left_out": int((d.bars < ds.BARS_A_DAY).sum()), "scored_days": int(use.sum()),
            "first": kept_days[0].isoformat(), "last": kept_days[-1].isoformat(),
            "kept": float(old.mean()), "updated": float(new.mean()), "gain": float(gain.mean()),
            "luck": newey_west_chance(gain), "first_half": float(gain[:half].mean()), "second_half": float(gain[half:].mean()),
            "days_updated_was_closer": float((gain > 0).mean()), "by_time": by_time, "readings": readings, "levels": levels}


WEIGHTS = tuple(w / 10 for w in range(11))


def best_so_far(cands: np.ndarray, actual: np.ndarray) -> np.ndarray:
    """For each day, the candidate (rows) with the lowest total QLIKE on earlier days. NaN until LEAST of them."""
    loss = qlike(actual, cands)
    known = np.isfinite(loss).all(axis=0)
    total = np.concatenate([np.zeros((len(cands), 1)), np.cumsum(np.where(known, loss, 0), axis=1)[:, :-1]], axis=1)
    have = np.r_[0, np.cumsum(known)][:-1]
    return np.where(have >= ds.LEAST, cands[np.argmin(total, axis=0), np.arange(cands.shape[1])], np.nan)


def rivals(d: ds.Days, f: dict) -> dict:
    """The two forecasts that lean on today's move with no regression, for every time and day."""
    full = d.bars == ds.BARS_A_DAY
    half, best = np.full_like(f["kept"], np.nan), np.full_like(f["kept"], np.nan)
    for i, k in enumerate(TIMES):
        so_far = np.maximum(np.nansum(f["moves"][:, :k] ** 2, axis=1), 1e-12)
        usual = f["model"] * ds.past_share_of_mean(so_far / f["model"], full & np.isfinite(f["model"]))
        lean = lambda w: rescale(f["model"] * (1 - w + w * so_far / usual), f["actual"][i])
        half[i] = lean(0.5)
        best[i] = best_so_far(np.stack([lean(w) for w in WEIGHTS]), f["actual"][i])
    return {"half": half, "best": best}


def against(d: ds.Days, vix_by_day: dict[date, float]) -> dict:
    """Updated's score less each rival's, one number a day, on the days all of them have a forecast."""
    f = forecasts(d, vix_by_day)
    said = {"kept": f["kept"], "updated": f["updated"]} | rivals(d, f)
    use = np.isfinite(f["actual"]).all(axis=0)
    for v in said.values():
        use &= np.isfinite(v).all(axis=0)
    loss = {name: qlike(f["actual"][:, use], v[:, use]) for name, v in said.items()}
    out = {"scored_days": int(use.sum()), "score": {name: float(v.mean()) for name, v in loss.items()}}
    for name in ("kept", "half", "best"):
        each = loss[name] - loss["updated"]
        gain = each.mean(axis=0)
        half = len(gain) // 2
        out[name] = {"gain": float(gain.mean()), "luck": newey_west_chance(gain),
                     "first_half": float(gain[:half].mean()), "second_half": float(gain[half:].mean()),
                     "days_updated_was_closer": float((gain > 0).mean()),
                     "times_ahead": int((each.mean(axis=1) > 0).sum())}
    return out


def survives(result: dict) -> bool:
    return all(passes({symbol: r[name] for symbol, r in result.items()}) for name in ("half", "best"))


def passes(result: dict) -> bool:
    main = result["NIFTY"]
    return bool(main["gain"] > 0 and main["luck"] < 0.05 and main["first_half"] > 0 and main["second_half"] > 0
                and result["BANKNIFTY"]["gain"] > 0 and result["SENSEX"]["gain"] > 0)


def run(lake: Lake) -> dict:
    vix, source = ds.vix_closes(lake)
    out, rival = {"vix_source": source}, {}
    for market, symbol in (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX")):
        d = ds.load(lake, market, symbol)
        out[symbol], rival[symbol] = study(d, vix), against(d, vix)
        print(f"{symbol}: {out[symbol]['scored_days']} days scored, against rivals {json.dumps(rival[symbol])}", flush=True)
    out["passes"] = passes(out)
    out["rivals"] = rival | {"survives": survives(rival)}
    print("Survives the tougher rivals:", out["rivals"]["survives"], flush=True)
    return out


if __name__ == "__main__":
    result = _clean(run(Lake.from_env()))
    with open(sys.argv[1], "w") as fh:
        json.dump(result, fh, allow_nan=False)
    packed = base64.b64encode(gzip.compress(json.dumps(result, separators=(",", ":")).encode())).decode()
    print("RESULT-BEGIN")             # the whole result, so it can be read back from the job log
    for i in range(0, len(packed), 4000):
        print(packed[i:i + 4000])
    print("RESULT-END")
