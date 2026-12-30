"""Nifty 50 and Nifty Next 50 replacements, read from NSE Indices' own press releases.

Run once in Actions (niftyindices.com is not reachable from every machine): it prints the dates and symbols it read
from each release and the text of the two sections, so a person can check them before the list is frozen in
engine/data/forced_flow_events.json. Nothing is written to the lake.

Run: python -m engine.forced_flow_events
"""
from __future__ import annotations

import io
import json
import re
import sys
import urllib.request
from datetime import datetime

BASE = "https://www.niftyindices.com/Press_Release/"
# Scheduled semi-annual reviews whose changes took effect before 18 Nov 2024. Feb 2020 is printed but is not used:
# its date was moved after the announcement (Nifty 50 brought forward to 18 Mar 2020, the rest made void).
RELEASES = ["ind_prs25022019.pdf", "ind_prs28082019.pdf", "ind_prs18022020.pdf", "ind_prs10062020.pdf",
            "ind_prs20082020.pdf", "ind_prs23022021.pdf", "ind_prs23082021.pdf", "ind_prs24022022_1.pdf",
            "ind_prs01092022.pdf", "ind_prs17022023_1.pdf", "ind_prs17082023.pdf", "ind_prs28022024.pdf",
            "ind_prs23082024.pdf"]
EXAM_RELEASES = ["ind_prs21022025.pdf", "ind_prs22082025.pdf", "ind_prs23022026.pdf", "ind_prs10082026.pdf"]
DATES = re.compile(r"effective\s+from\s+([A-Z][a-z]+\s+\d{1,2},\s*\d{4})\s*\(\s*close\s+of\s+([A-Z][a-z]+\s+\d{1,2},\s*\d{4})",
                   re.S)
HEAD = re.compile(r"(?:^|\n)\s*(?:\*\*)?\s*(?:\d+\)|[a-z]\))\s*(?:\*\*)?\s*(NIFTY\s*50|NIFTY\s*Next\s*50)\b(?!\s*(?:Equal|Value|Arbitrage))",
                  re.I)
NEXT_HEAD = re.compile(r"\n\s*(?:\d+\)|[a-z]\))\s", re.I)
ROW = re.compile(r"^\s*\d+\s+.+?\s([A-Z0-9][A-Z0-9&\-]{1,19})\s*\*?\s*$", re.M)


def _day(text: str) -> str:
    return datetime.strptime(" ".join(text.replace(",", ", ").split()).replace(" ,", ","), "%B %d, %Y").date().isoformat()


def _symbols(part: str) -> list[str]:
    return [m.group(1) for m in ROW.finditer(part)]


def parse(text: str) -> dict:
    m = DATES.search(text)
    out = {"effective": _day(m.group(1)) if m else None, "close_of": _day(m.group(2)) if m else None, "sections": {}}
    for h in HEAD.finditer(text):
        name = "N50" if "next" not in h.group(1).lower() else "NN50"
        if name in out["sections"]:
            continue
        rest = text[h.end():]
        stop = NEXT_HEAD.search(rest)
        body = rest[:stop.start()] if stop else rest[:4000]
        low = body.lower()
        i, j = low.find("excluded"), low.find("included")
        ex = body[i:j] if 0 <= i < j else (body[i:] if i >= 0 else "")
        inc = body[j:] if j >= 0 else ""
        out["sections"][name] = {"excluded": _symbols(ex), "included": _symbols(inc), "text": body[:2500]}
    return out


def fetch(name: str) -> bytes:
    req = urllib.request.Request(BASE + name, headers={"User-Agent": "Mozilla/5.0 (compatible; trading-labs-research/1.0)"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def main() -> int:
    from pypdf import PdfReader
    results = {}
    for name in (EXAM_RELEASES if sys.argv[1:] == ["exam"] else RELEASES):
        try:
            pdf = PdfReader(io.BytesIO(fetch(name)))
            text = "\n".join((p.extract_text() or "") for p in pdf.pages[:12])
        except Exception as e:                                   # print and go on: a person checks every release
            print(f"== {name}: could not read ({e})")
            continue
        d = re.search(r"ind_prs(\d{2})(\d{2})(\d{4})", name)
        r = parse(text)
        r["announced"] = f"{d.group(3)}-{d.group(2)}-{d.group(1)}"
        results[name] = r
        print(f"== {name} announced {r['announced']} effective {r['effective']} close of {r['close_of']}")
        for k, s in r["sections"].items():
            print(f"   {k} out {s['excluded']} in {s['included']}")
            print("   --- text ---\n" + "\n".join("   | " + x for x in s["text"].splitlines()[:60]))
    print("JSON " + json.dumps({k: {**v, "sections": {s: {"excluded": x["excluded"], "included": x["included"]}
                                                       for s, x in v["sections"].items()}} for k, v in results.items()}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
