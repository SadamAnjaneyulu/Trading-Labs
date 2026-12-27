"""Temporary: which Gemini models answer on this key, then Anji's 12:30 to 13:30 question through the agent.
Prints no keys."""
import json, os, sys, time, urllib.request
sys.path.insert(0, "services/engine")
key = os.environ["GEMINI_API_KEY"]
def get(url, body=None):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body else None,
                                 headers={"x-goog-api-key": key, "content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, (e.read()[:200]).decode("utf8", "replace")
    except Exception as e: return 0, str(e)[:200]
st, lst = get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200")
names = [m["name"].split("/")[1] for m in (lst.get("models", []) if isinstance(lst, dict) else [])
         if "generateContent" in m.get("supportedGenerationMethods", [])]
print("MODELS", st, [n for n in names if n.startswith("gemini")])
probe = [] if os.environ.get("SKIP_PROBE") else [n for n in names if n.startswith("gemini") and not any(x in n for x in ("tts", "image", "embedding", "live", "audio"))]
for n in probe:
    st, r = get(f"https://generativelanguage.googleapis.com/v1beta/models/{n}:generateContent",
                {"contents": [{"parts": [{"text": "Reply with the word ok."}]}]})
    print("PROBE", n, st, "" if st == 200 else str(r)[:140])
    time.sleep(1)
if os.environ.get("ONLY_PROBE"): sys.exit()
from engine import qa_agent
keys = {k: os.environ[k] for k in ("GEMINI_API_KEY", "GROQ_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID") if os.environ.get(k)}
q = "How nifty50 behaves from 12:30pm to 1:30pm"
for prov in os.environ.get("RUN_PROVIDERS", "all").split(","):
    k = keys if prov == "all" else {kk: v for kk, v in keys.items() if kk in qa_agent.PROVIDERS[prov][2]}
    t = time.time(); r = qa_agent.ask([{"role": "user", "content": q}], k)
    print(f"\n===== {prov}: ok={r['ok']} by={r.get('provider')}/{r.get('model')} {time.time()-t:.0f}s")
    print(r.get("text") or r.get("error"))
    for s in r["steps"]:
        print("--", s["tool"], s["ok"], (s.get("error") or "")[:200])
        if s["tool"] == "run_python": print(s["result"]["code"][:3000]); print(">>", s["result"]["output"][:2500])
# run 3
# run 4
