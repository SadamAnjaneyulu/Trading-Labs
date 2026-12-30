"""The four hypotheses from the bias test's summary (docs/BIAS_SWEEP.md, "What all the rows say"), on the choosing days.

Days     India to 17 November 2024, ES and NQ to 25 June 2025. Nothing later is read.
H1       NIFTY, BANKNIFTY, SENSEX: sell the ATM call and put, start every 15 minutes from 09:30 to 13:30, hold 90,
         120, 180 or 240 minutes (out by 15:30), all weekdays.
H2       the H1 rows on expiry day only (0 sessions to the expiry), against the same rows on the other days.
H3       expiry day only, start 14:00, 14:30 or 15:00, out at 15:15 or 15:25, 3 points slippage an order.
H4       ES and NQ, buy and sell, hold 15, 30 or 60 minutes, start every hour from 09:30 to 15:00 New York time, only on
         days when the opening gap against the last close, or the day before's high-low range, is in the biggest
         third of the days before it (at least 60 days of history are needed first).
Checks   a row survives (H1 to H3) when its Sharpe beats the luck bar of its hypothesis and market, and it still makes
         money in and out 1 minute later, with 3 points slippage an order (H3: 3 points is the base), and without its
         5 best days. H4: the average gross move a trade is at least 3 times the average cost, on those days, and
         still so entering 1 minute later.
Luck     the 95th percentile, over 1,000 resamples of the days, of the best Sharpe among the hypothesis's rows with
         the average taken out (engine.bias_oos.luck_bar), for each hypothesis and market.
Costs    as the sweep: 1 point slippage an order and published charges (India); engine.window_study's (US).
Run: python -m engine.bias_hyp OUTPUT_DIR
"""
from __future__ import annotations

import json
import os
import sys
import warnings

import numpy as np
import pandas as pd

from . import bias_oos as oos
from . import bias_sweep as bias
from . import window_study as ws
from .lake import Lake
from .option_orb import SESSION_MINUTES

OPEN_IN = 9 * 60 + 15
STRATEGY = "Sell ATM call and put"
H1_HOLDS, H1_STARTS = (90, 120, 180, 240), range(15, 256, 15)          # minutes after 09:15: 09:30 to 13:30
H3_STARTS, H3_OUT = (285, 315, 345), (360, 370)                        # 14:00, 14:30, 15:00; out at 15:15, 15:25
H4_HOLDS, H4_STARTS = (15, 30, 60), range(0, 331, 60)                  # minutes after 09:30: 09:30 to 15:00
LATE, SLIP_HARD = 1, 3.0
MIN_HISTORY, TOP, BEST_DAYS, NEED = 60, 2 / 3, 5, 3.0


def h1_wins() -> list[tuple[int, int]]:
    return [(n, a) for a in H1_STARTS for n in H1_HOLDS if a + n <= SESSION_MINUTES]


def h3_wins() -> list[tuple[int, int]]:
    return [(out - a, a) for a in H3_STARTS for out in H3_OUT]


def h4_wins() -> list[tuple[int, int]]:
    return [(n, a) for a in H4_STARTS for n in H4_HOLDS if a + n <= ws.US_CLOSE - ws.US_OPEN]


def keys(part: dict, shift: int, opens: int) -> dict:
    """(strategy, minutes, start in minutes after the open before the shift) -> column."""
    return {(c[1], c[2], ws.minute_of(c[3][:5]) - opens - shift): j for j, c in enumerate(part["cells"])}


def ret(part: dict, cols: list[int], mask: np.ndarray) -> np.ndarray:
    """Net result in % of the level, on the masked days only (NaN elsewhere and where there was no trade)."""
    with np.errstate(invalid="ignore"):
        r = part["net"][:, cols] / part["base"][:, cols] * 100
    return np.where(mask[:, None], r, np.nan)


