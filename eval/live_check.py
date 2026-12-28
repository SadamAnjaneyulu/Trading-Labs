"""Temporary: Anji's 15 minute put and call grid through the agent with the repo's keys. Prints no keys."""
import os, sys, time
sys.path.insert(0, "services/engine")
from engine import qa_agent
keys = {k: os.environ[k] for k in ("GEMINI_API_KEY", "GROQ_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID") if os.environ.get(k)}
chat = [{"role": "user", "content": "Bro, I told you for interval, not a continuation from 9:15 to 3:30. Mean, for example, 9:15 to 9:30, you sell at 9:15 and buy it at 9:30. Like that. Again, you sell at 9:30 and buy it at 9:45. Again, you sell at 9:45 and buy it at 10. Like that, continuation till 3:30. What is the individual returns for each 15 minutes? All the metrics for each 15 minutes. Sell the at the money put, and separately the at the money call, nearest expiry, 2020-01-01 to 2024-12-31."}]
import pathlib, tempfile
from engine.lake import Lake
ws = qa_agent.Workspace(pathlib.Path(tempfile.mkdtemp()), lake=Lake.from_env())
t = time.time()
print(qa_agent.tool_backtest_windows(ws, "g", "NIFTY", "option", "sell", "09:15", "15:30", 15, "2020-01-01", "2024-12-31", ["P", "C"]))
print("TOOL s", round(time.time() - t, 1))
t = time.time(); r = qa_agent.ask(chat, keys)
print(f"\n===== ok={r['ok']} providers={r.get('providers')} {time.time()-t:.0f}s")
print(r.get("text") or r.get("error"))
for s in r["steps"]:
    print("--", s["tool"], s["ok"], (s.get("error") or "")[:300], {k: v for k, v in (s.get("args") or {}).items() if k != "code"})


# run 2
