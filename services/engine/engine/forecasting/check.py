"""Do the forecasts on the site hold up on days after the lock? Rules approved by the user before any such day was scored.

What      The site's forecasts exactly as it runs them: everything fitted or counted uses days before 2024-11-18
          (FROZEN_BEFORE, the user's NIFTY lock). Nothing is refitted or changed after looking.
Days      NIFTY spot and India VIX, 2025-07-10 (FIRST) to the last stored day before today. 2024-11-18 to 2025-07-09
          is read as inputs only (yesterday's move, the week and month), as the 09:15 card does: nothing is scored,
          summarised or learnt by a rival on those days. No other index and no option price is read.
Verdict   On all scored days together. Three periods are shown beside it: up to 2025-08-31 (Thursday expiry),
          2025-09-01 to 2026-03-31 (Tuesday expiry) and 2026-04-01 on (higher tax).
Luck      One sided, Newey-West over days. Rivals are as their studies defined them, learning day by day from
          earlier days, so they may learn from new days while the site's forecasts may not.

Pass marks, each forecast on its own:
9:15 levels     Each of +2, +1, -1, -2 SD reached and close within 1, 2 SD: what happened is within 5 points of what
                was said. For the 2 SD ones the break also happens no more than twice as often as said.
9:15 size       Lower QLIKE than India VIX, yesterday and last month, each with luck under 5%.
Calm/wild       The median day range rises from calm to normal to wild (each needs 10 days).
During the day  QLIKE of the update lower than keeping 09:15, luck under 5%, ahead in both halves. Its levels,
                pooled over 10:15, 11:15, 12:15, 13:15 and 14:15, meet the 9:15 level mark. The two tougher rivals
                it already failed (Half, Best) are shown and not marked.
15 min size     Lower QLIKE than the recent move rule and the today's move rule, each with luck under 1%. Ends
                within 1 and within 2 SD as often as said, to 5 points.
15 min up       Lower Brier than the usual share for that time, luck under 2.5%, ahead in both halves.
Touch odds      For each of the two time spans: lower Brier than the plain past share of days that moved that far,
                luck under 5% after Holm's correction for the two, and no band of odds off by more than 5 points.
Rescaled up     The 15 min up chance through two numbers fitted on days before the lock. It replaces the current one
                only if its Brier score is lower with luck under 5%.
Calibration     Reliability, Brier parts, log loss and calibration error are shown and not marked.

A mark with fewer than 40 scored days is left open.

Run: python -m engine.forecasting.check OUTPUT.json          (add --coverage to count days only and score nothing)
It writes nothing to the lake and prints summaries only, never bars.
"""
from __future__ import annotations

import json
import math
import re
import sys
from collections import Counter
from datetime import date, datetime, timedelta, timezone

import numpy as np

from .. import day_study as ds
from .. import desk15_study as desk
from .. import morning
from .. import next15 as live
from .. import next15_study as nx
from .. import reel_study as rs
from .. import straddle_study as ss
from .. import update_study as us
from ..lake import Lake
from ..nextday import qlike
from . import calibration as cal
from .evaluation import all_pass, beats, clean, holm, level

FROZEN_BEFORE, FIRST = date(2024, 11, 18), date(2025, 7, 10)
PERIODS = (("up to Aug 2025", date(2025, 7, 10), date(2025, 8, 31)),
           ("Sep 2025 to Mar 2026", date(2025, 9, 1), date(2026, 3, 31)),
           ("Apr 2026 on", date(2026, 4, 1), date(9999, 1, 1)))
SIZES = morning.SIZES
LEVEL_NAMES = ("reaches +2 SD", "reaches +1 SD", "reaches -1 SD", "reaches -2 SD", "closes within 1 SD",
               "closes within 2 SD")
BREAKS = ("event", None, None, "event", None, "miss")
SHOWN = tuple(sorted(us.SHOWN))


def why(message: str) -> str:
    """A reason for dropping a day, without its numbers: the log is public."""
    return re.sub(r"\d[\d,.-]*", "N", message.split(". ")[0]).rstrip(".")


