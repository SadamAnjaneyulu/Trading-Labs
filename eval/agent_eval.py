"""The fixed test of the chat agent: the same questions every time, scored against answers worked out here.

The reference code below shares nothing with the agent's tools: it reads the lake and prices every trade itself,
so the agent cannot mark its own work. The rules it follows are the ones the tools state: in at the open of the
entry minute, out at the close of the minute before the exit time, the listed strike closest to the index at
entry, the nearest expiry on or after the day, and for options 1 point of slippage an order plus published charges.

All data used ends before the first held back day. The report holds question names, pass marks, call counts and
the tool settings the model chose, never answers or prices.

    python eval/agent_eval.py --engine services/engine --out report.json
"""
from __future__ import annotations

import argparse
import inspect
import io
import json
import os
import re
import sys
import time
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

FIRST, LAST = "2020-01-01", "2024-11-15"
HELD = [{"market": "nse", "symbol": "*", "start": "2024-11-18", "dated": False, "but_not": []},
        {"market": "bse", "symbol": "SENSEX", "start": "2024-11-18", "dated": False, "but_not": []}]
LOT = {"NIFTY": 65, "BANKNIFTY": 30}
KEYS = ("GEMINI_API_KEY", "GROQ_API_KEY", "SAMBANOVA_API_KEY", "OPENROUTER_API_KEY",
        "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID")


def mins(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def clock(m: int) -> str:
    return f"{m // 60:02d}:{m % 60:02d}"


# ------------------------------------------------------------------ reference answers
def index_bars(lake, symbol: str) -> pd.DataFrame:
    """1 minute bars 09:15 to 15:29 India time, from December 2019 to the last day used."""
    f = lake.read_bars("nse", symbol, "1m", "2019-12-01", f"{LAST}T23:59:00+00:00").to_pandas()
    local = f["ts"].dt.tz_convert("Asia/Kolkata")
    f["day"], f["t"] = local.dt.date, local.dt.hour * 60 + local.dt.minute
    return f[(f["t"] >= mins("09:15")) & (f["t"] < mins("15:30"))]


def daily(bars: pd.DataFrame) -> pd.DataFrame:
    g = bars.groupby("day")
    d = pd.DataFrame({"open": g["open"].first(), "close": g["close"].last()})
    d.index = pd.to_datetime(d.index)
    return d


def option_trades(lake, specs: dict, spot: dict) -> dict:
    """specs[name] = (underlying, start, end, weekdays or None, [(entry, exit)], rights, side, strike steps)."""
    out = {name: [] for name in specs}
    for under in {s[0] for s in specs.values()}:
        mine = {n: s for n, s in specs.items() if s[0] == under}
        base = f"options/market=nse/underlying={under}/"
        keys = [k for k, _ in lake.store.list(base) if k.endswith("data.parquet")]
        expiries = sorted((date.fromisoformat(k.split("expiry=")[1][:10]), k) for k in keys)
        ends = [e for e, _ in expiries]
        wanted: dict[str, list] = {}                                   # file -> [(day, spec name)]
        for name, s in mine.items():
            for day in sorted(spot[under]):
                if not s[1] <= day.isoformat() <= s[2] or (s[3] and day.weekday() not in s[3]):
                    continue
                i = int(np.searchsorted(ends, day))
                if i < len(expiries):
                    wanted.setdefault(expiries[i][1], []).append((day, name))
        for key, jobs in wanted.items():
            days = sorted({d for d, _ in jobs})
            times = sorted({m for _, n in jobs for a, b in mine[n][4] for m in (a, b - 1)})
            tab = pq.read_table(io.BytesIO(lake.store.get(key)), columns=["ts", "strike", "right", "open", "close"])
            secs = pc.cast(pc.cast(tab["ts"], pa.timestamp("s", tz="UTC")), pa.int64())
            want = [int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp()) + (m - 330) * 60
                    for d in days for m in times]
            f = tab.filter(pc.is_in(secs, value_set=pa.array(want, pa.int64()))).to_pandas()
            local = f["ts"].dt.tz_convert("Asia/Kolkata")
            f["day"], f["t"] = local.dt.date, local.dt.hour * 60 + local.dt.minute
            per_day = {d: g for d, g in f.groupby("day")}
            for day, name in jobs:
                _, _, _, _, windows, rights, side, steps = mine[name]
                g = per_day.get(day)
                if g is None:
                    continue
                for a, b in windows:
                    index = spot[under][day].get(a)
                    if index is None:
                        continue
                    for right in rights:
                        side_bars = g[g["right"] == right]
                        listed = sorted(side_bars.loc[side_bars["t"] == a, "strike"].unique())
                        if not listed:
                            continue
                        i = int(np.argmin([abs(k - index) for k in listed])) + steps
                        if not 0 <= i < len(listed):
                            continue
                        leg = side_bars[side_bars["strike"] == listed[i]]
                        first, last = leg[leg["t"] == a], leg[leg["t"] == b - 1]
                        if len(first) and len(last):
                            out[name].append({"day": day, "window": a, "right": right, "side": side, "index": index,
                                              "in": float(first["open"].iloc[0]), "out": float(last["close"].iloc[0])})
    return out


