"""Sell the at the money Nifty put at one time of day and buy it back later, on chosen weekdays.

One idea, one set of rules, one try. Every choice is a field of Rule and is echoed with the result.

Days      Nifty sessions from `start` to `end` that fall on `weekdays`. A holiday is not moved to another day.
Strike    The multiple of `strike_step` nearest the index open of the entry minute. No other strike is used
          instead: without a price for that put the day is skipped and listed.
Expiry    The nearest stored expiry on or after the day, at most 7 days out. On an expiry day, expiry_day
          "same" trades the expiring put, "next" the following week's.
Fills     The put's open of the entry minute is sold and its open of the exit minute is bought back, each up to
          2 minutes late, with slippage_points against you on both. Else the day is skipped and listed.
Stop      stop_pct None: none. Else the put is bought back at the next minute's open once a minute's high is
          stop_pct percent above the premium sold.
Costs     Zerodha's published option charges read 23 December 2026, as option_orb uses, on every year.
Money     `units` of Nifty a trade on a fixed `capital`, no compounding.

Days from `held_back_from` are not read unless read_held_back is true.
Run: python -m engine.put_window_study OUTPUT_DIR [--held-back]
"""
from __future__ import annotations

import csv
import io
import json
import os
import sys
from dataclasses import asdict, dataclass
from datetime import date, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from .lake import Lake
from .metrics import compute_metrics
from .option_orb import EPOCH, HOURS, LATE_FILL, SESSION_MINUTES, _day_minute, charges, index_days
from .trades import Trade

WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri")
SEVEN = ("total_trades", "win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct", "trades_per_day")


@dataclass(frozen=True)
class Rule:
    start: str = "2020-01-01"
    end: str = "2024-12-31"
    weekdays: tuple[str, ...] = ("Tue", "Thu", "Fri")
    entry: str = "12:30"
    exit: str = "13:30"
    strike_step: float = 50.0
    expiry_day: str = "same"             # same | next
    stop_pct: float | None = None
    slippage_points: float = 1.0
    units: float = 65.0
    capital: float = 200_000.0
    held_back_from: str = "2024-11-18"
    read_held_back: bool = False

    def last_day(self) -> date:
        end = date.fromisoformat(self.end)
        return end if self.read_held_back else min(end, date.fromisoformat(self.held_back_from) - timedelta(days=1))


def minute_of(clock: str) -> int:
    """Minutes after 09:15 of an HH:MM time in India."""
    h, m = clock.split(":")
    at = int(h) * 60 + int(m) - (9 * 60 + 15)
    if not 0 <= at < SESSION_MINUTES:
        raise ValueError(f"{clock} is outside 09:15 to 15:30")
    return at


def put_chain(t: pa.Table) -> dict[int, dict[float, tuple[np.ndarray, np.ndarray, np.ndarray]]]:
    """One expiry's puts as {day: {strike: (minutes, opens, highs)}}, in time order, priced minutes only."""
    day, minute = _day_minute(t["ts"])
    strike, o, h, c = (np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float)
                       for k in ("strike", "open", "high", "close"))
    put = np.array([r == "P" for r in t["right"].to_pylist()], dtype=bool)
    o = np.where(np.isfinite(o), o, c)
    h = np.where(np.isfinite(h), h, o)
    keep = np.flatnonzero(put & (minute >= 0) & (minute < SESSION_MINUTES) & np.isfinite(o) & (o > 0))
    out: dict = {}
    if not len(keep):
        return out
    order = keep[np.lexsort((minute[keep], strike[keep], day[keep]))]
    cut = np.flatnonzero((np.diff(day[order]) != 0) | (np.diff(strike[order]) != 0)) + 1
    for part in np.split(order, cut):
        i = part[0]
        out.setdefault(int(day[i]), {})[float(strike[i])] = (minute[part], o[part], h[part])
    return out


def _open_at(leg, at: int) -> tuple[float, int] | None:
    minute, opens, _ = leg
    k = int(np.searchsorted(minute, at))
    if k < len(minute) and minute[k] <= at + LATE_FILL:
        return float(opens[k]), int(minute[k])
    return None


