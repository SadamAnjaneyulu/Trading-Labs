"""Fill what the audit found missing (engine/audit.py), from Groww.

  python -m engine.groww_fill probe      do contracts Groww does not list still have candles? Writes nothing
  python -m engine.groww_fill fill       fetch them, and the missing days of bars, and merge them in

Groww's contract list leaves out strikes that NSE's end of day files show as traded, so their names are built from
NSE's strikes. Only Nifty and Bank Nifty options: BSE's traded contracts are not stored, so Sensex cannot be checked.
Answers are kept under raw/groww-fill/. The ledger is not touched. It shares the download's concurrency group, since
both write the same files. The run's log is public: counts and names only, never a price.
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

import pyarrow as pa
import pyarrow.parquet as pq

from . import audit
from .dhan_history import DhanAuthError, OutOfBudget, _good, _last_of_each
from .groww_history import (INDICES, Clean, GrowwApi, GrowwError, Job, RawCopy, _candle_params, _rows,
                            lake_name, parse_instruments)
from .lake import BARS_SCHEMA, Lake

EMPTY_KEY = "groww/fill_empty.json"         # what Groww answered with nothing, so it is not asked twice
RAW = "raw/groww-fill/"
WINDOW = 30
WANTED = ("NIFTY", "BANKNIFTY", "SENSEX", "INDIAVIX")
RIGHTS = {"C": "CE", "P": "PE"}


def _name(underlying: str, expiry: str, strike: float, right: str) -> str:
    day = date.fromisoformat(expiry).strftime("%d%b%y")
    strike = int(strike) if strike == int(strike) else strike
    return f"NSE-{underlying}-{day}-{strike}-{RIGHTS[right]}"


def _windows(days: list[date]) -> list[tuple[date, date]]:
    """As few spans of at most 30 days as cover the days."""
    out: list[tuple[date, date]] = []
    for day in sorted(days):
        if out and (day - out[-1][0]).days < WINDOW:
            out[-1] = (out[-1][0], day)
        else:
            out.append((day, day))
    return out


def _options_key(underlying: str, expiry: str) -> str:
    return f"options/market=nse/underlying={underlying}/expiry={expiry}/data.parquet"


def wanted_options(lake: Lake, empty: set[str], api_today: date) -> dict[tuple[str, str], dict]:
    """{(underlying, expiry): {contract name: (days NSE traded it that are not stored, volume)}}."""
    nse = audit.Nse(lake, set())
    have = {(m["underlying"], m["expiry"]) for m in
            (audit._EXPIRY_KEY.match(k) for k, _ in lake.store.list("options/")) if m and m["market"] == "nse"}
    audit._redate(nse, have)
    out: dict[tuple[str, str], dict] = {}
    for (underlying, expiry), traded in sorted(nse.options.items()):
        stored: set = set()
        if (underlying, expiry) in have:
            t = pq.read_table(pa.BufferReader(lake.store.get(_options_key(underlying, expiry))),
                              columns=["ts", "strike", "right"])
            con = audit._duck()
            con.register("t", t)
            stored = set(con.execute(f'SELECT DISTINCT {audit.SESSION}, strike, "right" FROM t').fetchall())
        days, volume = defaultdict(list), defaultdict(float)
        for (day, strike, right), (_, _, traded_volume) in traded.items():
            if (day, strike, right) in stored or right not in RIGHTS or day >= api_today:
                continue
            name = _name(underlying, expiry, strike, right)
            if name not in empty:
                days[name].append(day)
                volume[name] += traded_volume
        if days:
            out[(underlying, expiry)] = {n: (d, volume[n]) for n, d in days.items()}
    return out


def _empty(lake: Lake) -> set[str]:
    return set(json.loads(lake.store.get(EMPTY_KEY) or b"[]"))


def _ask(api: GrowwApi, job: Job, name: str, days: list[date]) -> list[tuple[dict, dict]] | None:
    """Every window's answer, or None when Groww refuses the name."""
    out = []
    try:
        for a, b in _windows(days):
            params = _candle_params(job.exchange, job.segment, name, a, b)
            out.append((params, api.get("historical/candles", params)))
    except (OutOfBudget, DhanAuthError):
        raise
    except GrowwError:
        return None
    return out


def probe(lake: Lake, api: GrowwApi, n: int = 20, log=print) -> dict:
    """Ask for `n` of the most traded missing contracts, spread over the expiries."""
    wanted = wanted_options(lake, _empty(lake), api.today)
    queues = [sorted(((v[1], u, e, name, v[0]) for name, v in contracts.items()), reverse=True)
              for (u, e), contracts in wanted.items()]
    queues.sort(key=lambda q: -sum(x[0] for x in q))
    picked = []
    while len(picked) < n and any(queues):
        picked += [q.pop(0) for q in queues if q][: n - len(picked)]
    report = {"asked": len(picked), "with_rows": 0, "refused": 0}
    for _, underlying, expiry, name, days in picked:
        got = _ask(api, Job("options", "nse", underlying, underlying, "FNO", expiry), name, days)
        rows = sum(len(_rows(r)) for _, r in got or [])
        report["refused" if got is None else "with_rows"] += 1 if got is None or rows else 0
        log(f"{name}: {'refused' if got is None else f'{rows:,} rows'} ({len(days)} traded days)")
    return report


def _raw_copy(job: Job, stamp: str, today: date) -> RawCopy:
    copy = RawCopy(job, today, today)
    copy.key = f"{RAW}{job.key}/{stamp}.jsonl.gz"
    return copy


def _clean_rows(clean: Clean, keys: list[str]) -> pa.Table | None:
    if not clean.parts:
        return None
    good = _good(pa.concat_tables(clean.parts))
    return _last_of_each(good, keys) if good.num_rows else None