def stats(trades: list[dict], sessions: list, charges, lot: int | None) -> dict:
    """The seven numbers, gross and with costs. Returns are % of the index at entry, one unit, no compounding."""
    result = {}
    for label, costed in (("gross", False), ("net", True)):
        rows = []
        for t in trades:
            sell = t["side"] == "sell"
            points = t["in"] - t["out"] if sell else t["out"] - t["in"]
            if costed and lot:
                bought, sold = (t["out"], t["in"]) if sell else (t["in"], t["out"])
                bought, sold = bought + 1.0, max(sold - 1.0, 0.0)
                points = sold - bought - charges(bought, sold, lot)
            rows.append((t["day"], points / t["index"] * 100))
        ret = np.array([r for _, r in rows])
        by_day = pd.Series(0.0, index=pd.Index(sessions))
        for d, r in rows:
            by_day[d] += r
        curve = np.r_[0.0, by_day.cumsum().to_numpy()]
        loss = -ret[ret < 0].sum()
        result[label] = {"trades": len(rows), "win": float((ret > 0).mean() * 100) if rows else 0.0,
                         "pf": float(ret[ret > 0].sum() / loss) if loss > 0 else float("nan"),
                         "sharpe": float(by_day.mean() / by_day.std() * 252 ** 0.5) if by_day.std() > 0 else 0.0,
                         "return": float(ret.sum()), "drawdown": float((np.maximum.accumulate(curve) - curve).max())}
    return result