def total(part: dict | None, cols: list, mask: np.ndarray) -> np.ndarray:
    """Total return in %, NaN for a column the variant lacks. cols holds None for those."""
    out = np.full(len(cols), np.nan)
    if part is None:
        return out
    have = [i for i, c in enumerate(cols) if c is not None]
    if have:
        out[have] = bias.grid_metrics(ret(part, [cols[i] for i in have], mask))["return"]
    return out


def judge(hyp: str, parts: dict, wins: set, mask: np.ndarray, opens: int, draws: int) -> tuple[pd.DataFrame, float | None]:
    """The rows of one hypothesis in one market. parts: base, late, hard (3 points slippage) as bias.india returns."""
    base = parts["base"]
    k0 = keys(base, 0, opens)
    pick = sorted(((s, n, a) for (s, n, a) in k0 if s == STRATEGY and (n, a) in wins), key=lambda k: (k[2], k[1]))
    cols = [k0[k] for k in pick]
    x = ret(base, cols, mask)
    m = bias.grid_metrics(x)
    bar = oos.luck_bar(np.nan_to_num(x), draws)
    others = {}
    for name, shift in (("late", LATE), ("hard", 0)):
        p = parts.get(name)
        kk = keys(p, shift, opens) if p is not None else {}
        others[name] = total(p, [kk.get(k) for k in pick], mask)
    gone = np.sort(np.nan_to_num(x), axis=0)[-BEST_DAYS:].sum(0)
    with np.errstate(invalid="ignore"):
        gross = np.where(mask[:, None], base["gross"][:, cols] / base["base"][:, cols] * 1e4, np.nan)
        net_bp = np.where(mask[:, None], base["net"][:, cols] / base["base"][:, cols] * 1e4, np.nan)
    t = pd.DataFrame({
        "hypothesis": hyp, "symbol": base["symbol"], "minutes": [k[1] for k in pick],
        "window": [bias.label(k[2], k[1], opens) for k in pick], "trades": m["trades"], "win": m["win"], "pf": m["pf"],
        "sharpe": m["sharpe"], "return": m["return"], "max_dd": m["max_dd"], "trades_per_day": m["trades_per_day"],
        "gross_bp": np.nanmean(gross, 0), "net_bp": np.nanmean(net_bp, 0),
        "late_return": others["late"], "hard_slip_return": others["hard"], "return_without_best_5": m["return"] - gone})
    with np.errstate(invalid="ignore"):
        t["beats_luck"] = (t["sharpe"] > bar) if bar is not None else False
        t["survives"] = (t["beats_luck"] & (t["late_return"] > 0) & (t["hard_slip_return"] > 0)
                         & (t["return_without_best_5"] > 0))
    return t, bar


# ------------------------------------------------------------------ US days
def us_days(bars: pd.DataFrame, sessions: list) -> np.ndarray:
    """mask[session]: the opening gap or the day before's range is in the top third of the days before it."""
    t = pd.to_datetime(bars["ts"], utc=True).dt.tz_convert("America/New_York")
    d = bars.assign(day=t.dt.date).sort_values("ts").groupby("day")
    daily = pd.DataFrame({"open": d["open"].first(), "close": d["close"].last(), "high": d["high"].max(),
                          "low": d["low"].min()})
    gap = (daily["open"] / daily["close"].shift(1) - 1).abs().to_numpy() * 100            # known at the open
    span = ((daily["high"] - daily["low"]) / daily["close"]).to_numpy() * 100
    before = np.r_[np.nan, span[:-1]]                                                      # the day before's range
    on = np.zeros(len(daily), bool)
    for i in range(len(daily)):
        for today, history in ((gap[i], gap[:i]), (before[i], span[:i])):
            h = history[np.isfinite(history)]
            if len(h) >= MIN_HISTORY and np.isfinite(today) and today > np.quantile(h, TOP):
                on[i] = True
    flag = pd.Series(on, index=daily.index)
    return np.array([bool(flag.get(s, False)) for s in sessions])