def fill_options(lake: Lake, api: GrowwApi, log=print, workers: int = 6) -> dict:
    empty = _empty(lake)
    return fetch_strikes(lake, api, "nse", wanted_options(lake, empty, api.today), empty, log, workers)


def fetch_strikes(lake: Lake, api: GrowwApi, market: str, wanted: dict, empty: set[str], log=print,
                  workers: int = 6) -> dict:
    """Ask for {(underlying, expiry): {name: (days, _)}} and merge the answers into the stored files."""
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    report = {"expiries": len(wanted), "contracts_asked": 0, "contracts_with_rows": 0, "refused": 0, "rows": 0,
              "unfinished": 0}
    log(f"{sum(len(c) for c in wanted.values()):,} contracts to ask for in {len(wanted)} expiries")
    stopped = False
    for n, ((underlying, expiry), contracts) in enumerate(sorted(wanted.items(), reverse=True), 1):
        if stopped:
            report["unfinished"] += len(contracts)
            continue
        job = Job("options", market, underlying, underlying, "FNO", expiry)
        raw, clean = _raw_copy(job, stamp, api.today), Clean(job)

        def one(item):
            name, (days, _) = item
            try:
                return name, _ask(api, job, name, days), False
            except OutOfBudget:
                return name, None, True

        with ThreadPoolExecutor(workers) as pool:
            for name, got, out_of_time in pool.map(one, contracts.items()):
                if out_of_time:
                    stopped = True
                    report["unfinished"] += 1
                    continue
                report["contracts_asked"] += 1
                if got is None:
                    report["refused"] += 1
                    continue
                for params, response in got:
                    raw.add(params, response)
                    clean.add(params, response)
                if any(_rows(r) for _, r in got):
                    report["contracts_with_rows"] += 1
                else:
                    empty.add(name)
        rows = _clean_rows(clean, ["ts", "strike", "right"])
        if rows is not None:
            lake.store.put(raw.key, raw.data())             # first, so nothing paid for is lost
            clean._store_options(lake, rows)
            report["rows"] += rows.num_rows
        lake.store.put(EMPTY_KEY, json.dumps(sorted(empty)).encode())
        log(f"[{n}/{len(wanted)}] {underlying} {expiry}: {len(contracts)} contracts, "
            f"{0 if rows is None else rows.num_rows:,} rows")
    return report


def _groww_symbol(dataset: str, market: str, symbol: str, shares: dict[str, str]) -> str | None:
    exchange = "BSE" if market == "bse" else "NSE"
    if dataset == "indices":
        return f"{exchange}-{symbol}" if symbol in WANTED else None
    if dataset == "stocks":
        return shares.get(symbol)
    underlying, _, expiry = symbol.partition("_FUT_")
    if underlying not in INDICES:
        return None
    return f"{exchange}-{underlying}-{date.fromisoformat(expiry).strftime('%d%b%y')}-FUT"


def fill_days(lake: Lake, api: GrowwApi, log=print, workers: int = 6) -> dict:
    """Ask again for the days the audit found no bars for."""
    data = lake.store.get(audit.ISSUES_KEY)
    if data is None:
        raise GrowwError("run the audit first: there is no list of missing days")
    missing: dict[tuple[str, str], list[date]] = defaultdict(list)
    for r in pq.read_table(pa.BufferReader(data)).to_pylist():
        if r["issue"] == "missing_day" and r["dataset"] in ("indices", "futures", "stocks"):
            missing[(r["dataset"], r["series"])].append(r["session_date"])
    shares = {}
    if any(d == "stocks" for d, _ in missing):
        shares = {lake_name(s): g for s, g in parse_instruments(api.instruments()).items()}
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    report = {"series": 0, "days_asked": 0, "days_filled": 0, "refused": 0, "unfinished": 0}

    def one(item):
        (dataset, series), days = item
        market, symbol = series.split("/", 1)
        groww = _groww_symbol(dataset, market, symbol, shares)
        if groww is None:
            return None
        job = Job(dataset, market, symbol, groww, "FNO" if dataset == "futures" else "CASH")
        try:
            got = _ask(api, job, groww, days)
        except OutOfBudget:
            return "unfinished", days, set()
        if got is None:
            return "refused", days, set()
        raw, clean = _raw_copy(job, stamp, api.today), Clean(job)
        for params, response in got:
            raw.add(params, response)
            clean.add(params, response)
        rows = _clean_rows(clean, ["ts"])
        if rows is None:
            return "asked", days, set()
        lake.store.put(raw.key, raw.data())
        lake.write_bars(rows.cast(BARS_SCHEMA), market, symbol, "1m")
        return "asked", days, set(rows["session_date"].to_pylist()) & set(days)

    with ThreadPoolExecutor(workers) as pool:
        for done in pool.map(one, sorted(missing.items())):
            if done is None:
                continue
            what, days, filled = done
            report["series"] += 1
            if what == "asked":
                report["days_asked"] += len(days)
                report["days_filled"] += len(filled)
            else:
                report["refused" if what == "refused" else "unfinished"] += len(days)
    log(f"days: {json.dumps(report)}")
    return report


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("cmd", choices=["probe", "fill"])
    ap.add_argument("--max-minutes", type=float, default=330)
    a = ap.parse_args(argv)
    try:
        lake, api = Lake.from_env(), GrowwApi.from_env(max_minutes=a.max_minutes)
        if a.cmd == "probe":
            print(json.dumps(probe(lake, api)))
            return 0
        print(json.dumps(fill_days(lake, api)))
        print(json.dumps(fill_options(lake, api)))
        lake.build_catalog()
    except (RuntimeError, ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
