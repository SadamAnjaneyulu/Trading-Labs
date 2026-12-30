"""Check Groww's Sensex futures against BSE's end of day file, which gives each contract's day volume and trades.

  python -m engine.bse_sensex --year 2026

A minute candle missing from a contract whose candles already add up to BSE's day volume had no trade: no source
has a price for it. BSE's files are kept in raw/bse-fo/. If BSE refuses a request the run stops.
The run's log is public: counts and dates only.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import statistics
import sys
import time
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

from . import audit
from .groww_sensex import SPOT, _minutes, _series, _spot
from .lake import Lake, _duck

URL = "https://www.bseindia.com/download/BhavCopy/Derivative/BhavCopy_BSE_FO_0_0_0_{:%Y%m%d}_F_0000.CSV"
HEADERS = {"User-Agent": "Mozilla/5.0", "Referer": "https://www.bseindia.com/"}
TOLERANCE = 0.01


def parse(data: bytes) -> dict[date, tuple[float, int, float]]:
    """{expiry: (day volume, trades, lot size)} of the Sensex futures in one file."""
    rows = csv.DictReader(io.StringIO(data.decode("utf-8-sig")))
    return {date.fromisoformat(r["XpryDt"]): (float(r["TtlTradgVol"]), int(float(r["TtlNbOfTxsExctd"])),
                                              float(r["NewBrdLotQty"]))
            for r in rows if r["FinInstrmTp"] == "IDF" and r["TckrSymb"].strip() == SPOT}


def _held(lake: Lake, key: str) -> dict[date, float]:
    con = _duck()
    con.register("t", audit._read(lake.store.get(key), ["ts", "session_date", "volume"]))
    return dict(con.execute("SELECT session_date, sum(volume) FROM t GROUP BY 1").fetchall())


def compare(lake: Lake, files: dict[date, dict], today: date, year: int) -> dict:
    series = {date.fromisoformat(s.partition("_FUT_")[2]): key
              for s, key in _series(lake, year).items() if s != SPOT}
    minutes = {e: _minutes(lake, k) for e, k in series.items()}
    volume = {e: _held(lake, k) for e, k in series.items()}
    rows = []                                              # (day, is near month, minutes, held, bse, trades, lot)
    for day, listed in sorted(files.items()):
        if day >= today:
            continue
        alive = sorted(e for e in listed if e >= day)
        for expiry in alive:
            bse, trades, lot = listed[expiry]
            n = minutes.get(expiry, {}).get(day, (0,))[0]
            rows.append((day, expiry == alive[0], n, volume.get(expiry, {}).get(day) or 0.0, bse, trades, lot))
    # BSE may count units or lots: take whichever Groww's candles agree with on the usual day
    ratios = [held / bse for *_, held, bse, _, _ in rows if held and bse]
    lot = max((r[6] for r in rows), default=1.0)
    unit = 1.0 if not ratios or abs(statistics.median(ratios) - 1) <= abs(statistics.median(ratios) / lot - 1) else lot
    groups = ("not_traded", "all_volume_held", "volume_short", "groww_has_nothing", "groww_more_than_bse")

    def tally(picked):
        out = {g: {"contract_days": 0, "minutes_missing": 0} for g in groups}
        out["fewer_trades_than_minutes"] = 0
        for day, _, n, held, bse, trades, _ in picked:
            want = bse * unit
            if not want:
                group = "not_traded" if not held else "groww_more_than_bse"
            elif not n:
                group = "groww_has_nothing"
            elif abs(held - want) <= TOLERANCE * want:
                group = "all_volume_held"
            else:
                group = "volume_short" if held < want else "groww_more_than_bse"
            out[group]["contract_days"] += 1
            out[group]["minutes_missing"] += max(375 - n, 0)
            out["fewer_trades_than_minutes"] += trades < 375
        return out

    absent = sorted({str(d) for d, near, n, _, bse, _, _ in rows if near and bse and not n})
    return {"days": len(files), "bse_volume_unit": unit,
            "median_held_over_bse": round(statistics.median(ratios) / unit, 3) if ratios else None,
            "near": tally([r for r in rows if r[1]]), "all": tally(rows), "traded_but_absent_days": absent}


def _download(url: str) -> bytes | None:
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=60) as r:
            data = r.read()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise RuntimeError(f"BSE refused the request with HTTP {e.code}; stopping") from None
    return data if data.lstrip(b"\xef\xbb\xbf").startswith(b"TradDt") else None


def files_for(lake: Lake, days: list[date], get=_download, pause: float = 1.0, log=print) -> dict[date, dict]:
    out, missing = {}, []
    for day in days:
        key = f"raw/bse-fo/{day:%Y%m%d}.csv"
        data = lake.store.get(key)
        if data is None:
            data = get(URL.format(day))
            time.sleep(pause)
            if data is None:
                missing.append(str(day))
                continue
            lake.store.put(key, data)
        out[day] = parse(data)
    log(f"files: {len(out)} read, no file for {len(missing)}: {missing[:20]}")
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--year", type=int, default=2026)
    year = ap.parse_args(argv).year
    lake, today = Lake.from_env(), datetime.now(timezone(timedelta(hours=5, minutes=30))).date()
    spot = _spot(lake, year)
    print("spot days short: " + json.dumps({str(d): 375 - v[0] for d, v in sorted(spot.items())
                                            if v[0] < 375 and d < today}))
    files = files_for(lake, sorted(d for d in spot if d < today))
    print("bse: " + json.dumps(compare(lake, files, today, year)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