def judge_us(parts: dict, mask: np.ndarray, draws: int) -> tuple[pd.DataFrame, float | None]:
    """Every ES or NQ row on the flagged days: the gross move a trade against its cost, and the luck bar."""
    base = parts["base"]
    k0 = keys(base, 0, ws.US_OPEN)
    pick = sorted(k0, key=lambda k: (k[0], k[2], k[1]))
    cols = [k0[k] for k in pick]
    x = ret(base, cols, mask)
    m = bias.grid_metrics(x)
    bar = oos.luck_bar(np.nan_to_num(x), draws)

    def move(part, cs):
        on = mask[:, None] & np.isfinite(part["net"][:, cs])
        g = np.where(on, part["gross"][:, cs], np.nan)
        c = np.where(on, part["gross"][:, cs] - part["net"][:, cs], np.nan)
        return np.nanmean(g, 0), np.nanmean(c, 0)

    gross, cost = move(base, cols)
    all_days = np.nanmean(base["gross"][:, cols], 0)
    kk = keys(parts["late"], LATE, ws.US_OPEN)
    lc = [kk.get(k) for k in pick]
    late = np.full(len(pick), np.nan)
    have = [i for i, c in enumerate(lc) if c is not None]
    if have:
        g2, c2 = move(parts["late"], [lc[i] for i in have])
        with np.errstate(invalid="ignore", divide="ignore"):
            late[have] = g2 / c2
    with np.errstate(invalid="ignore", divide="ignore"):
        ratio = gross / cost
    t = pd.DataFrame({
        "hypothesis": "H4 flagged days", "symbol": base["symbol"], "strategy": [k[0] for k in pick], "minutes": [k[1] for k in pick],
        "window": [bias.label(k[2], k[1], ws.US_OPEN) for k in pick], "days": int(mask.sum()), "trades": m["trades"],
        "sharpe": m["sharpe"], "return": m["return"], "gross_points": gross, "cost_points": cost,
        "gross_over_cost": ratio, "gross_points_all_days": all_days, "late_gross_over_cost": late})
    t["beats_luck"] = (t["sharpe"] > bar) if bar is not None else False
    t["survives"] = (t["gross_over_cost"] >= NEED) & (t["late_gross_over_cost"] >= NEED)
    return t, bar


# ------------------------------------------------------------------ report
def summary(t: pd.DataFrame, bar: float | None, label: str) -> dict:
    s = t["sharpe"].dropna()
    out = {"group": label, "rows": int(len(t)), "median_sharpe": None if s.empty else round(float(s.median()), 2),
           "best_sharpe": None if s.empty else round(float(s.max()), 2),
           "luck_bar": None if bar is None else round(bar, 2), "beat_luck": int(t["beats_luck"].sum()),
           "survive": int(t["survives"].sum())}
    if "gross_points_all_days" in t:
        out["gross_above_all_days"] = int((t["gross_points"] > t["gross_points_all_days"]).sum())
    for k in ("gross_bp", "net_bp", "gross_over_cost"):
        if k in t:
            out["mean_" + k] = None if t[k].dropna().empty else round(float(t[k].mean()), 2)
    return out


def lines(table: pd.DataFrame, top: int = 8) -> str:
    num = lambda v: "" if pd.isna(v) else f"{v:.2f}"
    out = []
    for (hyp, symbol), g in table.groupby(["hypothesis", "symbol"], sort=False):
        for d in g.sort_values("sharpe", ascending=False).head(top).to_dict("records"):
            extra = (f"{d.get('strategy', '')}|{num(d['gross_points'])}|{num(d['cost_points'])}|{num(d['gross_over_cost'])}|"
                     f"{num(d['late_gross_over_cost'])}|{num(d['gross_points_all_days'])}" if hyp.startswith("H4") else
                     f"{num(d['gross_bp'])}|{num(d['net_bp'])}|{num(d['late_return'])}|{num(d['hard_slip_return'])}|"
                     f"{num(d['return_without_best_5'])}")
            out.append(f"t|{hyp}|{symbol}|{d['minutes']}|{d['window']}|{d['trades']:.0f}|{num(d['sharpe'])}|"
                       f"{num(d['return'])}|{int(d['beats_luck'])}|{int(d['survives'])}|{extra}")
    return "\n".join(out)