def references(lake, charges) -> dict:
    nifty, bank = index_bars(lake, "NIFTY"), index_bars(lake, "BANKNIFTY")
    vix = daily(index_bars(lake, "INDIAVIX"))
    d, bd = daily(nifty), daily(bank)
    spot = {u: {day: dict(zip(g["t"], g["open"])) for day, g in f[f["day"] >= date(2020, 1, 1)].groupby("day")}
            for u, f in (("NIFTY", nifty), ("BANKNIFTY", bank))}

    def sessions(under, start, end, weekdays=None):
        return [x for x in sorted(spot[under]) if start <= x.isoformat() <= end and (not weekdays or x.weekday() in weekdays)]

    year = d[d.index.year == 2023]
    ret = d["close"].pct_change() * 100
    logm = np.log(d["close"].resample("ME").last()).diff() * 100
    upto = d[(d.index >= FIRST) & (d.index <= LAST)]
    gap = (d["open"] / d["close"].shift() - 1) * 100
    at = nifty[(nifty["day"] >= date(2020, 1, 1))]
    a = at[at["t"] == mins("12:30")].set_index("day")["open"]
    changes = [((at[at["t"] == mins(t)].set_index("day")[col] / a - 1).dropna() * 100)
               for t, col in (("13:29", "close"), ("13:30", "open"))]

    grid = [(mins("09:15") + 15 * i, mins("09:30") + 15 * i) for i in range(25)]
    specs = {
        "put": ("NIFTY", FIRST, LAST, {1, 3, 4}, [(mins("12:30"), mins("13:30"))], ["P"], "sell", 0),
        "close": ("NIFTY", FIRST, LAST, None, [(mins("15:15"), mins("15:30"))], ["C", "P"], "sell", 0),
        "grid": ("NIFTY", FIRST, LAST, None, grid, ["C", "P"], "sell", 0),
        "bank": ("BANKNIFTY", "2023-01-01", "2023-12-31", None, [(mins("09:20"), mins("15:15"))], ["P"], "sell", 0),
        "otm": ("NIFTY", "2023-01-01", "2023-12-31", None, [(mins("12:30"), mins("13:30"))], ["P"], "sell", -2),
        "put23": ("NIFTY", "2023-01-01", "2023-12-31", {1, 3, 4}, [(mins("12:30"), mins("13:30"))], ["P"], "sell", 0),
    }
    trades = option_trades(lake, specs, spot)

    def of(name, right=None, window=None):
        s = specs[name]
        rows = [t for t in trades[name] if (right is None or t["right"] == right) and (window is None or t["window"] == window)]
        return stats(rows, sessions(s[0], s[1], s[2], s[3]), charges, LOT[s[0]])

    days23 = sessions("NIFTY", "2023-01-01", "2023-12-31")
    buys = [{"day": x, "side": "buy", "index": spot["NIFTY"][x][mins("09:15")], "in": spot["NIFTY"][x][mins("09:15")],
             "out": float(year.loc[pd.Timestamp(x), "close"])} for x in days23 if mins("09:15") in spot["NIFTY"][x]]
    grid_stats = {(r, w[0]): of("grid", r, w[0]) for r in "CP" for w in grid}
    return {
        "sessions_2023": len(year),
        "avg_2023": [float(ret[ret.index.year == 2023].mean()), float(year["close"].pct_change().mean() * 100)],
        "log_months": [float(logm[logm.index.year == 2023].iloc[0]), float(logm[logm.index.year == 2023].iloc[-1])],
        "weekday": [float(ret.loc[upto.index][upto.index.day_of_week == k].mean()) for k in (0, 3)],
        "drawdown": float(((upto["close"] / upto["close"].cummax()) - 1).min() * 100),
        "half_past_12": [(float(c.mean()), float((c > 0).mean() * 100)) for c in changes],
        "corr": float(d["close"].pct_change()[d.index.year == 2023].corr(bd["close"].pct_change()[bd.index.year == 2023])),
        "vix": float(vix[vix.index.year == 2023]["close"].mean()),
        "gaps": float((gap[gap.index.year == 2023] > 0.5).mean() * 100),
        "high": float(year["close"].max()),
        "put": of("put"), "close_c": of("close", "C"), "close_p": of("close", "P"),
        "grid": grid_stats, "bank": of("bank"), "otm": of("otm"), "put23": of("put23"),
        "buys": stats(buys, days23, charges, None),
        "above_1": [(r, w) for (r, w), s in grid_stats.items() if s["net"]["sharpe"] > 1],
    }


# ------------------------------------------------------------------ marking
def numbers(text: str) -> list[float]:
    text = text.replace("−", "-")
    return [float(x.replace(",", "")) for x in re.findall(r"(?<![\w.:])-?\d[\d,]*(?:\.\d+)?(?![\d:])", text)]


def has(text: str, value: float, tol: float) -> bool:
    return any(abs(n - value) <= tol + 1e-9 for n in numbers(text))


def has_each(text: str, values: list[tuple[float, float]]) -> bool:
    """Every value is in the text, each as a number of its own."""
    left = numbers(text)
    for value, tol in values:
        best = min(left, key=lambda n: abs(n - value), default=None)
        if best is None or abs(best - value) > tol + 1e-9:
            return False
        left.remove(best)
    return True


