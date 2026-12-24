"""One fixed opening range breakout rule across every stored NSE stock, pooled and by sector.

Runs on the bulk workflow (engine.bulk hands a spec with "kind": "universe" to this module): plan picks the
stocks, the sectors and the split date once, shards trade their share of the stocks, reduce adds them up.

The rule: the range is the high and low of the first range_minutes after 09:15 by the clock (15 for 09:15 to
09:30). The first close of a bar_minutes bar beyond it
is traded at the next bar's open, long or short, once a day. Stop at the other side of the range, target a
fixed multiple of that risk, closed at the day's last bar. Fills, stops and targets are simulate()'s, the same
code as a single backtest. A day with no trade in its first bar has no range and is skipped.

Money: every trade puts the same amount in, and each stock in a group has one such amount of capital. So a
group's return is the average stock's total return, without compounding.

Nothing is tuned here, so the held back days are measured once, with the same rule, in the reduce step.
"""
from __future__ import annotations

import csv
import io
import json
import math
import urllib.request
from datetime import date, timedelta

import numpy as np

from .backtest import SEVEN, Bars, Execution, simulate
from .groww_history import INSTRUMENTS_URL, lake_name, other_shares
from .lake import _PART_KEY, Lake
from .metrics import Trade, compute_metrics

HOURS = "09:15-15:30 Asia/Kolkata"
OPEN_MINUTE = 9 * 60 + 15
IST_MINUTES = 330                   # India has no daylight saving
SHARDS = 20
MARKET = "nse"
CALENDAR_SYMBOL = "NIFTY"           # its sessions are the exchange's trading days
# NSE's own index constituent files: the "Industry" column is NSE's classification.
SECTOR_URLS = [
    ("Nifty Total Market", "https://niftyindices.com/IndexConstituent/ind_niftytotalmarket_list.csv"),
    ("Nifty Total Market", "https://nsearchives.nseindia.com/content/indices/ind_niftytotalmarket_list.csv"),
    ("Nifty 500", "https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv"),
]
NO_SECTOR = "Not classified"


class UniverseError(ValueError):
    pass


def load_spec(s: dict) -> dict:
    num = lambda k, lo, hi: isinstance(s.get(k), (int, float)) and lo <= s[k] <= hi
    if not (num("target_r", 0.1, 20) and num("fee_pct", 0, 1) and num("slippage_pct", 0, 1) and num("oos_share", 0.1, 0.5)):
        raise UniverseError("target_r, fee_pct, slippage_pct and oos_share are required")
    bar, rng = s.get("bar_minutes"), s.get("range_minutes")
    if not (isinstance(bar, int) and isinstance(rng, int) and 1 <= bar <= 60 and bar <= rng <= 180 and rng % bar == 0):
        raise UniverseError("range_minutes must be a whole number of bar_minutes bars")
    if s.get("direction") not in ("long", "short", "both"):
        raise UniverseError("direction must be long, short or both")
    if s.get("intrabar") not in ("stop_first", "target_first", "skip"):
        raise UniverseError("intrabar must be stop_first, target_first or skip")
    if not isinstance(s.get("prior_trials"), int) or s["prior_trials"] < 0:
        raise UniverseError("prior_trials must be a whole number, 0 or more")
    locks = s.get("locks") or {}
    s["_locks"] = {k: date.fromisoformat(v) for k, v in locks.items()}
    s["_hold_from"] = date.fromisoformat(s["hold_from"]) if s.get("hold_from") else None
    return s


def _get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def parse_sectors(raw: bytes) -> dict[str, str]:
    rows = csv.DictReader(io.StringIO(raw.decode("utf-8-sig")))
    out = {lake_name(r["Symbol"].strip()): r["Industry"].strip() for r in rows if r.get("Symbol") and r.get("Industry")}
    if len(out) < 100:
        raise UniverseError("that file is not an index constituent list")
    return out


def sectors(get=_get) -> tuple[dict[str, str], str]:
    errors = []
    for name, url in SECTOR_URLS:
        try:
            return parse_sectors(get(url)), f"NSE industry, from the {name} list ({url})"
        except Exception as e:          # try the next published copy
            errors.append(f"{url}: {e}")
    raise UniverseError("No sector list could be downloaded: " + "; ".join(errors))