def india_parts(lake: Lake, symbol: str, wins: list) -> dict:
    """base, late (in and out 1 minute later), hard (3 points slippage) and hard_late, at the choosing days' end."""
    out = {}
    for name, slip, shift in (("base", 1.0, 0), ("late", 1.0, LATE), ("hard", SLIP_HARD, 0), ("hard_late", SLIP_HARD, LATE)):
        bias.SLIP = slip
        out[name] = bias.india(lake, symbol, wins=[(n, a + shift) for n, a in wins if a + shift + n <= SESSION_MINUTES])
        print(f"  {symbol} {name} priced: {out[name]['coverage']['second_pricing_differences']} second pricing "
              "differences", flush=True)
    bias.SLIP = 1.0
    return out


def main(out_dir: str, draws: int = oos.DRAWS) -> None:
    warnings.simplefilter("ignore", RuntimeWarning)             # a column with no trade has no mean
    lake = Lake.from_env()
    os.makedirs(out_dir, exist_ok=True)
    tables, found = [], []
    w1, w3 = h1_wins(), h3_wins()
    for symbol in bias.INDIA:
        p = india_parts(lake, symbol, w1 + w3)
        expiry = p["base"]["to_expiry"] == 0
        other = p["base"]["to_expiry"] > 0
        every = np.ones(len(expiry), bool)
        a = {"base": p["base"], "late": p["late"], "hard": p["hard"]}
        b = {"base": p["hard"], "late": p["hard_late"], "hard": p["hard"]}        # H3: 3 points is the base
        for hyp, parts, wins, mask in (("H1 all days", a, set(w1), every), ("H2 expiry days", a, set(w1), expiry),
                                       ("H2 other days", a, set(w1), other), ("H3 expiry days", b, set(w3), expiry)):
            t, bar = judge(hyp, parts, wins, mask, OPEN_IN, draws)
            found.append({"symbol": symbol, "days_in_set": int(mask.sum())} | summary(t, bar, hyp))
            tables.append(t)
            print(json.dumps(found[-1]), flush=True)
    for symbol in bias.US:
        wins = h4_wins()
        base = bias.us(lake, symbol, wins=wins)
        late = bias.us(lake, symbol, wins=[(n, a + LATE) for n, a in wins if a + LATE + n <= ws.US_CLOSE - ws.US_OPEN])
        bars = lake.read_bars("cme", f"{symbol}_RAW", "1m", bias.US_START.isoformat(),
                              (bias.US_END + pd.Timedelta(days=1)).isoformat(),
                              hours="09:30-16:00 America/New_York").select(["ts", "open", "high", "low", "close"]).to_pandas()
        mask = us_days(bars, base["sessions"])
        t, bar = judge_us({"base": base, "late": late}, mask, draws)
        found.append({"symbol": symbol, "days_in_set": int(mask.sum())} | summary(t, bar, "H4 flagged days"))
        tables.append(t)
        print(json.dumps(found[-1]), flush=True)
    table = pd.concat(tables, ignore_index=True)
    table.to_csv(os.path.join(out_dir, "bias_hypotheses.csv"), index=False, float_format="%.4f")
    with open(os.path.join(out_dir, "bias_hypotheses_summary.json"), "w") as f:
        json.dump(found, f, indent=1)
    for f in found:
        print("SUMMARY " + json.dumps(f))
    print("t|hyp|symbol|min|window|trades|sharpe|return|beats_luck|survives|extra...")
    print(lines(table))


if __name__ == "__main__":
    main(sys.argv[1])
