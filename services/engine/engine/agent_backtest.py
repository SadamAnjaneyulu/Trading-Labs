"""Fixed, tested intraday backtests for the research agent, so the model fills in parameters instead of writing
the trade and metric code itself.

Prices at a time T (India time): entry is the open of the 1 minute bar stamped T, exit is the close of the bar
stamped one minute before T. Both are the price at T, and a 15:30 exit uses the close of the 15:29 bar, the last
bar of the session. Options use the nearest expiry on or after the day (an expiry day uses its own). The strike is
picked at entry: the listed strike closest to the index open of that minute, then `strike_offset` listed strikes
up (+) or down (-). Each trade is one unit, metrics come from engine.trade_metrics.

Option trades carry the desk's costs unless a flat cost_points is given (0 for none): 1 point of slippage on each
of the two orders and the published charges (engine.option_orb.charges), today's rates on every year, with the
flat brokerage spread over today's lot (apps/web/src/lib/baseCosts.ts). Index trades carry only cost_points.
"""
from __future__ import annotations

import bisect
import io
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

import pandas as pd
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from .option_orb import charges
from .trade_metrics import metrics

MAX_EXPIRIES = 400
SLIPPAGE_POINTS = 1.0
LOT = {"NIFTY": 65, "BANKNIFTY": 30, "SENSEX": 20}
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


class BacktestError(ValueError):
    pass


def ist_minute(hhmm: str) -> int:
    """Minutes after 00:00 UTC of an India time such as 12:30."""
    try:
        h, m = (int(x) for x in hhmm.strip().split(":"))
    except ValueError:
        raise BacktestError(f"{hhmm!r} is not a time like 12:30") from None
    if not (0 <= h < 24 and 0 <= m < 60):
        raise BacktestError(f"{hhmm!r} is not a time like 12:30")
    return h * 60 + m - 330


def label(minute_utc: int) -> str:
    m = minute_utc + 330
    return f"{m // 60:02d}:{m % 60:02d}"


def windows(first: str, last: str, step: int) -> list[tuple[int, int]]:
    a, b = ist_minute(first), ist_minute(last)
    if step <= 0 or b <= a:
        raise BacktestError("last must be after first, and step above 0")
    out, t = [], a
    while t + step <= b:
        out.append((t, t + step))
        t += step
    return out


def _weekday_filter(weekdays: list[str] | None) -> set[int] | None:
    if not weekdays:
        return None
    want = set()
    for w in weekdays:
        hit = [i for i, n in enumerate(WEEKDAYS) if n.lower().startswith(w.strip().lower()[:3])]
        if not hit:
            raise BacktestError(f"{w!r} is not a weekday")
        want.add(hit[0])
    return want


def _index(lake, market, underlying, start, end):
    bars = lake.read_bars(market, underlying, "1m", start, f"{end}T23:59:00+00:00", hours="09:15-15:30 Asia/Kolkata"
                          if market in ("nse", "bse") else None)
    if bars.num_rows == 0:
        raise BacktestError(f"No {market} {underlying} 1m bars between {start} and {end}.")
    df = bars.select(["ts", "open", "close"]).to_pandas()
    df["day"] = df["ts"].dt.date
    df["min"] = df["ts"].dt.hour * 60 + df["ts"].dt.minute
    return df


def index_trades(lake, market, underlying, start, end, wins, side, weekdays=None, cost_points=None):
    df = _index(lake, market, underlying, start, end)
    sessions = sorted(df["day"].unique())
    keep = _weekday_filter(weekdays)
    op = {(r.day, r.min): r.open for r in df.itertuples()}
    cl = {(r.day, r.min): r.close for r in df.itertuples()}
    rows, missing = [], 0
    for d in sessions:
        if keep is not None and d.weekday() not in keep:
            continue
        for en, ex in wins:
            a, b = op.get((d, en)), cl.get((d, ex - 1))
            if a is None or b is None:
                missing += 1
                continue
            gross = b - a if side == "buy" else a - b
            rows.append({"day": d, "window": f"{label(en)}-{label(ex)}", "right": "index", "entry": a, "exit": b,
                         "gross_points": gross, "pnl_points": gross - (cost_points or 0.0), "base": a})
    return pd.DataFrame(rows), sessions, missing