def stored_stocks(lake: Lake, instruments: bytes) -> list[str]:
    """Stored 1 minute NSE series that Groww lists as shares. Indices and futures are left out."""
    stored = {m["symbol"] for k, _ in lake.store.list("bars/") if (m := _PART_KEY.match(k))
              and m["market"] == MARKET and m["timeframe"] == "1m"}
    shares = {lake_name(s) for market, s, _ in other_shares(instruments) if market == MARKET}
    return sorted(stored & shares)


def session_days(lake: Lake) -> list[date]:
    t = lake.read_bars(MARKET, CALENDAR_SYMBOL, "1m", hours=HOURS)
    days = sorted(set(t["session_date"].to_pylist()))
    if len(days) < 100:
        raise UniverseError(f"{CALENDAR_SYMBOL} has too few stored days to split in sample from out of sample")
    return days


def plan(spec: dict, lake: Lake, get=_get) -> dict:
    stocks = stored_stocks(lake, get(INSTRUMENTS_URL))
    if not stocks:
        raise UniverseError("No NSE stock is stored.")
    by_symbol, source = sectors(get)
    days = session_days(lake)
    cut = days[int(len(days) * (1 - spec["oos_share"]))]
    if spec["_hold_from"]:                  # days an earlier test held back never move into in sample
        cut = min(cut, spec["_hold_from"])
    return {"kind": "universe", "shards": min(SHARDS, len(stocks)), "stocks": stocks, "first": days[0].isoformat(),
            "cut": cut.isoformat(), "end": days[-1].isoformat(), "sector_source": source,
            "sectors": {s: by_symbol.get(s, NO_SECTOR) for s in stocks}}