def run(rule: Rule, days, expiries: list[date], load_expiry) -> dict:
    """days: the index's sessions (option_orb.Day). load_expiry(date) gives that expiry's put_chain()."""
    entry, leave = minute_of(rule.entry), minute_of(rule.exit)
    first, last = date.fromisoformat(rule.start), rule.last_day()
    clock = lambda m: f"{(555 + m) // 60:02d}:{(555 + m) % 60:02d}"
    sessions, trades, skipped, held = [], [], [], {}
    for d in days:
        today = EPOCH + timedelta(days=d.n)
        if not first <= today <= last:
            continue
        sessions.append(today)
        if today.weekday() > 4 or WEEKDAYS[today.weekday()] not in rule.weekdays:
            continue
        at = int(np.searchsorted(d.minute, entry))
        if at >= len(d.minute) or d.minute[at] != entry:
            skipped.append((today.isoformat(), "no index bar at the entry minute"))
            continue
        spot = float(d.o[at])
        strike = float(np.floor(spot / rule.strike_step + 0.5) * rule.strike_step)
        expiry = next((e for e in expiries if e > today or (e == today and rule.expiry_day == "same")), None)
        allowed = 7 if rule.expiry_day == "same" else 8      # a holiday can put the following week 8 days out
        if expiry is None or (expiry - today).days > allowed:
            skipped.append((today.isoformat(), "no stored expiry within a week"))
            continue
        if expiry not in held:
            held = {expiry: load_expiry(expiry)}
        leg = held[expiry].get(d.n, {}).get(strike)
        sold = _open_at(leg, entry) if leg is not None else None
        if sold is None:
            skipped.append((today.isoformat(), "no put price at the entry"))
            continue
        premium, sold_at = sold
        out_at, reason = leave, "time"
        if rule.stop_pct is not None:
            minute, _, highs = leg
            hit = np.flatnonzero((minute >= sold_at) & (minute < leave) & (highs >= premium * (1 + rule.stop_pct / 100)))
            if len(hit):
                out_at, reason = int(minute[hit[0]]) + 1, "stop"
        bought = _open_at(leg, out_at)
        if bought is None:
            skipped.append((today.isoformat(), "no put price at the exit"))
            continue
        price, bought_at = bought
        sell, buy = max(premium - rule.slippage_points, 0.0), price + rule.slippage_points
        cost = charges(buy, sell, rule.units)
        points = sell - buy - cost
        trades.append({
            "day": today.isoformat(), "weekday": WEEKDAYS[today.weekday()], "expiry": expiry.isoformat(),
            "spot": spot, "strike": strike, "sold_at": clock(sold_at), "premium_sold": premium,
            "bought_at": clock(bought_at), "premium_bought": price, "reason": reason,
            "charges_points": round(cost, 3), "pnl_points": round(points, 3), "pnl": round(points * rule.units, 2),
        })
    if not sessions:
        return {"rule": asdict(rule), "sessions": 0, "trades": [], "skipped": [], "overall": None}
    window = (sessions[0], sessions[-1])

    def seven(rows: list[dict]) -> dict | None:
        if not rows:
            return None
        m = compute_metrics([Trade(date.fromisoformat(x["day"]), x["day"], x["pnl"], idx=i) for i, x in enumerate(rows)],
                            rule.capital, 252, window=window).to_dict()
        return {k: m[k] for k in SEVEN}

    return {
        "rule": asdict(rule), "first": window[0].isoformat(), "last": window[1].isoformat(), "sessions": len(sessions),
        "overall": seven(trades),
        "by_weekday": {w: seven([x for x in trades if x["weekday"] == w]) for w in rule.weekdays},
        "by_year": {y: seven_year for y in sorted({x["day"][:4] for x in trades})
                    for seven_year in [_year(rule, trades, sessions, y)]},
        "skipped": skipped, "trades": trades,
    }


def _year(rule: Rule, trades: list[dict], sessions: list[date], year: str) -> dict:
    """The seven numbers of one year, over that year's days only."""
    rows = [x for x in trades if x["day"].startswith(year)]
    own = [s for s in sessions if s.isoformat().startswith(year)]
    m = compute_metrics([Trade(date.fromisoformat(x["day"]), x["day"], x["pnl"], idx=i) for i, x in enumerate(rows)],
                        rule.capital, 252, window=(own[0], own[-1])).to_dict()
    return {k: m[k] for k in SEVEN}


def from_lake(lake: Lake, rule: Rule) -> dict:
    end = f"{rule.last_day().isoformat()}T23:59:00+00:00"
    bars = lake.read_bars("nse", "NIFTY", "1m", rule.start, end, hours=HOURS)
    under = "options/market=nse/underlying=NIFTY/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0]) for k, _ in lake.store.list(under)
                      if k.startswith(prefix))
    if bars.num_rows == 0 or not expiries:
        raise SystemExit("Nifty 1 minute bars or option files are not stored.")

    def load(e: date) -> dict:
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        return put_chain(pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "high", "close"]))

    return run(rule, index_days(bars), expiries, load)


def table(result: dict) -> str:
    """The result as plain text: coverage first, then the seven numbers."""
    r = result
    lines = [f"Rules: {json.dumps(r['rule'])}",
             f"Days read: {r['first']} to {r['last']}, {r['sessions']} sessions",
             f"Trades: {len(r['trades'])}. Days skipped: {len(r['skipped'])}"]
    lines += [f"  {day}  {why}" for day, why in r["skipped"]]
    head = f"{'':10}" + "".join(f"{h:>10}" for h in ("trades", "win %", "PF", "Sharpe", "return %", "max DD %", "a day"))
    lines.append(head)
    rows = [("All", r["overall"]), *r.get("by_weekday", {}).items(), *r.get("by_year", {}).items()]
    for name, m in rows:
        if m:
            cells = [f"{m['total_trades']:>10}"] + [f"{'-':>10}" if m[k] is None else f"{m[k]:>10.2f}" for k in SEVEN[1:]]
            lines.append(f"{name:10}" + "".join(cells))
    return "\n".join(lines)


def main(out_dir: str, rule: Rule | None = None) -> None:
    result = from_lake(Lake.from_env(), rule or Rule())
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "put_window_result.json"), "w") as f:
        json.dump(result, f)
    if result["trades"]:
        with open(os.path.join(out_dir, "put_window_trades.csv"), "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(result["trades"][0]))
            w.writeheader()
            w.writerows(result["trades"])
    print(table(result))


if __name__ == "__main__":
    main(sys.argv[1], Rule(read_held_back="--held-back" in sys.argv[2:]))
