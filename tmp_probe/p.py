from collections import Counter
from datetime import date
from engine import groww_history as gh
api = gh.GrowwApi.from_env(per_second=3)
def c(sym, a, b, seg="CASH", ex="NSE", iv="1minute"):
    r = api.get("historical/candles", gh._candle_params(ex, seg, sym, a, b, iv))
    rows = gh._rows(r)
    n = Counter(x[0] for x in rows)
    twice = [t for t, k in n.items() if k > 1]
    differ = sum(len({str(x[1:]) for x in rows if x[0] == t}) > 1 for t in twice[:50])
    print(sym, a, b, iv, "rows", len(rows), "repeated minutes", len(twice), "differing (of first 50)", differ,
          "first", rows[:1], "none" if r is None else "")
    if twice:
        print("  sample", [x for x in rows if x[0] == twice[0]][:3])
for s in ("NSE-NIFTY", "NSE-BANKNIFTY"):
    c(s, date(2020, 1, 20), date(2020, 1, 29))
for y in (2020, 2021, 2022, 2023):
    for m in (1, 7):
        c("BSE-SENSEX", date(y, m, 1), date(y, m, 10), ex="BSE")
c("BSE-SENSEX", date(2020, 1, 1), date(2020, 6, 25), ex="BSE", iv="1day")
for u in ("NIFTY", "BANKNIFTY"):
    got = api.get("historical/contracts", {"exchange": "NSE", "underlying_symbol": u, "expiry_date": "2026-12-29"})
    print(u, "2026-12-29 non-option contracts", [x for x in got["contracts"] if not x.endswith(("CE", "PE"))], len(got["contracts"]))
    print(" instrument list futures", [x for e, l in gh.listed_now(api.instruments(), u).items() for x in l if x.endswith("FUT")])
    c(f"NSE-{u}-29Dec26-FUT", date(2026, 12, 12), date(2026, 12, 21), "FNO")
