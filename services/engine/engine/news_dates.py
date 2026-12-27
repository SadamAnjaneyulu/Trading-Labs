"""The release days the news test (news_study.py) uses, collected from their publishers before any price is read.

CPI, jobs, PPI, GDP   publication days from ALFRED (the St. Louis Fed's record of when each release came out), 08:30
                      New York. A day with another one of the same release within 5 days after it is a yearly revision
                      of old figures, not the release, and is dropped (every dropped day is printed).
Fed                   the scheduled rate decisions, 14:00 New York, each checked against federalreserve.gov.
Oil                   EIA's Weekly Petroleum Status Report archive, 10:30 New York on Wednesdays. A holiday shifted
                      release (not a Wednesday) has no time here and is not tested.
RBI                   policy days, at the time the decision came out in India. 6 February 2020 is left out: its time
                      was not confirmed.

Run: python -m engine.news_dates engine/news_releases.csv
"""
from __future__ import annotations

import csv
import re
import sys
import urllib.request
from collections import Counter
from datetime import date, timedelta

FIRST, LAST = date(2020, 1, 1), date(2026, 12, 26)
ALFRED = "https://alfred.stlouisfed.org/release/downloaddates?rid={}&ff=txt"
ALFRED_IDS = {"cpi": 10, "jobs": 50, "ppi": 46, "gdp": 53}
FED_PAGES = ("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
             "https://www.federalreserve.gov/monetarypolicy/fomchistorical2020.htm")
EIA_PAGE = "https://www.eia.gov/petroleum/supply/weekly/archive/"
FED = {2020: "0129 0429 0610 0729 0916 1105 1216", 2021: "0127 0317 0428 0616 0728 0922 1103 1215",
       2022: "0126 0316 0504 0615 0727 0921 1102 1214", 2023: "0201 0322 0503 0614 0726 0920 1101 1213",
       2024: "0131 0320 0501 0612 0731 0918 1107 1218", 2025: "0129 0319 0507 0618 0730 0917 1029 1210",
       2026: "0128 0318 0429 0617 0729 0916 1028 1209"}
# Times: the usual 10:00, except 22 May 2020 and 4 May 2022 (confirmed 10:00 and 14:00) and 6 August 2020 (12:00).
RBI = {2020: "0327 0522 0806@12:00 1009 1204", 2021: "0205 0407 0604 0806 1008 1208",
       2022: "0210 0408 0504@14:00 0608 0805 0930 1207", 2023: "0208 0406 0608 0810 1006 1208",
       2024: "0208 0405 0607 0808 1009 1206", 2025: "0207 0409 0606 0806 1001 1205",
       2026: "0206 0408 0605 0805 1007 1204"}


def fetch(url: str) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (research script)"})
    with urllib.request.urlopen(request, timeout=60) as r:
        return r.read().decode("utf-8", "replace")


def without_revisions(days: list[date]) -> tuple[list[date], list[date]]:
    """(kept, dropped): a day followed by another within 5 days is dropped."""
    days = sorted(set(days))
    dropped = [a for a, b in zip(days, days[1:]) if (b - a).days <= 5]
    return [d for d in days if d not in set(dropped)], dropped


def alfred_days(text: str) -> list[date]:
    return [date.fromisoformat(x) for x in re.findall(r"^\s*(\d{4}-\d{2}-\d{2})", text, re.M)]


def eia_days(page: str) -> list[date]:
    found = re.findall(r"(\d{4})_(\d{2})_(\d{2})/wpsr_", page)
    return sorted({date(*map(int, x)) for x in found})


def listed(table: dict, usual: str) -> list[tuple[date, str]]:
    out = []
    for year, items in table.items():
        for item in items.split():
            day, _, time = item.partition("@")
            out.append((date(year, int(day[:2]), int(day[2:])), time or usual))
    return out


def inside(d: date) -> bool:
    return FIRST <= d <= LAST


def collect(get=fetch) -> list[tuple[str, date, str]]:
    rows = []
    for kind, rid in ALFRED_IDS.items():
        kept, dropped = without_revisions([d for d in alfred_days(get(ALFRED.format(rid))) if inside(d)])
        print(f"{kind}: dropped as revisions {[str(d) for d in dropped]}")
        rows += [(kind, d, "08:30") for d in kept]
    pages = "".join(get(u) for u in FED_PAGES)
    fed = [(d, t) for d, t in listed(FED, "14:00") if inside(d)]
    missing = [str(d) for d, _ in fed if f"monetary{d:%Y%m%d}a" not in pages]
    if missing:
        raise RuntimeError(f"Fed decision days not found on federalreserve.gov: {missing}")
    rows += [("fed", d, t) for d, t in fed]
    oil = [d for d in eia_days(get(EIA_PAGE)) if inside(d)]
    rows += [("oil", d, "10:30" if d.weekday() == 2 else "") for d in oil]
    rows += [("rbi", d, t) for d, t in listed(RBI, "10:00") if inside(d)]
    return sorted(rows, key=lambda r: (r[1], r[0]))


def main(out: str) -> None:
    rows = collect()
    count = Counter((k, d.year) for k, d, _ in rows)
    years = range(FIRST.year, LAST.year + 1)
    print("kind " + " ".join(str(y) for y in years))
    for kind in (*ALFRED_IDS, "fed", "oil", "rbi"):
        print(f"{kind:5}" + " ".join(f"{count[(kind, y)]:4}" for y in years))
        if not all(count[(kind, y)] for y in years):
            raise RuntimeError(f"{kind}: a year has no release, so its source was not read properly")
    print("oil releases without a time:", sum(k == "oil" and not t for k, _, t in rows))
    with open(out, "w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(("kind", "date", "time"))
        w.writerows((k, d.isoformat(), t) for k, d, t in rows)


if __name__ == "__main__":
    main(sys.argv[1])
