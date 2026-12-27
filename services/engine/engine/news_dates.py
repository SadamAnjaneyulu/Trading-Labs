"""The release days the news test (news_study.py) uses, built from their publishers' pages before any price is read.

CPI, jobs, PPI, GDP   publication days from ALFRED (the St. Louis Fed's record of when each release came out), 08:30
                      New York. NOT_RELEASES lists the days in that record that only revise old figures. LATE lists
                      December 2026, newer than ALFRED's copy, from bls.gov and bea.gov.
Fed                   the scheduled rate decisions, 14:00 New York, each checked against federalreserve.gov.
Oil                   EIA's Weekly Petroleum Status Report archive, 10:30 New York on Wednesdays. A holiday shifted
                      release (not a Wednesday) has no time here and is not tested.
RBI                   policy days. 10:00 India time is the usual time and was not read off each release, except
                      22 May 2020 (10:00), 6 August 2020 (12:00) and 4 May 2022 (14:00). 6 February 2020 is left out:
                      its time was not confirmed.

The pages were read on 27 December 2026 (ALFRED did not answer GitHub's machines, so they are saved first).
Run: python -m engine.news_dates FOLDER engine/news_releases.csv
     FOLDER holds cpi.txt jobs.txt ppi.txt gdp.txt (ALFRED), fed.txt (both Fed pages) and oil.txt (EIA's archive).
"""
from __future__ import annotations

import csv
import re
import sys
from collections import Counter
from datetime import date
from pathlib import Path

FIRST, LAST = date(2020, 1, 1), date(2026, 12, 26)
MONTHLY = ("cpi", "jobs", "ppi", "gdp")
NOT_RELEASES = {
    "cpi": "2020-02-11 2021-02-08 2022-02-08 2023-02-10 2024-02-09",
    "jobs": "2020-05-11 2024-01-10 2024-08-21",
    "ppi": "2020-02-14 2021-02-12 2022-02-11 2023-02-14 2024-02-14",
    "gdp": "2020-09-16 2020-11-03 2021-08-06 2021-08-20 2021-09-24 2021-10-29 2022-10-06 2023-11-17 2024-10-02",
}
LATE = {"cpi": "2026-12-10", "jobs": "2026-12-04", "ppi": "2026-12-15", "gdp": "2026-12-23"}
FED = {2020: "0129 0429 0610 0729 0916 1105 1216", 2021: "0127 0317 0428 0616 0728 0922 1103 1215",
       2022: "0126 0316 0504 0615 0727 0921 1102 1214", 2023: "0201 0322 0503 0614 0726 0920 1101 1213",
       2024: "0131 0320 0501 0612 0731 0918 1107 1218", 2025: "0129 0319 0507 0618 0730 0917 1029 1210",
       2026: "0128 0318 0429 0617 0729 0916 1028 1209"}
# Times: the usual 10:00, except 22 May 2020 and 4 May 2022 (confirmed 10:00 and 14:00) and 6 August 2020 (12:00).
RBI = {2020: "0327 0522 0806@12:00 1009 1204", 2021: "0205 0407 0604 0806 1008 1208",
       2022: "0210 0408 0504@14:00 0608 0805 0930 1207", 2023: "0208 0406 0608 0810 1006 1208",
       2024: "0208 0405 0607 0808 1009 1206", 2025: "0207 0409 0606 0806 1001 1205",
       2026: "0206 0408 0605 0805 1007 1204"}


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


def collect(text) -> list[tuple[str, date, str]]:
    """text(name) -> the saved page: cpi, jobs, ppi, gdp, fed, oil."""
    rows = []
    for kind in MONTHLY:
        found = set(alfred_days(text(kind)))
        extra = {date.fromisoformat(x) for x in NOT_RELEASES[kind].split()}
        if extra - found:
            raise RuntimeError(f"{kind}: {sorted(map(str, extra - found))} are not in the record at all")
        days = (found - extra) | {date.fromisoformat(LATE[kind])}
        rows += [(kind, d, "08:30") for d in days if inside(d)]
    pages = text("fed")
    fed = [(d, t) for d, t in listed(FED, "14:00") if inside(d)]
    missing = [str(d) for d, _ in fed if f"monetary{d:%Y%m%d}a" not in pages]
    if missing:
        raise RuntimeError(f"Fed decision days not found on federalreserve.gov: {missing}")
    rows += [("fed", d, t) for d, t in fed]
    oil = [d for d in eia_days(text("oil")) if inside(d)]
    rows += [("oil", d, "10:30" if d.weekday() == 2 else "") for d in oil]
    rows += [("rbi", d, t) for d, t in listed(RBI, "10:00") if inside(d)]
    return sorted(rows, key=lambda r: (r[1], r[0]))


def main(folder: str, out: str) -> None:
    rows = collect(lambda name: Path(folder, f"{name}.txt").read_text())
    count = Counter((k, d.year) for k, d, _ in rows)
    years = range(FIRST.year, LAST.year + 1)
    print("kind " + " ".join(str(y) for y in years))
    for kind in (*MONTHLY, "fed", "oil", "rbi"):
        print(f"{kind:5}" + " ".join(f"{count[(kind, y)]:4}" for y in years))
        if not all(count[(kind, y)] for y in years):
            raise RuntimeError(f"{kind}: a year has no release, so its source was not read properly")
    print("oil releases without a time:", sum(k == "oil" and not t for k, _, t in rows))
    with open(out, "w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(("kind", "date", "time"))
        w.writerows((k, d.isoformat(), t) for k, d, t in rows)


if __name__ == "__main__":
    main(*sys.argv[1:])