def clock_bars(t, minutes: int) -> tuple[Bars, np.ndarray]:
    """1 minute bars made into bars on the clock from 09:15, and each bar's slot in its day."""
    b = Bars.from_table(t)
    slot = ((b.ts // 60_000_000 + IST_MINUTES) % 1440 - OPEN_MINUTE) // minutes
    key = b.session.astype(np.int64) * 1000 + slot
    at = np.flatnonzero(np.r_[True, np.diff(key) != 0])
    end = np.r_[at[1:], b.n] - 1
    ts = b.ts[at] - (b.ts[at] // 60_000_000 + IST_MINUTES - OPEN_MINUTE) % minutes * 60_000_000
    five = Bars(ts, b.session[at], b.session_date, b.o[at], np.maximum.reduceat(b.h, at),
                np.minimum.reduceat(b.l, at), b.c[end])
    return five, slot[at]


def breakout_signals(b: Bars, slot: np.ndarray, direction: str, range_bars: int):
    """The same entry rule as the opening_range_breakout template, with the range set by the clock."""
    entry, exit_, stop = np.zeros(b.n, dtype=np.int8), np.zeros(b.n, dtype=np.int8), np.full(b.n, np.nan)
    first, last = b.session_bounds()
    skipped = 0
    for a, z in zip(first, last):
        k = int(np.searchsorted(slot[a:z + 1], range_bars))          # bars that fall inside the range's minutes
        if slot[a] != 0 or k == 0:
            skipped += 1
            continue
        hi, lo = b.h[a:a + k].max(), b.l[a:a + k].min()
        cl = b.c[a + k:z]                                            # leaves a bar to enter on
        up = np.flatnonzero(cl > hi) if direction != "short" else np.array([], dtype=int)
        dn = np.flatnonzero(cl < lo) if direction != "long" else np.array([], dtype=int)
        if not len(up) and not len(dn):
            continue
        side = 1 if len(up) and (not len(dn) or up[0] < dn[0]) else -1
        j = a + k + int(up[0] if side > 0 else dn[0]) + 1
        entry[j], stop[j] = side, lo if side > 0 else hi
    return entry, exit_, stop, skipped


def trade_stock(spec: dict, t) -> dict:
    """Every trade of one stock as [day, return after costs, return before costs], in fractions of the amount put in."""
    b, slot = clock_bars(t, spec["bar_minutes"])
    entry, exit_, stop, skipped = breakout_signals(b, slot, spec["direction"], spec["range_minutes"] // spec["bar_minutes"])
    fee = spec["fee_pct"] + spec["slippage_pct"]                     # slippage is a share of price, like a fee
    ex = Execution(1.0, 1.0, 0.0, 0.0, spec["intrabar"], 1.0, 252, fee)
    params = {"stop_type": "range", "stop_value": 0.0, "target_type": "r", "target_value": spec["target_r"], "intraday": True}
    first, last = b.session_bounds()
    trades, reasons, ambiguous = simulate("opening_range_breakout", params, b, ex, first, last, sig=(entry, exit_, stop))
    out = []
    for tr, d in trades:
        put_in = abs(d["entry"])
        net = tr.pnl / put_in
        out.append([tr.day.toordinal(), round(net, 8), round(net + (put_in + abs(d["exit"])) * fee / 100 / put_in, 8)])
    return {"trades": out, "reasons": reasons, "ambiguous": ambiguous, "skipped_days": skipped,
            "first": b.session_date[0].toordinal(), "last": b.session_date[-1].toordinal()}


def run_shard(spec: dict, lake: Lake, plan_: dict, shard: int, of: int) -> dict:
    cut, end = date.fromisoformat(plan_["cut"]), date.fromisoformat(plan_["end"])
    rows = []
    for symbol in plan_["stocks"][shard::of]:
        try:
            t = lake.read_bars(MARKET, symbol, "1m", start=plan_["first"], end=(end + timedelta(days=1)).isoformat(), hours=HOURS)
            r = trade_stock(spec, t)
            lock = spec["_locks"].get(symbol)
            if lock and lock < cut:     # days another test already held back stay out of this one's in sample
                r["trades"] = [x for x in r["trades"] if not lock.toordinal() <= x[0] < cut.toordinal()]
            rows.append({"symbol": symbol} | r)
        except Exception as e:          # one bad series must not lose the others; it is listed in the result
            rows.append({"symbol": symbol, "error": f"{type(e).__name__}: {e}"})
        print(f"{len(rows)} {symbol}", flush=True)
    return {"shard": shard, "rows": rows}


def _measure(trades: list, stocks: int, window: tuple[date, date], n_trials: int) -> dict:
    """The seven metrics of equal amounts per trade, with one amount of capital for each stock."""
    ts = [Trade(day=date.fromordinal(d), ts="", pnl=net, secs=0, idx=i, mae=0.0, mfe=0.0)
          for i, (d, net, _) in enumerate(sorted(trades))]
    m = compute_metrics(ts, float(max(1, stocks)), 252, n_trials, window=window) if ts else None
    d = m.to_dict() if m else None
    if d:           # many stocks are open at once, so drawdown is read at each day's close, not trade by trade
        daily: dict[int, float] = {}
        for day, net, _ in trades:
            daily[day] = daily.get(day, 0.0) + net
        equity = np.r_[0.0, np.cumsum([daily[k] for k in sorted(daily)])] + max(1, stocks)
        peak = np.maximum.accumulate(equity)
        d["max_drawdown_pct"] = float(((peak - equity) / peak).max()) * 100
    return ({k: (d[k] if d else (0 if k == "total_trades" else None)) for k in SEVEN}
            | {"profit_factor_infinite": bool(d and d["profit_factor_infinite"]), "stocks": stocks,
               "dsr": d["dsr"] if d else None,
               "before_costs_return_pct": sum(x[2] for x in trades) / max(1, stocks) * 100 if trades else None,
               "avg_trade_pct": sum(x[1] for x in trades) / len(trades) * 100 if trades else None})


def reduce(spec: dict, plan_: dict, shards: list[dict]) -> dict:
    got = {r["symbol"]: r for s in shards for r in s["rows"]}
    missing = set(plan_["stocks"]) - set(got)
    if missing:
        raise UniverseError(f"{len(missing)} stocks have no result from the shards")
    first, cut, end = (date.fromisoformat(plan_[k]) for k in ("first", "cut", "end"))
    periods = {"in_sample": (first, cut - timedelta(days=1)), "out_of_sample": (cut, end)}
    n_trials = spec["prior_trials"] + 1
    groups: dict[str, dict] = {}                # "" is all stocks together, the rest are sectors
    rows, failed = [], []
    for symbol in plan_["stocks"]:
        r, sector = got[symbol], plan_["sectors"][symbol]
        if "error" in r:
            failed.append({"symbol": symbol, "error": r["error"]})
            continue
        row = {"symbol": symbol, "sector": sector, "first": date.fromordinal(r["first"]).isoformat(),
               "last": date.fromordinal(r["last"]).isoformat(), "skipped_days": r["skipped_days"]}
        for name, (a, z) in periods.items():
            a_, z_ = max(a, date.fromordinal(r["first"])), min(z, date.fromordinal(r["last"]))
            trades = [x for x in r["trades"] if a.toordinal() <= x[0] <= z.toordinal()]
            held = a_ <= z_
            row[name] = _measure(trades, 1, (a_, z_), n_trials) if held else None
            if held:
                for key in ("", sector):
                    g = groups.setdefault(key, {p: {"trades": [], "stocks": 0, "up": 0} for p in periods})[name]
                    g["trades"].extend(trades)
                    g["stocks"] += 1
                    g["up"] += sum(x[1] for x in trades) > 0
        rows.append(row)

    def group(key: str) -> dict:
        out = {}
        for name, window in periods.items():
            g = groups[key][name]
            out[name] = _measure(g["trades"], g["stocks"], window, n_trials) | {"stocks_up": g["up"]} if g["stocks"] else None
        return out

    if "" not in groups:
        raise UniverseError("No stock could be tested. " + "; ".join(f"{f['symbol']}: {f['error']}" for f in failed[:3]))
    reasons: dict[str, int] = {}
    for r in got.values():
        for k, v in r.get("reasons", {}).items():
            reasons[k] = reasons.get(k, 0) + v
    return {
        "kind": "universe", "run_id": spec["run_id"], "first": plan_["first"], "cut": plan_["cut"], "end": plan_["end"],
        "rule": {k: spec[k] for k in ("bar_minutes", "range_minutes", "direction", "target_r", "fee_pct", "slippage_pct", "intrabar")},
        "sector_source": plan_["sector_source"], "stored_stocks": len(plan_["stocks"]), "n_trials": n_trials,
        "pooled": group(""),
        "sectors": [{"sector": k} | group(k) for k in sorted(groups) if k],
        "exit_reasons": reasons, "ambiguous_bars": sum(r.get("ambiguous", 0) for r in got.values()),
        "skipped_days": sum(r.get("skipped_days", 0) for r in got.values()), "failed": failed, "rows": rows,
    }


def _clean(x):
    if isinstance(x, float):
        return x if math.isfinite(x) else None
    if isinstance(x, dict):
        return {k: _clean(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_clean(v) for v in x]
    return x


def step(name: str, spec: dict, lake: Lake, env: dict) -> None:
    run_step(name, load_spec(spec), lake, env, plan, run_shard, reduce)


def run_step(name: str, spec: dict, lake: Lake, env: dict, plan, run_shard, reduce) -> None:
    """One step of the bulk workflow, for this test and for the stock exam. Prints counts only: the logs are public."""
    key = lambda f: f"bulk/{spec['run_id']}/{f}"
    put = lambda f, v: lake.store.put(key(f), json.dumps(_clean(v), allow_nan=False).encode())
    if name == "plan":
        p = plan(spec, lake)
        put("plan.json", p)
        if env.get("GITHUB_OUTPUT"):
            with open(env["GITHUB_OUTPUT"], "a") as f:
                f.write(f"shards={json.dumps(list(range(p['shards'])))}\nof={p['shards']}\n")
        print(f"{len(p['stocks'])} stocks, {p['shards']} shards")
        return
    plan_ = json.loads(lake.store.get(key("plan.json")))
    if name == "shard":
        i = int(env["SHARD"])
        put(f"shard-{i}.json", run_shard(spec, lake, plan_, i, int(env["OF"])))
        return
    shards = []
    for i in range(int(env["OF"])):
        raw = lake.store.get(key(f"shard-{i}.json"))
        if raw is None:
            raise UniverseError(f"shard {i} wrote no result")
        shards.append(json.loads(raw))
    r = reduce(spec, plan_, shards)
    put("result.json", r)
    for i in range(len(shards)):
        lake.store.delete(key(f"shard-{i}.json"))
    print(f"{len(r['rows'])} stocks tested, {len(r['failed'])} failed")
