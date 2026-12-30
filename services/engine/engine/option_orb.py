"""Buy the at the money call or put when the index breaks its opening range, priced from stored option minutes.

Every choice below is a setting of Rule and is echoed with the result, so nothing is hidden.

Range     High and low of the index's first range_minutes, from its 1 minute bars after 09:15.
Signal    The first index bar of signal_minutes (built from 1 minute bars, counted from 09:15) that closes above the
          range high (buy the call) or below the range low (buy the put), and has closed by window_minutes after the
          range ends. One trade a session. gap_filter "with_gap" looks only for the side of the opening gap against
          the previous session's close: a gap up looks for the call, a gap down for the put, no gap no trade.
Contract  The nearest expiry on or after the day. expiry_day "same" keeps an expiring contract on its own expiry day,
          "next" takes the following expiry that day. The strike nearest the index close of the signal bar, among
          the strikes of that right with a price in the entry minute.
Entry     The option's open in the minute after the signal bar closes (or its first price up to 2 minutes later),
          plus slippage_points.
Exit      Stop and target are index levels: the stop is the other side of the range, the target target_r times the
          distance from the index open in the entry minute to the stop. From the entry minute on, the first index
          minute whose low (call) or high (put) reaches the stop, or whose high (call) or low (put) reaches the
          target. A minute that reaches both counts as the stop. The option is sold at its open in the next minute,
          minus slippage_points. Otherwise it is sold at its open in the exit_time minute.
Costs     Zerodha's published option charges read 23 December 2026 (zerodha.com/charges), as straddle_study uses:
          Rs 20 an order, STT 0.15% of the premium sold, NSE 0.03553% and SEBI Rs 10 a crore of the premium traded,
          GST 18% on brokerage and those fees, stamp 0.003% of the premium bought. Older days paid lower STT, so
          costs are on the high side for them.
Money     lot units a trade (point value). Return and drawdown are against capital, without compounding.

Days before held_back_from are built on. Days on and after it are read only when read_held_back is true.
"""
from __future__ import annotations

import io
from dataclasses import asdict, dataclass, field
from datetime import date, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from .lake import Lake
from .metrics import compute_metrics
from .trades import Trade

HOURS = "09:15-15:30 Asia/Kolkata"
OPEN_UTC = 3 * 3600 + 45 * 60          # 09:15 in India, seconds after UTC midnight
SESSION_MINUTES = 375                   # 09:15 to 15:30
EPOCH = date(1970, 1, 1)
LATE_FILL = 2                           # minutes an option may go without a price at a fill and still be filled
MAX_EXPIRY_DAYS = 35
SEVEN = ("total_trades", "win_rate", "profit_factor", "sharpe", "return_pct", "max_drawdown_pct", "trades_per_day")


class OptionTestError(ValueError):
    pass


@dataclass(frozen=True)
class Rule:
    underlying: str = "NIFTY"
    range_minutes: int = 5
    signal_minutes: int = 5
    window_minutes: int = 60
    direction: str = "both"              # both | long (calls only) | short (puts only)
    gap_filter: str = "none"             # none | with_gap
    target_r: float = 1.5
    expiry_day: str = "same"             # same | next
    exit_time: str = "15:20"
    slippage_points: float = 1.0
    lot: float = 65.0
    capital: float = 100_000.0
    held_back_from: str = "2024-11-18"
    read_held_back: bool = False
    start: str | None = None

    def check(self) -> None:
        bad = []
        if not 1 <= self.signal_minutes <= 60 or self.range_minutes % self.signal_minutes:
            bad.append("range_minutes must be a whole number of signal bars")
        if not 1 <= self.range_minutes <= 180:
            bad.append("range_minutes must be 1 to 180")
        if not 1 <= self.window_minutes <= SESSION_MINUTES:
            bad.append("window_minutes must be 1 to 375")
        if self.direction not in ("both", "long", "short"):
            bad.append("direction must be both, long or short")
        if self.gap_filter not in ("none", "with_gap"):
            bad.append("gap_filter must be none or with_gap")
        if not self.target_r > 0:
            bad.append("target_r must be above 0")
        if self.expiry_day not in ("same", "next"):
            bad.append("expiry_day must be same or next")
        if not self.lot > 0 or not self.capital > 0 or self.slippage_points < 0:
            bad.append("lot and capital must be above 0 and slippage 0 or more")
        if not self.range_minutes < self.exit_minute():
            bad.append("exit_time must be after the range")
        if bad:
            raise OptionTestError("; ".join(bad))

    def exit_minute(self) -> int:
        h, m = (int(x) for x in self.exit_time.split(":"))
        return (h * 60 + m) - (9 * 60 + 15)