class Data:
    """NIFTY's stored 1 minute bars and India VIX, built the ways the site builds them."""

    def __init__(self, bars, vix_by_day: dict, frozen_before: date = FROZEN_BEFORE, first: date = FIRST):
        self.vix, self.frozen_before, self.first = vix_by_day, frozen_before, first
        self.days, self.minutes = ds.to_days(bars), rs.to_days(bars)
        d = self.days
        dates = np.array(d.dates, dtype="datetime64[D]")
        self.frozen = dates < np.datetime64(frozen_before)
        self.scored = dates >= np.datetime64(first)
        self.learnable = self.frozen | self.scored          # the days between are inputs only
        self.full = d.bars == ds.BARS_A_DAY
        self.shape = ds.shape(d)
        self.at = {x: i for i, x in enumerate(d.dates)}
        self._bars = bars
        self._split = None

    def day_minutes(self, day: date) -> list[tuple[int, float, float, float, float]]:
        """That session's (minutes after 09:15, open, high, low, close), as the live panel sends them."""
        if self._split is None:
            _, minute = ss.minute_of_day(self._bars["ts"])
            cols = [np.asarray(self._bars[k].to_numpy(zero_copy_only=False), float)
                    for k in ("open", "high", "low", "close")]
            sessions = self._bars["session_date"].to_pylist()
            cut = [0] + [i for i in range(1, len(sessions)) if sessions[i] != sessions[i - 1]] + [len(sessions)]
            self._split = {sessions[a]: (a, z) for a, z in zip(cut[:-1], cut[1:])}, minute, cols
        where, minute, cols = self._split
        a, z = where[day]
        return [(int(minute[i]), *(float(c[i]) for c in cols)) for i in range(a, z) if 0 <= minute[i] < 375]


def base_fit(data: Data) -> dict:
    """The 09:15 variance of every stored day, frozen at the lock: what each morning's card computes."""
    d = data.days
    after = d.dates[-1] + timedelta(days=1)
    p = morning._prepare(d, data.vix, after, float(data.shape["close"][-1]), data.frozen_before)
    s = data.shape
    return {"model": p["var"][:d.n], "vix": p["implied"][:d.n],
            "gap": np.r_[np.nan, np.log(s["open"][1:] / s["close"][:-1])]}


# ------------------------------------------------------------------ the 09:15 card and touch odds
def morning_cards(data: Data, days: list[int]) -> dict:
    """Run the site's card for each scored day and lay what happened beside what it said."""
    d, s, m = data.days, data.shape, data.minutes
    n = len(days)
    said, hit = np.full((n, 6), np.nan), np.full((n, 6), np.nan)
    label, width = np.full(n, -1), np.full(n, np.nan)
    at_minute = {x: i for i, x in enumerate(m.dates)}
    profile = rs.past_profile(m)
    moves = {span: rs.touch_scaled(m, np.ones(m.n), profile, span)[0] for span in rs.HORIZONS.values()}
    learn = np.array([x < data.frozen_before or x >= data.first for x in m.dates], bool)
    combos = len(rs.TOUCH_TIMES) * len(rs.TOUCH_K) * 2
    touch = {name: {k: np.full((n, combos), np.nan) for k in ("said", "hit", "rival")} for name in rs.HORIZONS}
    at_time = {name: np.full((n, combos), -1) for name in rs.HORIZONS}
    dropped: Counter = Counter()
    for row, t in enumerate(days):
        day, open_ = d.dates[t], float(s["open"][t])
        try:
            out = morning.card(d, data.vix, day, open_, data.frozen_before, m)
        except ValueError as err:
            dropped[why(str(err))] += 1
            continue
        today_sd = math.log1p(out["sd"])
        for j, x in enumerate(out["levels"]):                       # +2, +1, -1, -2
            said[row, j] = x["reached"] / x["of"]
            hit[row, j] = s["high"][t] >= x["price"] if x["sd"] > 0 else s["low"][t] <= x["price"]
        for j, x in enumerate(out["closes"]):                       # within 1, within 2
            said[row, 4 + j] = x["inside"] / x["of"]
            hit[row, 4 + j] = abs(math.log(s["close"][t] / open_)) <= x["sd"] * today_sd
        label[row] = SIZES.index(out["size"]["label"])
        width[row] = (s["high"][t] - s["low"][t]) / open_
        i = at_minute.get(day)
        if i is None or "touch" not in out:
            dropped["touch odds: " + why(out.get("touch_error", "the day lacks full 1 minute bars"))] += 1
            continue
        past = np.flatnonzero(learn[:i])
        entries: Counter = Counter()
        for x in out["touch"]:
            name, span = x["horizon"], rs.HORIZONS[x["horizon"]]
            hour, minute = x["at"].split(":")
            start = int(hour) * 60 + int(minute) - 555
            j = rs.TOUCH_TIMES.index(start)
            stop = min(start + span, rs.MINUTES)
            went = (math.log(m.h[i, start:stop].max() / m.o[i, start]), math.log(m.o[i, start] / m.l[i, start:stop].min()))
            for side, count in enumerate((x["up"], x["down"])):
                c = entries[name]
                entries[name] += 1
                box = touch[name]
                box["said"][row, c] = count / x["of"]
                box["hit"][row, c] = went[side] >= x["move"]
                box["rival"][row, c] = float((moves[span][past, j, side] >= x["move"]).mean())
                at_time[name][row, c] = start
    return {"said": said, "hit": hit, "label": label, "width": width, "touch": touch, "touch_at": at_time,
            "dropped": dict(dropped)}


