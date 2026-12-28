"""Temporary: Anji's ATM put test through the agent with the repo's keys. Prints no keys."""
import os, sys, time
sys.path.insert(0, "services/engine")
from engine import qa_agent
keys = {k: os.environ[k] for k in ("GEMINI_API_KEY", "GROQ_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID") if os.environ.get(k)}
print("KEYS", sorted(keys))
chat = [
    {"role": "user", "content": "Now, we do one thing that sell an nifty50 put option at the strike at 12:30 PM and buy back it at 1:30 PM. So it was a Put at the money Put test it on the 2020 Jan, first to 2024, December."},
    {"role": "assistant", "content": "Do you want to use the nearest (front-month) expiry each day for the ATM put, or a specific expiry date for the whole period?"},
    {"role": "user", "content": "Yes it should be the nearest expiry"},
]
t = time.time(); r = qa_agent.ask(chat, keys)  # run 4
print(f"\n===== ok={r['ok']} providers={r.get('providers')} {time.time()-t:.0f}s")
print(r.get("text") or r.get("error"))
for s in r["steps"]:
    print("--", s["tool"], s["ok"], (s.get("error") or "")[:300], {k: v for k, v in (s.get("args") or {}).items() if k != "code"})
    if s["tool"] == "run_python": print(s["result"]["code"][:4000]); print(">>", s["result"]["output"][:3000])
    elif s["ok"]: print(">>", str(s.get("result"))[:300])
print("RESTING", {k: round(v - time.time()) for k, v in qa_agent.RESTING.items()})
