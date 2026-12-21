"""Temporary: what Groww really returns. Removed before the pull request."""
import collections, csv, hashlib, io, json, os, time, urllib.error, urllib.parse, urllib.request

BASE = "https://api.groww.in/v1"


def send(method, url, headers=None, body=None):
    req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


key, secret = os.environ["GROWW_API_KEY"].strip(), os.environ["GROWW_API_SECRET"].strip()
ts = str(int(time.time()))
code, _, raw = send("POST", BASE + "/token/api/access",
                    {"Authorization": "Bearer " + key, "Content-Type": "application/json", "Accept": "application/json"},
                    json.dumps({"key_type": "approval", "timestamp": ts,
                                "checksum": hashlib.sha256((secret + ts).encode()).hexdigest()}).encode())
out = json.loads(raw or b"{}")
token = out.get("token") or (out.get("payload") or {}).get("token")
if token:
    print("::add-mask::" + token)
print("token: http", code, "fields", sorted(out), "got token:", bool(token),
      "expiry:", out.get("expiry") or (out.get("payload") or {}).get("expiry"))
if not token:
    print("token error:", json.dumps(out.get("error") or out.get("message"))[:300])
    raise SystemExit(1)
H = {"Authorization": "Bearer " + token, "Accept": "application/json", "X-API-VERSION": "1.0"}


def get(path, **q):
    time.sleep(1.0)
    code, headers, raw = send("GET", f"{BASE}{path}?{urllib.parse.urlencode(q)}", H)
    try:
        data = json.loads(raw)
    except ValueError:
        data = {"raw": raw[:200].decode(errors="replace")}
    limits = {k: v for k, v in headers.items() if "limit" in k.lower() or k.lower() == "retry-after"}
    return code, data, limits


def candles(label, symbol, start, end, segment="CASH", exchange="NSE", interval="1minute", show=4):
    code, data, limits = get("/historical/candles", exchange=exchange, segment=segment, groww_symbol=symbol,
                             start_time=start, end_time=end, candle_interval=interval)
    p = data.get("payload") or {}
    c = p.get("candles") or []
    print(f"\n## {label}: http {code} {data.get('status')} rows {len(c)} payload fields {sorted(p)}",
          "limits" if limits else "", limits or "")
    if data.get("error"):
        print("error:", data["error"])
    if not c:
        return
    days = collections.Counter(str(r[0])[:10] for r in c)
    print("days", len(days), "bars/day", sorted(collections.Counter(days.values()).items()))
    print("first", c[:show])
    print("last", c[-show:])
    last_day = max(days)
    times = [str(r[0])[11:16] for r in c if str(r[0]).startswith(last_day)]
    print("first/last time", times[0], times[-1], "| before 09:15:", sum(t < "09:15" for t in times),
          "| 15:15-15:29:", sum("15:15" <= t < "15:30" for t in times), "| 15:30 on:", sum(t >= "15:30" for t in times))
    print("null-price rows", sum(any(v is None for v in r[1:5]) for r in c),
          "| row widths", sorted({len(r) for r in c}), "| timestamp type", type(c[0][0]).__name__)


for sym, ex in (("NSE-NIFTY", "NSE"), ("NSE-BANKNIFTY", "NSE"), ("BSE-SENSEX", "BSE"), ("NSE-RELIANCE", "NSE")):
    candles(sym + " 1m 2026-12-18", sym, "2026-12-18 00:00:00", "2026-12-18 23:59:59", exchange=ex)
for sym in ("NSE-NIFTY", "NSE-RELIANCE"):
    candles(sym + " 1m Jan 2020", sym, "2020-01-01 09:00:00", "2020-01-10 16:00:00")
candles("RELIANCE 1m closing-auction period", "NSE-RELIANCE", "2026-10-15 09:00:00", "2026-10-15 16:00:00")
candles("RELIANCE daily Dec", "NSE-RELIANCE", "2026-12-07 00:00:00", "2026-12-18 23:59:59", interval="1day", show=12)
candles("NIFTY daily 2020", "NSE-NIFTY", "2020-01-01 00:00:00", "2020-01-15 23:59:59", interval="1day", show=3)
candles("RELIANCE 31 days of 1m", "NSE-RELIANCE", "2026-10-01 00:00:00", "2026-11-01 23:59:59", show=1)

for underlying, ex, year in (("NIFTY", "NSE", 2020), ("BANKNIFTY", "NSE", 2020), ("SENSEX", "BSE", 2020),
                             ("NIFTY", "NSE", 2026), ("SENSEX", "BSE", 2023)):
    code, data, _ = get("/historical/expiries", exchange=ex, underlying_symbol=underlying, year=year)
    e = (data.get("payload") or {}).get("expiries") or []
    print(f"\n## expiries {underlying} {year}: http {code} count {len(e)} {e[:4]} ... {e[-3:]}", data.get("error") or "")
    if not e or year == 2026:
        continue
    expiry = e[-1]
    code, data, _ = get("/historical/contracts", exchange=ex, underlying_symbol=underlying, expiry_date=expiry)
    c = (data.get("payload") or {}).get("contracts") or []
    futs = [x for x in c if x.endswith("FUT")]
    opts = sorted(x for x in c if x.endswith(("CE", "PE")))
    print(f"contracts {underlying} {expiry}: http {code} total {len(c)} futures {futs} options {len(opts)}",
          opts[:2], opts[-2:], data.get("error") or "")
    for sym in (futs[:1] + opts[len(opts) // 2:][:1]):
        candles(f"expired {sym}", sym, f"{expiry} 09:00:00", f"{expiry} 16:00:00", segment="FNO", exchange=ex, show=2)

code, _, raw = send("GET", "https://growwapi-assets.groww.in/instruments/instrument.csv")
rows = list(csv.DictReader(io.StringIO(raw.decode("utf-8", errors="replace"))))
print(f"\n## instruments: http {code} rows {len(rows)} columns {list(rows[0]) if rows else []}")
eq = [r for r in rows if r.get("exchange") == "NSE" and r.get("segment") == "CASH" and r.get("instrument_type") == "EQ"]
print("NSE cash EQ rows", len(eq), "by series", collections.Counter(r.get("series") for r in eq).most_common(12))
print("isin prefix", collections.Counter((r.get("isin") or "")[:3] for r in eq).most_common(5))
for r in rows:
    if r.get("trading_symbol") in ("NIFTY", "BANKNIFTY", "SENSEX", "RELIANCE", "M&M") and r.get("segment") == "CASH":
        print({k: r[k] for k in ("exchange", "trading_symbol", "groww_symbol", "instrument_type", "series", "isin")})

print("\n## burst: 30 small requests with no pause")
codes, t0, seen = [], time.time(), {}
for _ in range(30):
    code, headers, raw = send("GET", BASE + "/historical/candles?" + urllib.parse.urlencode(dict(
        exchange="NSE", segment="CASH", groww_symbol="NSE-NIFTY", start_time="2026-12-18 09:15:00",
        end_time="2026-12-18 09:20:00", candle_interval="1minute")), H)
    codes.append(code)
    if code != 200 and code not in seen:
        seen[code] = (raw[:200], {k: v for k, v in headers.items() if "limit" in k.lower() or k.lower() == "retry-after"})
print("codes", collections.Counter(codes), "seconds", round(time.time() - t0, 1), "first refusal at",
      next((i for i, c in enumerate(codes) if c != 200), None), seen)