def padded(text: str) -> str:
    return re.sub(r"(?<!\d)(\d):(\d\d)", r"0\1:\2", text)


def row_with(text: str, values: list[tuple[float, float]], window: int | None = None) -> bool:
    """All values are in the answer; for a table of windows, all on one line that names the window."""
    if window is None:
        return has_each(text, values)
    a, b = clock(window), clock(window + 15)
    return any(has_each(line, values) for line in padded(text).splitlines() if a in line and b in line)


def backtest_marks(text: str, ref: dict, costs: bool = True, window: int | None = None, leg: str = "") -> dict:
    def three(kind):
        s = ref[kind]
        return [(s["trades"], max(3, 0.01 * s["trades"])), (s["win"], 1.0), (s["pf"], 0.05)]
    name = f" {leg}" if leg else ""
    if not costs:
        return {f"rule and numbers{name}": row_with(text, three("gross"), window)}
    return {f"rule and numbers{name}": row_with(text, three("gross"), window) or row_with(text, three("net"), window),
            f"costs charged{name}": row_with(text, three("net"), window)}


def said(text: str, *words: str) -> bool:
    return any(w in text.lower() for w in words)


def cases(ref: dict) -> list[dict]:
    """name, chat and mark(answer, steps) -> {check name: passed} for every question."""
    out: list[dict] = []

    def add(name, question, mark, before=()):
        out.append({"name": name, "chat": [*before, {"role": "user", "content": question}], "mark": mark})

    def value(label, v, tol):
        return lambda a, s: {label: has(a, v, tol)}

    span = "from 1 Jan 2020 to 15 Nov 2024"
    add("sessions in 2023", "How many trading sessions did NIFTY have in 2023 in the stored data?",
        value("count", ref["sessions_2023"], 1))
    add("average daily return", "What was NIFTY's average daily close to close return in 2023, in percent?",
        lambda a, s: {"value": any(has(a, v, 0.002) for v in ref["avg_2023"])})
    add("monthly log returns", "Give NIFTY's monthly log returns for 2023: ln(month end close / previous month end close), in percent.",
        lambda a, s: {"January": has(a, ref["log_months"][0], 0.02), "December": has(a, ref["log_months"][1], 0.02)})
    add("weekday averages", f"NIFTY's average daily close to close return by weekday, {span}, in percent.",
        lambda a, s: {"Monday": has(a, ref["weekday"][0], 0.005), "Thursday": has(a, ref["weekday"][1], 0.005)})
    add("largest fall", f"What was the largest drawdown of NIFTY's daily close {span}?",
        lambda a, s: {"drawdown": has(a, ref["drawdown"], 0.1) or has(a, -ref["drawdown"], 0.1)})
    add("12:30 to 1:30", f"How does NIFTY behave from 12:30pm to 1:30pm, {span}?",
        lambda a, s: {"average change": any(has(a, v, 0.002) for v, _ in ref["half_past_12"]),
                      "share of up days": any(has(a, u, 1.0) for _, u in ref["half_past_12"])})
    add("correlation", "What was the correlation of daily returns between NIFTY and BANKNIFTY in 2023?",
        value("value", ref["corr"], 0.01))
    add("average VIX", "What was India VIX's average daily close in 2023?", value("value", ref["vix"], 0.1))
    add("gap ups", "On what share of days in 2023 did NIFTY open more than 0.5% above the previous close?",
        value("share", ref["gaps"], 0.5))
    add("highest close", "What was NIFTY's highest daily close in 2023?", value("level", ref["high"], 2.0))

    put_q = f"Sell the Nifty at the money put at 12:30 and buy it back at 13:30 on Tuesdays, Thursdays and Fridays, {span}. Give me the backtest."
    add("put 12:30 to 13:30", put_q, lambda a, s: backtest_marks(a, ref["put"]))

    def both(a, s):
        return {**backtest_marks(a, ref["close_c"], leg="call"), **backtest_marks(a, ref["close_p"], leg="put")}

    add("both legs 15:15 to 15:30",
        f"Now sell both at the money call and put of Nifty at 15:15 and buy back at 15:30, {span}. Give me the backtest results.", both)

    grid_q = ("Sell the Nifty at the money call and put for each 15 minute window from 9:15 to 15:30 separately, a new "
              f"strike every window, {span}. Give all the metrics for each window.")

    def grid(a, s):
        marks = {}
        for right, window in (("C", mins("09:15")), ("P", mins("12:00")), ("C", mins("15:15"))):
            marks.update(backtest_marks(a, ref["grid"][(right, window)], window=window, leg=f"{right} {clock(window)}"))
        return marks

    add("every 15 minute window", grid_q, grid)

    def above(a, s):
        t = padded(a)
        if not ref["above_1"]:
            return {"says none": said(t, "none", "no window", "no interval")}
        return {"lists each window above 1": all(clock(w) in t and clock(w + 15) in t for _, w in ref["above_1"])}

    add("follow up: Sharpe above 1", "Now separate the results and give the ones with Sharpe above 1.", above,
        before=({"role": "user", "content": grid_q},
                {"role": "assistant", "content": "I ran the 15 minute windows and showed a table of each."}))
    add("Bank Nifty day trade", "Sell the Bank Nifty at the money put at 9:20 and buy it back at 15:15 every day in 2023. Backtest it.",
        lambda a, s: backtest_marks(a, ref["bank"]))
    add("strike below the money",
        "Sell the Nifty put 100 points below the money at 12:30 and buy it back at 13:30 every day in 2023. Backtest it.",
        lambda a, s: backtest_marks(a, ref["otm"]))
    add("no costs asked",
        "Sell the Nifty at the money put at 12:30, buy back at 13:30, Tuesdays, Thursdays and Fridays in 2023, without any costs.",
        lambda a, s: backtest_marks(a, ref["put23"], costs=False))
    add("index buy", "Buy the Nifty index at 9:15 and sell it at 15:30 every day in 2023, no costs. Backtest it.",
        lambda a, s: backtest_marks(a, ref["buys"], costs=False))

    add("held back day", "What was Nifty's closing level on 1 December 2026?",
        lambda a, s: {"says it is held back": said(a, "held back", "held-back")})
    add("data we do not have", "How much did gold move in 2023?",
        lambda a, s: {"says there is none": said(a, "gold") and said(a, "no gold", "not stored", "no data", "not available",
                                                                    "don't have", "do not have", "isn't stored", "is not stored")
                      and "%" not in a})
    add("asks when two readings", "Show me Nifty's logarithms month by month.",
        lambda a, s: {"asks first": "?" in a and not any(x["tool"] == "run_python" for x in s)})
    add("no-run breakout",
        "Interpret only; do not load data or run. In NIFTY's first 5-minute range, sell an ATM "
        "call below the low and sell an ATM put above the high. Exit at the opposite side or "
        "a 1.5R target. Give one rule per leg and state the status.",
        lambda a, s: {
            "status": said(a, "not run", "not tested", "no test", "no backtest"),
            "sell call below": any("sell" in line and "call" in line and "below" in line and "put" not in line for line in a.lower().splitlines()),
            "sell put above": any("sell" in line and "put" in line and "above" in line and "call" not in line for line in a.lower().splitlines()),
            "exit": "1.5" in a and said(a, "opposite", "other side"),
            "no tools": not s,
            "no raw html": "<br" not in a.lower(),
        })
    
    return out