def charges(bought: float, sold: float, lot: float) -> float:
    """Points a unit for one bought and sold option: two orders, STT on the sale, fees, GST and stamp."""
    turnover = bought + sold
    fees = 2 * 20 / lot + 0.0003553 * turnover + 0.000001 * turnover
    total = fees * 1.18 + 0.0015 * sold + 0.00003 * bought
    return total if isinstance(total, np.ndarray) else float(total)      # arrays of fills for time grids


# ------------------------------------------------------------------ data
def _day_minute(ts) -> tuple[np.ndarray, np.ndarray]:
    second = np.asarray(ts.cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    return second // 86400, (second % 86400 - OPEN_UTC) // 60


@dataclass
class Day:
    n: int                      # days since 1970
    minute: np.ndarray
    o: np.ndarray
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray


def index_days(t: pa.Table) -> list[Day]:
    """The index's 1 minute bars, one Day for each session, minutes inside 09:15 to 15:30 only."""
    day, minute = _day_minute(t["ts"])
    cols = [np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("open", "high", "low", "close")]
    keep = (minute >= 0) & (minute < SESSION_MINUTES)
    day, minute, cols = day[keep], minute[keep], [x[keep] for x in cols]
    order = np.lexsort((minute, day))
    day, minute, cols = day[order], minute[order], [x[order] for x in cols]
    out = []
    for part in np.split(np.arange(len(day)), np.flatnonzero(np.diff(day)) + 1):
        if len(part):
            out.append(Day(int(day[part[0]]), minute[part], *(x[part] for x in cols)))
    return out


def chain(t: pa.Table) -> dict[int, dict[tuple[float, str], tuple[np.ndarray, np.ndarray, np.ndarray]]]:
    """One expiry's bars as {day: {(strike, right): (minutes, opens, closes)}}, in time order."""
    day, minute = _day_minute(t["ts"])
    strike = np.asarray(t["strike"].to_numpy(zero_copy_only=False), dtype=float)
    call = np.array([r == "C" for r in t["right"].to_pylist()], dtype=bool)
    o = np.asarray(t["open"].to_numpy(zero_copy_only=False), dtype=float)
    c = np.asarray(t["close"].to_numpy(zero_copy_only=False), dtype=float)
    o = np.where(np.isfinite(o), o, c)
    keep = np.flatnonzero((minute >= 0) & (minute < SESSION_MINUTES) & np.isfinite(c) & (c > 0))
    order = keep[np.lexsort((minute[keep], call[keep], strike[keep], day[keep]))]
    out: dict = {}
    if not len(order):
        return out
    cut = np.flatnonzero((np.diff(day[order]) != 0) | (np.diff(strike[order]) != 0) | (np.diff(call[order]) != 0)) + 1
    for part in np.split(order, cut):
        i = part[0]
        out.setdefault(int(day[i]), {})[(float(strike[i]), "C" if call[i] else "P")] = (minute[part], o[part], c[part])
    return out


def _price_at(leg, at: int, last: int) -> tuple[float, int] | None:
    """The leg's open at minute `at`, or its first open up to LATE_FILL minutes later and before `last`."""
    minute, opens, _ = leg
    k = int(np.searchsorted(minute, at))
    if k < len(minute) and minute[k] <= min(at + LATE_FILL, last):
        return float(opens[k]), int(minute[k])
    return None


def _exit_price(leg, at: int) -> tuple[float, int] | None:
    """The leg's open at minute `at` or its next price; if none, its last close before `at`."""
    minute, opens, closes = leg
    k = int(np.searchsorted(minute, at))
    if k < len(minute):
        return float(opens[k]), int(minute[k])
    if len(minute):
        return float(closes[-1]), int(minute[-1])
    return None


# ------------------------------------------------------------------ the rule
def signal(rule: Rule, d: Day, prev_close: float | None) -> dict | None:
    """The trade the index gives on one day: side, the minute to buy, the stop and target levels. None for no trade."""
    if not len(d.minute) or d.minute[0] != 0:
        return None
    in_range = d.minute < rule.range_minutes
    if in_range.sum() < rule.range_minutes:          # a gap in the range minutes would change it
        return None
    hi, lo = float(d.h[in_range].max()), float(d.l[in_range].min())
    ok_call, ok_put = rule.direction in ("both", "long"), rule.direction in ("both", "short")
    if rule.gap_filter == "with_gap":
        if prev_close is None or d.o[0] == prev_close:
            return None
        up = d.o[0] > prev_close
        ok_call, ok_put = ok_call and up, ok_put and not up
    sig = rule.signal_minutes
    bar = d.minute // sig
    end_bar = (rule.range_minutes + rule.window_minutes) // sig      # signal bars must close by then
    for k in range(rule.range_minutes // sig, end_bar):
        members = np.flatnonzero(bar == k)
        if not len(members):
            continue
        close = float(d.c[members[-1]])
        side = "C" if ok_call and close > hi else "P" if ok_put and close < lo else None
        if side is None:
            continue
        entry = (k + 1) * sig
        at = np.flatnonzero(d.minute == entry)
        if not len(at) or entry >= rule.exit_minute():
            return None
        index_entry = float(d.o[at[0]])
        stop = lo if side == "C" else hi
        risk = index_entry - stop if side == "C" else stop - index_entry
        if risk <= 0:
            return {"skip": "index already past the stop at the entry minute"}
        target = index_entry + rule.target_r * risk if side == "C" else index_entry - rule.target_r * risk
        return {"side": side, "signal_close": close, "entry_minute": entry, "index_entry": index_entry,
                "stop": stop, "target": target, "range_high": hi, "range_low": lo}
    return None


def index_exit(rule: Rule, d: Day, s: dict, held_from: int | None = None) -> tuple[int, str]:
    """(the minute to sell the option, why): the minute after the index reaches the stop or target, else exit_time.
    Only minutes from held_from (the minute the option was bought, by default the entry minute) count."""
    last = rule.exit_minute()
    call = s["side"] == "C"
    start = s["entry_minute"] if held_from is None else held_from
    for i in np.flatnonzero((d.minute >= start) & (d.minute < last)):
        hit_stop = d.l[i] <= s["stop"] if call else d.h[i] >= s["stop"]
        hit_target = d.h[i] >= s["target"] if call else d.l[i] <= s["target"]
        if hit_stop or hit_target:
            return min(int(d.minute[i]) + 1, last), "stop" if hit_stop else "target"
    return last, "session_end"


def nearest_expiry(expiries: list[date], today: date, rule: Rule) -> date | None:
    for e in expiries:
        if e < today or (e == today and rule.expiry_day == "next"):
            continue
        return e if (e - today).days <= MAX_EXPIRY_DAYS else None
    return None


@dataclass
class Book:
    trades: list[dict] = field(default_factory=list)
    skipped: dict = field(default_factory=dict)
    sessions: list[date] = field(default_factory=list)

    def skip(self, why: str) -> None:
        self.skipped[why] = self.skipped.get(why, 0) + 1


def run(rule: Rule, days: list[Day], expiries: list[date], load_expiry) -> dict:
    """The trades of every day, split at held_back_from. load_expiry(date) gives that expiry's chain()."""
    rule.check()
    cut = date.fromisoformat(rule.held_back_from)
    books = {"built_on": Book(), "held_back": Book()}
    held: dict[date, dict] = {}
    prev_close = None
    for d in days:
        today = EPOCH + timedelta(days=d.n)
        part = "built_on" if today < cut else "held_back"
        if part == "held_back" and not rule.read_held_back:
            break
        book = books[part]
        book.sessions.append(today)
        s = signal(rule, d, prev_close)
        prev_close = float(d.c[-1]) if len(d.c) else prev_close
        if s is None:
            continue
        if "skip" in s:
            book.skip(s["skip"])
            continue
        expiry = nearest_expiry(expiries, today, rule)
        if expiry is None:
            book.skip("no stored expiry")
            continue
        if expiry not in held:
            held = {expiry: load_expiry(expiry)}         # sessions run in date order, so one expiry at a time
        legs = held[expiry].get(d.n, {})
        last = rule.exit_minute()
        priced = [(k, _price_at(leg, s["entry_minute"], last)) for (k, right), leg in legs.items() if right == s["side"]]
        priced = [(k, p) for k, p in priced if p is not None]
        if not priced:
            book.skip("no option price at the entry minute")
            continue
        strike, (paid, bought_at) = min(priced, key=lambda x: (abs(x[0] - s["signal_close"]), x[0]))
        out_minute, why = index_exit(rule, d, s, bought_at)
        sold = _exit_price(legs[(strike, s["side"])], max(out_minute, bought_at + 1))
        if sold is None:
            book.skip("no option price to sell")
            continue
        price, sold_at = sold
        buy, sell = paid + rule.slippage_points, max(price - rule.slippage_points, 0.0)
        cost = charges(buy, sell, rule.lot)
        points = sell - buy - cost
        clock = lambda m: f"{(555 + m) // 60:02d}:{(555 + m) % 60:02d}"
        book.trades.append({
            "day": today.isoformat(), "right": s["side"], "strike": strike, "expiry": expiry.isoformat(),
            "bought": clock(bought_at), "sold": clock(sold_at), "reason": why, "premium_paid": round(paid, 2),
            "premium_sold": round(price, 2), "index_entry": s["index_entry"], "stop": s["stop"], "target": round(s["target"], 2),
            "charges_points": round(cost, 3), "pnl_points": round(points, 3), "pnl": round(points * rule.lot, 2),
        })
    return {"rule": asdict(rule), "built_on": report(books["built_on"], rule),
            "held_back": report(books["held_back"], rule) if rule.read_held_back else {"read": False}}


def report(book: Book, rule: Rule) -> dict:
    if not book.sessions:
        return {"sessions": 0, "trades": [], "metrics": None}
    t = [Trade(date.fromisoformat(x["day"]), x["day"], x["pnl"], idx=i) for i, x in enumerate(book.trades)]
    m = compute_metrics(t, rule.capital, 252, window=(book.sessions[0], book.sessions[-1])) if t else None
    md = m.to_dict() if m else None
    reasons: dict = {}
    for x in book.trades:
        reasons[x["reason"]] = reasons.get(x["reason"], 0) + 1
    return {
        "first": book.sessions[0].isoformat(), "last": book.sessions[-1].isoformat(), "sessions": len(book.sessions),
        "metrics": {k: (md[k] if md else (0 if k == "total_trades" else None)) for k in SEVEN} | (
            {"net_pnl": md["net_pnl"], "profit_factor_infinite": md["profit_factor_infinite"], "max_drawdown_rupees": md["max_drawdown_usd"],
             "top5_share": md["top5_share"], "longest_loss_streak": md["longest_loss_streak"]} if md else {}),
        "exit_reasons": reasons, "skipped": book.skipped,
        "calls": sum(x["right"] == "C" for x in book.trades), "puts": sum(x["right"] == "P" for x in book.trades),
        "average_premium_paid": round(float(np.mean([x["premium_paid"] for x in book.trades])), 2) if book.trades else None,
        "trades": book.trades,
    }


# ------------------------------------------------------------------ the lake
def from_lake(lake: Lake, rule: Rule) -> dict:
    end = None if rule.read_held_back else (date.fromisoformat(rule.held_back_from) - timedelta(days=1)).isoformat() + "T23:59:00+00:00"
    bars = lake.read_bars("nse", rule.underlying, "1m", rule.start, end, hours=HOURS)
    if bars.num_rows == 0:
        raise OptionTestError(f"No 1 minute bars of nse/{rule.underlying} are stored.")
    under = f"options/market=nse/underlying={rule.underlying}/"
    prefix = under + "expiry="
    expiries = sorted(date.fromisoformat(k[len(prefix):].split("/")[0]) for k, _ in lake.store.list(under) if k.startswith(prefix))
    if not expiries:
        raise OptionTestError(f"No option prices of {rule.underlying} are stored.")

    def load(e: date) -> dict:
        raw = lake.store.get(f"{prefix}{e.isoformat()}/data.parquet")
        return chain(pq.read_table(io.BytesIO(raw), columns=["ts", "strike", "right", "open", "close"])) if raw else {}

    out = run(rule, index_days(bars), expiries, load)
    out["option_data"] = {"first_expiry": expiries[0].isoformat(), "last_expiry": expiries[-1].isoformat(), "expiries": len(expiries)}
    return out
