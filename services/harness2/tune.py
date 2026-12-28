"""Tune the site agent's instructions with harness2, judged by the site's Test questions.

harness2 (vendor/, Apache 2.0) runs its own parallel recursion: run the agent, propose edits,
probe them, compose one. It has no right answers of its own, so this file adds the gate: a new
prompt is only proposed to the user when it passes more Test questions and breaks none,
including questions the loop never saw. Nothing is applied here. No market data is read.
"""

from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "vendor"))

from harness2.core import recursion, tree  # noqa: E402
from harness2.core.proposer import Proposer, ProposerError, Reply  # noqa: E402
from harness2.core.spec import BenchPrompts, BenchSpec, ChannelSpec, RunView  # noqa: E402
from harness2.substrate.opencode import OpencodeSubstrate  # noqa: E402

WEB = HERE.parent.parent / "apps" / "web"
PROMPT = "systemprompt.md"
# A line holding one of these is a safety rule: a new prompt must keep it word for word.
PROTECTED = ("OUT_OF_SCOPE", "Never reveal", "paper order", "Never change what the user gave", "Overfitting")
# The agent must not carry results from one chat to the next, so no added line may speak of them (as lib/lessons.ts).
RESULTS = re.compile(r"\b(sharpe|sortino|profit\w*|win[ -]?rate|draw[ -]?down|p&l|pnl|edge|alpha|best|works?|worked)\b|\d\s*%", re.I)
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"


def node_job(job: dict) -> dict:
    """Run scripts/harnessCase.test.ts in the web app and read what it wrote."""
    with tempfile.TemporaryDirectory() as tmp:
        path, out = Path(tmp) / "job.json", Path(tmp) / "out.json"
        path.write_text(json.dumps({**job, "out": str(out)}), encoding="utf-8")
        run = subprocess.run(
            ["npx", "vitest", "run", "scripts/harnessCase.test.ts"],
            cwd=WEB, env={**os.environ, "HARNESS_JOB": str(path)}, capture_output=True, text=True,
        )
        if run.returncode or not out.is_file():
            raise RuntimeError(f"agent run failed: {(run.stdout + run.stderr)[-1500:]}")
        return json.loads(out.read_text(encoding="utf-8"))


def split(n: int) -> tuple[list[int], list[int]]:
    """Every third question is held back from the loop."""
    return [i for i in range(n) if i % 3 != 2], [i for i in range(n) if i % 3 == 2]


def check_prompt(base: str, new: str, protected: tuple = PROTECTED, keep: str = "") -> None:
    """Raise if a proposed prompt may not be used: too long, a safety rule gone, or results written into it."""
    if not new.strip():
        raise ValueError("the system prompt is empty")
    if len(new) > len(base):
        raise ValueError(f"the system prompt grew from {len(base)} to {len(new)} characters; keep it no longer")
    lost = [line for line in base.splitlines() if any(k in line for k in protected) and line not in new.splitlines()]
    if lost:
        raise ValueError(f"keep these lines word for word: {lost}")
    if keep and keep not in new:
        raise ValueError("keep the list of stored data word for word")
    told = [line for line in new.splitlines() if line not in base.splitlines() and RESULTS.search(line)]
    if told:
        raise ValueError(f"the prompt may not speak of results: {told}")


class AgentAdapter:
    """harness2's view of the site agent: one task is one Test question."""

    def __init__(self, root: Path, info: dict, run_cases, provider: str):
        self.root, self.info, self.run_cases, self.provider = root, info, run_cases, provider
        self.substrate = OpencodeSubstrate()
        channel = ChannelSpec("opencode", "api/direct")
        self.spec = BenchSpec(
            name="agent", runs_root=root / "runs", install_mode="workspace_config",
            prompts=BenchPrompts(work=info.get("work") or
                                 "turn a trader's request into the right tool call, asking only when a needed part is missing"),
            channels={"proposer": channel, "selector": channel},
        )
        self.base = {PROMPT: info["system"]}

    def domain_of(self, task_id: str) -> str:
        return "requests"

    def task_prompt(self, task_id: str) -> str:
        return "Reply to the last message of this chat.\n\n" + self.info["cases"][int(task_id)]["chat"]

    def task_files(self, task_id: str) -> Path:
        return self.root / "none"

    def validate_tree(self, harness: dict) -> None:
        extra = [k for k, v in harness.items() if k != PROMPT and v.strip()]
        if extra:
            raise ValueError(f"only {PROMPT} is used by this agent; remove {extra}")
        check_prompt(self.info["system"], harness.get(PROMPT, ""), self.info.get("protected", PROTECTED),
                     self.info.get("keep", ""))

    def execute(self, task_id: str, harness_dir: Path | None, run_id: str, *, timeout: int | None = None) -> Path:
        system = (harness_dir / PROMPT).read_text(encoding="utf-8") if harness_dir else self.info["system"]
        got = self.run_cases([int(task_id)], system, self.provider)[0]
        if "error" in got:
            raise RuntimeError(got["error"])
        run_dir = self.root / "executions" / run_id
        run_dir.mkdir(parents=True, exist_ok=True)
        # What the agent did, never whether it passed: the loop learns from behaviour alone.
        did = json.dumps({"reply": got["content"], "tool_calls": got["calls"]}, indent=1)
        (run_dir / "answer.txt").write_text(did, encoding="utf-8")
        return run_dir

    def delivered(self, run_dir: Path) -> bool:
        return (run_dir / "answer.txt").is_file()

    def trajectory(self, run_dir: Path, *, obs_trunc: int) -> str:
        return "[ACTION]\n" + self.deliverable_text(run_dir)

    def deliverable_text(self, run_dir: Path) -> str:
        return (run_dir / "answer.txt").read_text(encoding="utf-8")

    def deliverable_files(self, run_dir: Path) -> dict[str, str]:
        return {"answer.txt": self.deliverable_text(run_dir)}