def size_of_day(data: Data, base: dict) -> dict:
    """QLIKE of the frozen 09:15 forecast and of its rivals, for every day."""
    d, rv = data.days, np.maximum(data.shape["rv"], 1e-12)
    m = ds.morning(d, data.shape, np.array([data.vix.get(x, np.nan) for x in d.dates]))
    ratio = rv / base["model"]
    ours = base["model"] * float(ratio[data.frozen & np.isfinite(ratio)].mean())
    out = {"ours": qlike(rv, ours)}
    for name, f in (("India VIX", m["vix"]), ("yesterday", m["yesterday"]), ("last month", m["month"])):
        r = rv / f
        out[name] = qlike(rv, f * ds.past_share_of_mean(r, np.isfinite(r) & data.learnable))
    return out


# ------------------------------------------------------------------ during the day
def during_scores(data: Data, base: dict) -> dict:
    """QLIKE of the update, of keeping the 09:15 number and of the two tougher rivals, times x days."""
    d, var = data.days, base["model"]
    moves = np.diff(np.log(np.column_stack([data.shape["open"], d.c])), axis=1)
    shape = (len(us.TIMES), d.n)
    actual, updated, site_kept, kept = (np.full(shape, np.nan) for _ in range(4))
    for i, k in enumerate(us.TIMES):                                   # as morning.during does it
        rest = np.maximum(np.nansum(moves[:, k:] ** 2, axis=1), 1e-12)
        usable = np.where(data.frozen & data.full, rest, np.nan)
        so_far = np.maximum(np.nansum(moves[:, :k] ** 2, axis=1), 1e-12)
        X = np.column_stack([np.ones(d.n), np.log(so_far), np.log(var), np.log(base["vix"])])
        fit, spread = ds.walk_ols(X, np.log(usable), ds.FIT_VARIANCE)
        updated[i] = us.rescale(np.exp(fit + spread / 2), usable)
        site_kept[i] = us.rescale(var, usable)
        actual[i] = np.where(data.full, rest, np.nan)
    learned = np.where(data.learnable, actual, np.nan)
    for i in range(len(us.TIMES)):
        kept[i] = us.rescale(var, learned[i])
    rivals = us.rivals(d, {"model": var, "actual": learned, "moves": moves, "kept": kept})
    said = {"ours": updated, "keeping 9:15": kept, "Half": rivals["half"], "Best": rivals["best"]}
    return {"loss": {name: qlike(actual, v).T for name, v in said.items()}, "updated": updated, "site_kept": site_kept}


