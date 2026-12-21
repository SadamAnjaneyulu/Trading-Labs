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


for u, ex, year in (("NIFTY", "NSE", 2020), ("NIFTY", "NSE", 2020), ("NIFTY", "NSE", 2021), ("SENSEX", "BSE", 2021),
                    ("SENSEX", "BSE", 2022), ("SENSEX", "BSE", 2023), ("BANKNIFTY", "NSE", 2026)):
    code, data, _ = get("/historical/expiries", exchange=ex, underlying_symbol=u, year=year)
    e = (data.get("payload") or {}).get("expiries") or []
    print(f"## expiries {u} {year}: http {code} count {len(e)} {e[:8]} ... {e[-3:]}", str(data.get("error") or "")[:120])
code, data, _ = get("/historical/expiries", exchange="NSE", underlying_symbol="NIFTY", year=2020, month=12)
print("NIFTY 2020-12 by month:", code, (data.get("payload") or {}).get("expiries"), str(data.get("error") or "")[:120])
# how long one contract's history is, walking back from expiry
for sym, ex, start, end in (("NSE-BANKNIFTY-31Dec20-31000-CE", "NSE", "2020-12-01", "2020-12-30"),
                            ("NSE-BANKNIFTY-31Dec20-FUT", "NSE", "2020-10-02", "2020-10-31"),
                            ("NSE-BANKNIFTY-31Dec20-FUT", "NSE", "2020-09-02", "2020-10-01")):
    candles(f"{sym} {start}..{end}", sym, start + " 00:00:00", end + " 23:59:59", segment="FNO", exchange=ex, show=2)