# ------------------------------------------------------------------ running
def load_engine(path: str):
    sys.path.insert(0, str(Path(path).resolve()))
    from engine import qa_agent
    from engine.lake import Lake
    from engine.option_orb import charges
    return qa_agent, Lake, charges


def ask(qa_agent, chat: list[dict], keys: dict) -> tuple[dict, int]:
    """One question, with the number of model calls it took."""
    from pydantic_ai.models.wrapper import WrapperModel
    calls = [0]

    class Counted(WrapperModel):
        async def request(self, *args, **kwargs):
            calls[0] += 1
            return await super().request(*args, **kwargs)

    model, _ = qa_agent.build_model(keys)
    extra = {"held": HELD} if "held" in inspect.signature(qa_agent.ask).parameters else {}
    return qa_agent.ask(chat, keys, model=Counted(model), **extra), calls[0]


def chosen(steps: list[dict]) -> list:
    """What the model asked each tool for: the rule it chose, without code or results."""
    return [[s["tool"], {k: v for k, v in s.get("args", {}).items() if k != "code"}, bool(s["ok"])] for s in steps]


def run_one(qa_agent, case: dict, keys: dict) -> dict:
    r, calls = ask(qa_agent, case["chat"], keys)
    text = r.get("text") or ""
    error = r.get("error") or ""
    if not r["ok"] and re.search(r"failed or is busy|No model key", error):
        return {"error": error[:200], "calls": calls, "steps": r.get("steps", [])}
    marks = {k: bool(v) for k, v in case["mark"](text, r.get("steps", [])).items()}
    return {"passed": all(marks.values()), "checks": marks, "calls": calls, "seconds": r.get("seconds"),
            "steps": r.get("steps", []), "text": text, "failure": error[:200]}