def during_levels(data: Data, days: list[int]) -> dict:
    """Run the site's during the day reading at the five shown times, days x times x the six level events."""
    d, s = data.days, data.shape
    shape = (len(days), len(SHOWN), 6)
    said, hit = np.full(shape, np.nan), np.full(shape, np.nan)
    dropped: Counter = Counter()
    for row, t in enumerate(days):
        if not data.full[t]:
            dropped["short session"] += 1
            continue
        day = d.dates[t]
        minutes = data.day_minutes(day)
        for i, bars in enumerate(SHOWN):
            try:
                out = morning.during(d, data.vix, day, [x for x in minutes if x[0] < 5 * bars], data.frozen_before)
            except ValueError as err:
                dropped[why(str(err))] += 1
                continue
            sd, price = math.log1p(out["sd"]), out["price"]
            high, low = d.h[t, bars:].max(), d.l[t, bars:].min()
            for j, x in enumerate(out["levels"]):
                said[row, i, j] = x["reached"] / x["of"]
                hit[row, i, j] = high >= x["price"] if x["sd"] > 0 else low <= x["price"]
            for j, x in enumerate(out["closes"]):
                said[row, i, 4 + j] = x["inside"] / x["of"]
                hit[row, i, 4 + j] = abs(math.log(s["close"][t] / price)) <= x["sd"] * sd
    return {"said": said, "hit": hit, "dropped": dict(dropped)}


# ------------------------------------------------------------------ the next 15 minutes
def quarter_hour(data: Data, base: dict) -> dict:
    """What the next 15 minutes panel says for every day and time, and what followed. As next15.reading does it."""
    d, k = data.days, int(data.frozen.sum())
    t = nx.table(d, data.vix, morning=base, known_days=data.frozen)
    size = desk.size_inputs(d, base, known_days=data.frozen)
    fit = live._fit(t, size, k)
    beta, spread = fit["line"]
    shape = (d.n, len(nx.TIMES))
    chance = np.full(shape, np.nan)
    ok = np.isfinite(t["X"]).all(axis=2) & np.isfinite(size["X"]).all(axis=2)
    chance[ok] = nx.chance(fit["up"], t["X"][ok])
    variance, sd = np.full(shape, np.nan), np.full(shape, np.nan)
    inside_said = np.full((len(nx.TIMES), len(ds.LEVELS)), np.nan)
    for i in range(len(nx.TIMES)):
        raw, v, ahead = fit["raw"][:, i], size["v"][:k, i], size["ahead"][:k, i]
        said = us.rescale(np.r_[raw, 1.0], np.r_[v, np.nan])          # the last one is the scale for a new day
        z = ahead / np.sqrt(said[:-1])
        scale = ds.past_scale(np.r_[z, np.nan])
        past = scale[:-1] * np.sqrt(said[:-1])
        counted = np.isfinite(past) & np.isfinite(ahead)
        for j, n in enumerate(ds.LEVELS):
            inside_said[i, j] = (np.abs(ahead[counted]) <= n * past[counted]).mean()
        rows = ok[:, i]
        variance[rows, i] = np.exp(size["X"][rows, i] @ beta + spread / 2) * said[-1]
        sd[:, i] = scale[-1] * np.sqrt(variance[:, i])
    walked = nx.walk(t["X"][:k], t["y"]["up"][:k])
    ab = cal.fit_rescale(walked.ravel(), t["y"]["up"][:k].ravel())

    # The rivals, learning day by day from the days before the lock and the scored ones.
    theirs = desk.size_inputs(d, base, known_days=data.learnable)
    theirs["v"] = np.where(data.learnable[:, None], theirs["v"], np.nan)
    rival = {"recent move": desk.lean(theirs, "recent"), "today's move": desk.lean(theirs, "today")}
    usual_up = nx.table(d, data.vix, morning=base, known_days=data.learnable)["base"]["up"]
    return {"chance": chance, "rescaled": cal.rescale(chance, ab), "ab": ab, "y": t["y"]["up"],
            "usual_up": usual_up, "variance": variance, "sd": sd, "v": size["v"], "ahead": size["ahead"],
            "inside_said": inside_said, "rivals": rival}