def option_trades(lake, market, underlying, start, end, wins, rights, side, weekdays=None, strike_offset=0,
                  cost_points=None, lot=None):
    lot = lot or LOT.get(underlying)
    if cost_points is None and not lot:
        raise BacktestError(f"No lot size is stored for {underlying}, so its brokerage cannot be worked out. "
                            "Ask the user for the lot size (lot_size) or a flat cost a trade (cost_points).")
    df = _index(lake, market, underlying, start, end)
    sessions = sorted(df["day"].unique())
    keep = _weekday_filter(weekdays)
    days = [d for d in sessions if keep is None or d.weekday() in keep]
    spot = {(r.day, r.min): float(r.open) for r in df.itertuples()}
    under = f"options/market={market}/underlying={underlying}/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0]) for k, _ in lake.store.list(under) if k.startswith(prefix))
    if not expiries:
        raise BacktestError(f"No {underlying} option prices are stored.")
    by_exp: dict[date, list[date]] = {}
    for d in days:
        i = bisect.bisect_left(expiries, d)
        if i < len(expiries):
            by_exp.setdefault(expiries[i], []).append(d)
    if len(by_exp) > MAX_EXPIRIES:
        raise BacktestError(f"That needs {len(by_exp)} expiry files, more than {MAX_EXPIRIES}. Use a shorter range.")
    mins = sorted({m for en, ex in wins for m in (en, ex - 1)})

    def one(e: date):
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        if raw is None:
            return [], len(by_exp[e]) * len(wins) * len(rights)
        tab = pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "close"])
        del raw
        secs = pc.cast(pc.cast(tab["ts"], pa.timestamp("s", tz="UTC")), pa.int64())
        want = pa.array([int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp()) + m * 60
                         for d in by_exp[e] for m in mins], pa.int64())
        t = tab.filter(pc.is_in(secs, value_set=want)).to_pandas()
        del tab
        t["day"] = t["ts"].dt.date
        t["min"] = t["ts"].dt.hour * 60 + t["ts"].dt.minute
        bar = {(r.day, r.min, float(r.strike), r.right): (float(r.open), float(r.close)) for r in t.itertuples()}
        listed: dict[tuple, list[float]] = {}
        for (d, m, k, rt) in bar:
            listed.setdefault((d, m, rt), []).append(k)
        out, miss = [], 0
        for d in by_exp[e]:
            for en, ex in wins:
                s = spot.get((d, en))
                for rt in rights:
                    ks = sorted(listed.get((d, en, rt), []))
                    if s is None or not ks:
                        miss += 1
                        continue
                    i = min(range(len(ks)), key=lambda j: (abs(ks[j] - s), ks[j]))
                    j = i + strike_offset
                    if not 0 <= j < len(ks):
                        miss += 1
                        continue
                    k = ks[j]
                    a, b = bar.get((d, en, k, rt)), bar.get((d, ex - 1, k, rt))
                    if a is None or b is None:
                        miss += 1
                        continue
                    gross = b[1] - a[0] if side == "buy" else a[0] - b[1]
                    if cost_points is None:
                        bought, sold = (a[0], b[1]) if side == "buy" else (b[1], a[0])
                        bought, sold = bought + SLIPPAGE_POINTS, max(sold - SLIPPAGE_POINTS, 0.0)
                        pnl = sold - bought - charges(bought, sold, lot)
                    else:
                        pnl = gross - cost_points
                    out.append({"day": d, "window": f"{label(en)}-{label(ex)}", "right": rt, "expiry": e,
                                "days_to_expiry": (e - d).days, "strike": k, "index_at_entry": s, "entry": a[0],
                                "exit": b[1], "gross_points": gross, "pnl_points": pnl, "base": s})
        return out, miss

    rows, missing = [], 0
    with ThreadPoolExecutor(6) as pool:
        for part, miss in pool.map(one, sorted(by_exp)):
            rows.extend(part)
            missing += miss
    missing += sum(len(wins) * len(rights) for d in days if bisect.bisect_left(expiries, d) >= len(expiries))
    return pd.DataFrame(rows), sessions, missing


def table(trades: pd.DataFrame, sessions: list, by: list[str], capital: float | None = None,
          lot_size: float | None = None) -> pd.DataFrame:
    """The metrics for every group of `by` (window, right, year or weekday). Sessions of a year group are that
    year's; of a weekday group, that weekday's."""
    t = trades.copy()
    if capital and lot_size:
        t["base"] = capital / lot_size
    t["year"] = pd.to_datetime(t["day"]).dt.year if len(t) else []
    t["weekday"] = [WEEKDAYS[d.weekday()] for d in t["day"]] if len(t) else []
    rows = []
    groups = t.groupby(by, sort=False) if by and len(t) else [((), t)]
    for key, g in groups:
        key = key if isinstance(key, tuple) else (key,)
        ss = sessions
        if "year" in by:
            y = key[by.index("year")]
            ss = [d for d in ss if d.year == y]
        if "weekday" in by:
            w = key[by.index("weekday")]
            ss = [d for d in ss if WEEKDAYS[d.weekday()] == w]
        rows.append(dict(zip(by, key)) | metrics(g, ss))
    out = pd.DataFrame(rows)
    if "window" in by and len(out):
        out = out.sort_values([b for b in by if b in ("right", "window")], kind="stable")
    if "weekday" in by and len(out):
        out = out.sort_values("weekday", key=lambda s: s.map(WEEKDAYS.index), kind="stable")
    return out.reset_index(drop=True)


COLUMNS = [("total_trades", "Trades", "{:,.0f}"), ("win_rate", "Win rate", "{:.2f}%"),
           ("profit_factor", "Profit factor", "{:.2f}"), ("sharpe", "Sharpe", "{:.2f}"),
           ("return_pct", "Return", "{:.2f}%"), ("max_drawdown_pct", "Max drawdown", "{:.2f}%"),
           ("trades_per_day", "Trades per day", "{:.3f}")]
GROSS = ("return_before_costs_pct", "Return before costs", "{:.2f}%")


def markdown(tab: pd.DataFrame, by: list[str], costs: bool = False) -> str:
    cols = COLUMNS + ([GROSS] if costs else [])
    head = [b.capitalize() for b in by] + [c[1] for c in cols]
    lines = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    for r in tab.to_dict("records"):
        cells = [str(r[b]) for b in by]
        for k, _, f in cols:
            v = r.get(k)
            cells.append("none" if v is None or (isinstance(v, float) and v != v) else f.format(v))
        lines.append("| " + " | ".join(cells) + " |")
    return "\n".join(lines)
