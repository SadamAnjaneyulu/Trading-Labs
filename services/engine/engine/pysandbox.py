"""Runs Python written by the research agent's model, away from the engine's own process.

The code is checked first and then run in a child Python process:

* the child gets an empty environment, so no key or token of the engine is in reach;
* it can import only the analysis libraries listed in ALLOWED_IMPORTS;
* it cannot open files, read or write them through pandas or numpy, reach the interpreter's internals
  (any name or attribute that starts with an underscore) or call exec, eval, getattr and the like;
* it runs with limits on time, memory, file size and processes.

The data comes in as parquet files that the engine wrote into the run's own folder; `data(name)` reads one.
What the code prints is what the model sees.
"""
from __future__ import annotations

import ast
import json
import os
import subprocess
import sys
from pathlib import Path

ALLOWED_IMPORTS = frozenset({
    "pandas", "numpy", "math", "statistics", "datetime", "zoneinfo", "itertools", "collections", "functools",
    "operator", "json", "re", "decimal", "fractions", "calendar", "typing", "dataclasses", "bisect", "heapq",
})
BLOCKED_NAMES = frozenset({
    "open", "exec", "eval", "compile", "__import__", "globals", "locals", "vars", "input", "breakpoint", "help",
    "exit", "quit", "memoryview", "getattr", "setattr", "delattr", "super",
})
# File and process access through the allowed libraries, plus pandas' own expression evaluators.
BLOCKED_ATTRS = frozenset({
    "to_csv", "to_parquet", "to_pickle", "to_excel", "to_sql", "to_hdf", "to_feather", "to_json", "to_stata",
    "to_orc", "to_clipboard", "to_xml", "to_html", "load", "loadtxt", "genfromtxt", "fromfile", "tofile", "save",
    "savez", "savez_compressed", "savetxt", "memmap", "fromregex", "eval", "query", "system", "popen",
    "DataSource", "ctypeslib", "lib", "testing", "f2py", "distutils", "show_config", "show_versions",
})
MAX_CODE_CHARS = 20_000
MAX_OUTPUT_CHARS = 8_000
TIMEOUT_S = 60

# Kept out of the child's builtins, besides the blocked names.
_SAFE_BUILTINS = sorted({
    "abs", "all", "any", "bool", "dict", "divmod", "enumerate", "filter", "float", "format", "frozenset", "hash",
    "int", "isinstance", "issubclass", "iter", "len", "list", "map", "max", "min", "next", "pow", "print", "range",
    "repr", "reversed", "round", "set", "slice", "sorted", "str", "sum", "tuple", "zip", "chr", "ord", "bin", "hex",
    "oct", "callable", "id", "type", "dir", "ValueError", "TypeError", "KeyError", "IndexError", "ZeroDivisionError",
    "Exception", "ArithmeticError", "AssertionError", "RuntimeError", "StopIteration", "NotImplementedError",
    "True", "False", "None",
})

# The tested metrics function, run in the child as metrics(trades, sessions): the same code the backtest tools use.
METRICS_SRC = (Path(__file__).parent / "trade_metrics.py").read_text()

HARNESS = r'''
import builtins, contextlib, io, json, sys, traceback
cfg = json.load(open("run.json"))
sys.path[:0] = cfg["paths"]
import pandas as pd
import numpy as np
pd.set_option("display.width", 200)
pd.set_option("display.max_columns", 40)
pd.set_option("display.max_rows", 120)
_files = {n: f"{n}.parquet" for n in cfg["names"]}
_cache = {}

def data(name):
    """The DataFrame loaded under this name."""
    if name not in _files:
        same = [n for n in _files if n.lower() == str(name).lower()]
        if len(same) == 1:
            name = same[0]
        elif not _files:
            raise KeyError(f"no data named {name!r}: nothing is loaded in this message. Call load_bars or load_file first.")
        else:
            raise KeyError(f"no data named {name!r}; loaded: {sorted(_files)}")
    if name not in _cache:
        _cache[name] = pd.read_parquet(_files[name])
    return _cache[name].copy()

def names():
    """The names of the loaded DataFrames."""
    return sorted(_files)

_real_import = builtins.__import__
_allowed = set(cfg["allowed"])

def _import(name, globals=None, locals=None, fromlist=(), level=0):
    if level or name.split(".")[0] not in _allowed:
        raise ImportError(f"import of {name} is not allowed here")
    return _real_import(name, globals, locals, fromlist, level)

safe = {k: getattr(builtins, k) for k in cfg["builtins"] if hasattr(builtins, k)}
safe["__import__"] = _import
code = open("code.py").read()
import math, datetime, statistics
ns = {"__builtins__": safe, "__name__": "agent", "data": data, "names": names, "pd": pd, "np": np,
      "math": math, "datetime": datetime, "statistics": statistics}
exec(compile(cfg["metrics_src"], "trade_metrics.py", "exec"), ns)
out = io.StringIO()
try:
    with contextlib.redirect_stdout(out):
        exec(compile(code, "code.py", "exec"), ns)
    ok = True
except BaseException as e:
    ok = False
    tb = traceback.extract_tb(e.__traceback__)
    line = next((f.lineno for f in reversed(tb) if f.filename == "code.py"), None)
    out.write(f"\n{type(e).__name__}: {e}" + (f" (line {line})" if line else ""))
sys.stdout.write(json.dumps({"ok": ok, "output": out.getvalue()}))
'''