# ------------------------------------------------------------------ marks
def mark(got: dict, rows: np.ndarray) -> dict:
    """Every pass mark over the scored days picked by `rows` (a mask over the scored days)."""
    days = got["days"][rows]
    m, day_loss, during, q = got["morning"], got["size"], got["during"], got["quarter"]
    out: dict = {}

    levels = {name: level(m["said"][rows, j], m["hit"][rows, j], BREAKS[j]) for j, name in enumerate(LEVEL_NAMES)}
    out["9:15 levels"] = {"each": levels, "passes": all_pass(*levels.values())}

    rivals = {name: beats(day_loss[name][days] - day_loss["ours"][days], 0.05)
              for name in ("India VIX", "yesterday", "last month")}
    out["9:15 size of day"] = {"against": rivals, "passes": all_pass(*rivals.values())}

    width, label = m["width"][rows], m["label"][rows]
    by = {name: {"days": int((label == i).sum()),
                 "median_range": float(np.median(width[label == i])) if (label == i).any() else math.nan}
          for i, name in enumerate(SIZES)}
    enough = all(x["days"] >= 10 for x in by.values())
    r = [by[name]["median_range"] for name in SIZES]
    out["calm, normal, wild"] = {"each": by, "passes": bool(r[0] < r[1] < r[2]) if enough else None}

    loss = during["loss"]
    keep = beats(loss["keeping 9:15"][days] - loss["ours"][days], 0.05, halves=True)
    said, hit = got["during_levels"]["said"][rows], got["during_levels"]["hit"][rows]
    levels = {name: level(said[..., j], hit[..., j], BREAKS[j]) for j, name in enumerate(LEVEL_NAMES)}
    out["during the day"] = {
        "against keeping 9:15": keep, "levels": levels, "passes": all_pass(keep, *levels.values()),
        "shown, not marked": {name: beats(loss[name][days] - loss["ours"][days], 0.05) for name in ("Half", "Best")}}

    v, mine = q["v"][days], q["variance"][days]
    rivals = {}
    for name, f in q["rivals"].items():
        rivals[name] = beats(qlike(v, f[days]) - qlike(v, mine), 0.01)
    ahead, sd = np.abs(q["ahead"][days]), q["sd"][days]
    inside = {}
    for j, n in enumerate(ds.LEVELS):
        at = np.isfinite(sd) & np.isfinite(ahead)
        stated = np.broadcast_to(q["inside_said"][:, j], sd.shape)
        inside[f"ends within {n} SD"] = level(np.where(at, stated, np.nan), np.where(at, ahead <= n * sd, np.nan))
    out["15 min size"] = {"against": rivals, "inside": inside, "passes": all_pass(*rivals.values(), *inside.values())}

    p, y, usual, new = (q[k][days] for k in ("chance", "y", "usual_up", "rescaled"))
    at = np.isfinite(p) & np.isfinite(y) & np.isfinite(usual)
    up = beats(np.where(at, (usual - y) ** 2 - (p - y) ** 2, np.nan), 0.025, halves=True)
    out["15 min up chance"] = up
    better = beats(np.where(at, (p - y) ** 2 - (new - y) ** 2, np.nan), 0.05)
    out["15 min up, rescaled"] = {"against the current one": better, "replaces it": better["passes"] is True}

    spans = list(m["touch"])
    found = {}
    for name in spans:
        box = {k: v[rows] for k, v in m["touch"][name].items()}
        g = beats((box["rival"] - box["hit"]) ** 2 - (box["said"] - box["hit"]) ** 2, 0.05)
        said = cal.report(box["said"], box["hit"])
        off = max((abs(b["said"] - b["happened"]) for b in said.get("table", []) if b["count"] >= 100), default=None)
        found[name] = {"against": g, "worst band off by": off}
    corrected = holm([found[n]["against"].get("luck", 1.0) for n in spans])
    for name, p_holm in zip(spans, corrected):
        x = found[name]
        x["luck after both spans"] = p_holm
        x["passes"] = None if x["against"]["passes"] is None or x["worst band off by"] is None else bool(
            x["against"]["gain"] > 0 and p_holm < 0.05 and x["worst band off by"] <= 0.05 + 1e-12)
    out["touch odds"] = found
    return out