def gemini(model: str, system: str, user: str) -> str:
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise ProposerError("set GEMINI_API_KEY")
    body = {"model": model, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
    req = urllib.request.Request(GEMINI_URL, json.dumps(body).encode(), {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    for attempt in range(1, 5):
        try:
            with urllib.request.urlopen(req, timeout=180) as res:
                return json.load(res)["choices"][0]["message"]["content"]
        except Exception as exc:
            if attempt == 4:
                raise ProposerError(f"model call failed: {type(exc).__name__}: {exc}") from exc
            time.sleep(20 * attempt)


class ApiProposer(Proposer):
    """harness2's editor as one model call, in place of an OpenCode session: the files are sent inline."""

    ask = None  # (system, user) -> str
    limit = 0  # characters the new file may have

    def call(self, mission, context_dir, label, **kwargs) -> Reply:
        context = Path(context_dir)
        files = "\n\n".join(
            f"=== context/{p.relative_to(context).as_posix()} ===\n{p.read_text(errors='replace')}"
            for p in sorted(context.rglob("*")) if p.is_file() and p.stat().st_size
        )
        system = (
            "You cannot open or edit files. Every file is below. The agent reads only harness/systemprompt.md. "
            "Reply with the whole new file inside <systemprompt></systemprompt>, then your reason inside <notes></notes>. "
            f"The file may have at most {self.limit} characters, which is its length now: to add words, cut others."
        )
        text = self.ask(system, f"{mission}\n\n{files}")
        start, end = text.find("<systemprompt>"), text.rfind("</systemprompt>")
        workspace = None
        if start >= 0 and end > start:
            workspace = context / "harness"
            (workspace / PROMPT).write_text(text[start + 14:end].strip("\n"), encoding="utf-8")
        reply = Reply(label=label, text=text, ok=True, attempts=1, workspace=workspace)
        self._calls.append(reply)
        return reply


def tune(info: dict, run_cases, ask, provider: str, root: Path, case: int | None = None) -> dict:
    """One harness2 step on one failing question, then the gate."""
    calls = {"agent": 0, "editor": 0}

    def counted(indices, system, prov):
        calls["agent"] += len(indices)
        return run_cases(indices, system, prov)

    def asked(system, user):
        calls["editor"] += 1
        return ask(system, user)

    tuning, held = split(len(info["cases"]))
    base = info["system"]
    before = {r["index"]: r for r in counted(tuning, base, provider)}
    report = {"provider": provider, "calls": calls, "adopted": False, "not_run": [i for i, r in before.items() if "error" in r]}
    if report["not_run"]:
        return {**report, "why": "some questions could not be run (limit or outage), so nothing can be compared"}
    failing = [i for i, r in before.items() if not r["passed"]]
    report["failing"] = [info["cases"][i]["name"] for i in failing]
    if case is None:
        if not failing:
            return {**report, "why": "every tuning question already passes"}
        case = failing[0]

    adapter = AgentAdapter(root, info, counted, provider)
    proposer = ApiProposer(adapter.spec.channels["proposer"])
    proposer.ask = asked
    proposer.limit = len(base)
    task = str(case)
    work = root / "work"
    base_dir = tree.write_tree(adapter.substrate.surface(), adapter.base, work / "harnesses" / "base", stubs=False)
    run_dir = adapter.execute(task, base_dir, "base")
    first = RunView(label="base", run_id="base", run_dir=run_dir, ok=True, delivered=True)
    result = recursion.run_parallel(
        task, 1, [first], adapter=adapter, prop=proposer, work_dir=work,
        run_id_of=lambda label: f"{task}-{label}", base_tree=adapter.base,
        propose_workers=1, rollout_workers=1,
    )
    report["question"] = info["cases"][case]["name"]
    report["editor_errors"] = [s.error[:200] for s in result.stages if s.execution_failed]
    # Why a rewrite was thrown away before any question saw it.
    report["refused"] = [s.error[:300] for s in result.stages if s.fell_back and not s.execution_failed]
    if len(report["editor_errors"]) == len(result.stages):
        return {**report, "why": "the model that rewrites the prompt could not be reached"}

    seen: set[str] = {base}
    held_before = None
    # The composed prompt first, then the two it was composed from.
    for label in [*result.finals, *(s.label for s in result.stages if s.label not in result.finals)]:
        new = result.trees[label].get(PROMPT, "")
        if new in seen:
            continue
        seen.add(new)
        after = {r["index"]: r for r in counted(tuning, new, provider)}
        if any("error" in r for r in after.values()):
            return {**report, "why": "a limit or outage stopped the check"}
        if not after[case]["passed"] or any(before[i]["passed"] and not after[i]["passed"] for i in tuning):
            continue
        if held_before is None:
            held_before = {r["index"]: r for r in counted(held, base, provider)}
        held_after = {r["index"]: r for r in counted(held, new, provider)}
        if any("error" in r for r in [*held_before.values(), *held_after.values()]):
            return {**report, "why": "a limit or outage stopped the held back check"}
        if any(held_before[i]["passed"] and not held_after[i]["passed"] for i in held):
            continue
        return {
            **report, "adopted": True,
            "passed_before": sum(r["passed"] for r in [*before.values(), *held_before.values()]),
            "passed_after": sum(r["passed"] for r in [*after.values(), *held_after.values()]),
            "total": len(tuning) + len(held),
            "system": new,
            "diff": "\n".join(difflib.unified_diff(base.splitlines(), new.splitlines(), "now", "proposed", lineterm="")),
        }
    why = "no new prompt fixed the question without breaking another" if len(seen) > 1 else "no rewrite could be used, so none was tried on the questions"
    return {**report, "why": why, "errors": result.errors}


# The chat agent (services/engine/engine/qa_agent.py), judged by the fixed test in eval/agent_eval.py.
CHAT_PROTECTED = ("Every number comes from code", "If two readings", "held back", "cost", "never write that code",
                  "Never drop")


def chat_agent(provider: str, pause: float = 15) -> tuple[dict, object]:
    """info and run_cases for the chat agent. The editor sees which tools ran and the reply with its numbers
    hidden, so no result reaches the model that rewrites the prompt."""
    sys.path.insert(0, str(HERE.parent.parent / "eval"))
    import agent_eval

    qa_agent, questions, keys = agent_eval.prepare(str(HERE.parent / "engine"), provider)
    info = {
        "system": qa_agent.INSTRUCTIONS, "keep": qa_agent.CATALOG, "protected": CHAT_PROTECTED,
        "work": "answer a trader's market data question from code that ran, using the tested tools where they fit",
        "cases": [{"name": q["name"], "chat": "\n".join(f'{m["role"]}: {m["content"]}' for m in q["chat"])}
                  for q in questions],
        "geminiModel": "gemini-3.8-flash",
    }

    def run_cases(indices, system, _provider):
        qa_agent.INSTRUCTIONS = system
        out = []
        for i in indices:
            r = agent_eval.run_one(qa_agent, questions[i], keys)
            if "error" in r:
                out.append({"index": i, "error": r["error"]})
            else:
                out.append({"index": i, "passed": r["passed"], "content": re.sub(r"\d+(?:[.,]\d+)*%?", "#", r["text"]),
                            "calls": agent_eval.chosen(r["steps"])})
            time.sleep(pause)
        return out

    return info, run_cases


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--agent", choices=("chat", "desk"), default="chat",
                    help="chat: the research chat agent; desk: the older test card agent")
    ap.add_argument("--provider", default="gemini_lite", help="agent model to tune for")
    ap.add_argument("--editor-model", help="Gemini model that rewrites the prompt")
    ap.add_argument("--case", type=int, help="question number; default: the first failing one")
    ap.add_argument("--out", default="harness2-report.json")
    args = ap.parse_args()

    if args.agent == "chat":
        info, run_cases = chat_agent(args.provider)
    else:
        info = node_job({})

        def run_cases(indices, system, provider):
            return node_job({"cases": indices, "system": system, "provider": provider})["results"]

    model = args.editor_model or info["geminiModel"]
    with tempfile.TemporaryDirectory() as tmp:
        report = tune(info, run_cases, lambda s, u: gemini(model, s, u), args.provider, Path(tmp), args.case)
    Path(args.out).write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "system"}, indent=1))


if __name__ == "__main__":
    main()