def check(code: str) -> list[str]:
    """Reasons the code is refused, empty when it may run."""
    if len(code) > MAX_CODE_CHARS:
        return [f"code is longer than {MAX_CODE_CHARS:,} characters"]
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return [f"syntax error on line {e.lineno}: {e.msg}"]
    errors: list[str] = []
    for node in ast.walk(tree):
        line = getattr(node, "lineno", "?")
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.name.split(".")[0] not in ALLOWED_IMPORTS:
                    errors.append(f"line {line}: import {a.name} is not allowed (allowed: {', '.join(sorted(ALLOWED_IMPORTS))})")
        elif isinstance(node, ast.ImportFrom):
            if node.level or not node.module or node.module.split(".")[0] not in ALLOWED_IMPORTS:
                errors.append(f"line {line}: from {node.module} import is not allowed")
        elif isinstance(node, ast.Name):
            if node.id in BLOCKED_NAMES:
                errors.append(f"line {line}: {node.id} is not available here")
            elif node.id.startswith("_"):
                errors.append(f"line {line}: names that start with an underscore are not allowed")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("_"):
                errors.append(f"line {line}: .{node.attr} is not allowed")
            elif node.attr in BLOCKED_ATTRS or node.attr.startswith("read_"):
                errors.append(f"line {line}: .{node.attr} is not allowed here (no file access; use data(name), and boolean masks instead of query or eval)")
        elif isinstance(node, (ast.Global, ast.Nonlocal)):
            errors.append(f"line {line}: global and nonlocal are not allowed")
    return sorted(set(errors))[:10]


def _limits():  # pragma: no cover - runs in the child
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (TIMEOUT_S, TIMEOUT_S))
    resource.setrlimit(resource.RLIMIT_AS, (1_800 * 2**20, 1_800 * 2**20))
    resource.setrlimit(resource.RLIMIT_FSIZE, (16 * 2**20, 16 * 2**20))
    os.setsid()


def run(code: str, folder: str | Path, names: list[str], timeout: float = TIMEOUT_S) -> dict:
    """Check and run code in a child process that sees only `folder`. Returns {"ok", "output"}."""
    problems = check(code)
    if problems:
        return {"ok": False, "output": "Not run. " + "; ".join(problems)}
    folder = Path(folder)
    (folder / "code.py").write_text(code)
    (folder / "harness.py").write_text(HARNESS)
    (folder / "run.json").write_text(json.dumps({
        "paths": [p for p in sys.path if p and Path(p).is_dir()], "names": names,
        "allowed": sorted(ALLOWED_IMPORTS), "builtins": [b for b in _SAFE_BUILTINS if b not in BLOCKED_NAMES],
        "metrics_src": METRICS_SRC}))
    try:
        p = subprocess.run([sys.executable, "-I", "harness.py"], cwd=folder, capture_output=True, text=True,
                           timeout=timeout + 5, env={"PATH": "/usr/bin:/bin", "HOME": str(folder), "LANG": "C.UTF-8", "OPENBLAS_NUM_THREADS": "1",
                                "OMP_NUM_THREADS": "1",
                                # Keep reserved memory small: it counts against the limit, and a few years of
                                # minute bars then failed on an 8 MB step.
                                "MALLOC_ARENA_MAX": "2", "ARROW_DEFAULT_MEMORY_POOL": "system"},
                           preexec_fn=_limits if os.name == "posix" else None)
    except subprocess.TimeoutExpired:
        return {"ok": False, "output": f"Stopped: the code ran longer than {timeout:.0f} seconds. Load less data or simplify."}
    finally:
        for f in ("code.py", "harness.py", "run.json"):
            (folder / f).unlink(missing_ok=True)
    try:
        res = json.loads(p.stdout.strip().splitlines()[-1])
    except (IndexError, json.JSONDecodeError):
        err = (p.stderr or "").strip().splitlines()
        why = "memory limit reached" if "MemoryError" in (p.stderr or "") else (err[-1] if err else f"exit code {p.returncode}")
        return {"ok": False, "output": f"The code crashed: {why}"[:MAX_OUTPUT_CHARS]}
    out = res.get("output", "")
    if len(out) > MAX_OUTPUT_CHARS:
        out = out[:MAX_OUTPUT_CHARS] + f"\n[output cut at {MAX_OUTPUT_CHARS:,} characters; print less]"
    return {"ok": bool(res.get("ok")), "output": out or "(nothing printed: print the result)"}