def calibrations(got: dict, rows: np.ndarray) -> dict:
    """Shown, not marked: how the two probability forecasts sit against what happened."""
    days = got["days"][rows]
    q, m = got["quarter"], got["morning"]
    p, y, new = (q[k][days] for k in ("chance", "y", "rescaled"))
    y = np.where(np.isfinite(p), y, np.nan)
    hour = np.array([int(us.clock(k).split(":")[0]) for k in nx.TIMES])
    label = m["label"][rows]
    out = {"15 min up": cal.report(p, y), "15 min up, rescaled": cal.report(new, y),
           "15 min up by hour": {f"{h}:00": cal.report(p[:, hour == h], y[:, hour == h]) for h in np.unique(hour)},
           "15 min up by day size": {name: cal.report(p[label == i], y[label == i]) for i, name in enumerate(SIZES)}}
    for name, box in m["touch"].items():
        said, hit, at = box["said"][rows], box["hit"][rows], m["touch_at"][name][rows]
        out[f"touch odds {name}"] = cal.report(said, hit)
        out[f"touch odds {name} by day size"] = {n: cal.report(said[label == i], hit[label == i])
                                                for i, n in enumerate(SIZES)}
        out[f"touch odds {name} by time"] = {us.clock(start // 5): cal.report(said[at == start], hit[at == start])
                                            for start in rs.TOUCH_TIMES}
    return out


def gather(data: Data) -> dict:
    days = np.flatnonzero(data.scored)
    if not len(days):
        raise ValueError("No scored days are stored.")
    base = base_fit(data)
    morning_ = morning_cards(data, list(days))
    print("9:15 cards done", flush=True)
    during = during_scores(data, base)
    print("during the day scores done", flush=True)
    levels = during_levels(data, list(days))
    print("during the day levels done", flush=True)
    return {"days": days, "base": base, "morning": morning_, "size": size_of_day(data, base), "during": during,
            "during_levels": levels, "quarter": quarter_hour(data, base)}


def check(data: Data) -> dict:
    got = gather(data)
    days = got["days"]
    dates = [data.days.dates[i] for i in days]
    everyone = np.ones(len(days), bool)
    out = {"first_day": dates[0].isoformat(), "last_day": dates[-1].isoformat(), "scored_days": len(days),
           "frozen_before": data.frozen_before.isoformat(), "rescaling": {"a": got["quarter"]["ab"][0],
                                                                        "b": got["quarter"]["ab"][1]},
           "dropped": {"9:15 card": got["morning"]["dropped"], "during the day": got["during_levels"]["dropped"]},
           "verdict": mark(got, everyone), "periods": {}}
    for name, first, last in PERIODS:
        rows = np.array([first <= x <= last for x in dates])
        if rows.any():
            out["periods"][name] = {"days": int(rows.sum()), "marks": mark(got, rows)}
    out["calibration"] = calibrations(got, everyone)
    return clean(out)


# ------------------------------------------------------------------ data
def read(lake: Lake, today: date) -> Data:
    start = datetime.fromisoformat(ds.START)
    end = datetime.combine(today, datetime.min.time(), timezone.utc)          # before today's 09:15
    get = lambda symbol: lake.read_bars("nse", symbol, "1m", start.isoformat(), end.isoformat(), hours=ds.HOURS)
    v = get("INDIAVIX")
    vix = {x: float(c) for x, c in zip(v["session_date"].to_pylist(), v["close"].to_pylist()) if c and c > 0}
    return Data(get("NIFTY"), vix)


def coverage(data: Data) -> dict:
    """How many days are stored and how many are usable, by month. Counts only."""
    d = data.days
    month = lambda x: f"{x.year}-{x.month:02d}"
    sessions = Counter(month(x) for x in data._bars["session_date"].unique().to_pylist() if x >= data.first)
    usable = Counter(month(x) for x in d.dates if x >= data.first)
    full = Counter(month(x) for x, ok in zip(d.dates, data.full) if ok and x >= data.first)
    minutes = Counter(month(x) for x in data.minutes.dates if x >= data.first)
    weekdays = np.busday_count(data.first.isoformat(), (d.dates[-1] + timedelta(days=1)).isoformat())
    return {"last_stored": d.dates[-1].isoformat(), "weekdays": int(weekdays), "sessions": sum(sessions.values()),
            "with_70_of_75_bars": sum(usable.values()), "with_all_75": sum(full.values()),
            "with_350_minutes": sum(minutes.values()),
            "without_vix": sum(x not in data.vix for x in d.dates if x >= data.first),
            "by_month": {k: [sessions[k], usable[k], full[k]] for k in sorted(sessions)}}


if __name__ == "__main__":
    data = read(Lake.from_env(), datetime.now(timezone.utc).date())
    counts = coverage(data)
    print("COVERAGE", json.dumps(counts), flush=True)
    if "--coverage" not in sys.argv:
        result = check(data)
        with open(sys.argv[1], "w") as f:
            json.dump(result, f, allow_nan=False)
        print("RESULT", json.dumps(result, separators=(",", ":"), allow_nan=False), flush=True)