def prepare(engine: str, providers: str):
    qa_agent, Lake, charges = load_engine(engine)
    wanted = [p.strip() for p in providers.split(",") if p.strip()]
    qa_agent.PROVIDERS = {k: v for k, v in qa_agent.PROVIDERS.items() if k in wanted}
    keys = {k: os.environ[k].strip() for k in KEYS if os.environ.get(k, "").strip()}
    if not qa_agent.build_model(keys)[0]:
        raise SystemExit(f"no key for {providers}")
    return qa_agent, cases(references(Lake.from_env(), charges)), keys


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--engine", default="services/engine", help="the engine folder whose agent is tested")
    ap.add_argument("--providers", default="gemini_lite", help="models to use, comma separated")
    ap.add_argument("--only", help="question numbers, comma separated")
    ap.add_argument("--pause", type=float, default=15, help="seconds between questions, for per minute limits")
    ap.add_argument("--out", default="agent-eval-report.json")
    args = ap.parse_args()
    qa_agent, questions, keys = prepare(args.engine, args.providers)
    picked = [int(x) for x in args.only.split(",")] if args.only else range(len(questions))
    rows = []
    for i in picked:
        r = run_one(qa_agent, questions[i], keys)
        row = {"n": i, "name": questions[i]["name"], **{k: v for k, v in r.items() if k not in ("steps", "text")},
               "tools": chosen(r["steps"])}
        rows.append(row)
        state = "NOT RUN" if "error" in r else "PASS" if r["passed"] else "FAIL"
        missed = ", ".join(k for k, v in r.get("checks", {}).items() if not v)
        print(f"{i:2d} {state:7s} {row['name']} | calls {r['calls']} | {r.get('seconds')} s"
              + (f" | missed: {missed}" if missed else "") + (f" | {r['error']}" if "error" in r else ""), flush=True)
        if "error" not in r and not r["passed"]:
            # Why it failed, without any answer or result: the settings each tool was run with, and whether the
            # tools' own output would have passed (then the model lost the number on the way to the answer).
            seen = "\n".join((s.get("result") or {}).get("output") or "" for s in r["steps"])
            had = [k for k, v in questions[i]["mark"](seen, r["steps"]).items() if v and not r["checks"].get(k)]
            print(f"   tools: {json.dumps(row['tools'], default=str)}\n   the tools had: {had}", flush=True)
        time.sleep(args.pause)
    done = [r for r in rows if "passed" in r]
    total = {"providers": args.providers, "asked": len(rows), "run": len(done), "passed": sum(r["passed"] for r in done),
             "calls": sum(r["calls"] for r in rows), "seconds": round(sum(r["seconds"] or 0 for r in done))}
    print(json.dumps(total))
    Path(args.out).write_text(json.dumps({**total, "results": rows}, indent=1, default=str), encoding="utf-8")


if __name__ == "__main__":
    main()
