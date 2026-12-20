"""Static checks on AI written strategy code, run before the code is ever executed.

Nothing here runs the code: it is parsed with ``ast`` only. The sandbox run and the look ahead
truncation test happen later, in the web app's code runner. Findings come in two levels:

* errors block the run: a syntax error, no ``strategy(bars, ex)``, an import outside the allowed
  list, a call that reads files, runs other code or reaches the interpreter's internals, or a
  ``PARAMS`` that is not a plain literal dict.
* warnings point at patterns that often mean look ahead (a negative shift, a centred rolling window,
  a backward fill, a statistic of a whole column). They do not block; the truncation test decides.
"""
from __future__ import annotations

import ast
import hashlib

ALLOWED_IMPORTS = frozenset({
    "numpy", "pandas", "math", "statistics", "datetime", "itertools", "collections", "functools",
    "operator", "bisect", "heapq", "dataclasses", "typing", "decimal", "fractions", "json", "zoneinfo",
})
BLOCKED_CALLS = frozenset({
    "open", "exec", "eval", "compile", "__import__", "globals", "locals", "vars", "input", "breakpoint",
    "help", "exit", "quit", "memoryview",
})
# Calling a parent constructor is ordinary; every other dunder attribute is a way into the interpreter's internals.
ALLOWED_DUNDERS = frozenset({"__init__", "__post_init__"})
WHOLE_COLUMN_STATS = frozenset({"mean", "max", "min", "std", "var", "median", "quantile", "sum", "rank", "idxmax", "idxmin"})
MAX_CODE_CHARS = 20_000


def _issue(node, code: str, message: str) -> dict:
    return {"line": getattr(node, "lineno", None), "col": getattr(node, "col_offset", None), "code": code, "message": message}


def _negative_number(node) -> bool:
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub) and isinstance(node.operand, ast.Constant):
        return isinstance(node.operand.value, (int, float)) and node.operand.value > 0
    return isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and node.value < 0


def _is_bars_column(node) -> bool:
    """bars["close"] or bars.close: a whole column of the input frame."""
    if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) and node.value.id == "bars":
        return True
    return isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "bars"


def check_code(source: str) -> dict:
    errors: list[dict] = []
    warnings: list[dict] = []
    params = None
    sha = hashlib.sha256(source.encode()).hexdigest()
    if len(source) > MAX_CODE_CHARS:
        errors.append({"line": None, "col": None, "code": "too_long", "message": f"Code is longer than {MAX_CODE_CHARS:,} characters."})
        return {"ok": False, "errors": errors, "warnings": warnings, "params": None, "code_sha256": sha}
    try:
        tree = ast.parse(source, filename="strategy.py")
    except SyntaxError as e:
        errors.append({"line": e.lineno, "col": e.offset, "code": "syntax", "message": f"Syntax error: {e.msg}"})
        return {"ok": False, "errors": errors, "warnings": warnings, "params": None, "code_sha256": sha}

    strategy = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "strategy"]
    if not strategy:
        errors.append({"line": None, "col": None, "code": "no_strategy", "message": "Define strategy(bars, ex) at the top level of the file."})
    else:
        a = strategy[0].args
        n_pos = len(a.posonlyargs) + len(a.args)
        if n_pos != 2 or a.vararg or a.kwarg or a.kwonlyargs:
            errors.append(_issue(strategy[0], "signature", "strategy must take exactly two arguments: strategy(bars, ex)."))

    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "PARAMS" for t in node.targets):
            try:
                v = ast.literal_eval(node.value)
            except (ValueError, SyntaxError):
                v = None
            if not isinstance(v, dict) or not all(isinstance(k, str) for k in v):
                errors.append(_issue(node, "params", "PARAMS must be a plain dict literal with text keys, for example PARAMS = {\"window\": 20}."))
            else:
                params = v

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.split(".")[0] not in ALLOWED_IMPORTS:
                    errors.append(_issue(node, "import", f"Import of {alias.name} is not allowed. Allowed: {', '.join(sorted(ALLOWED_IMPORTS))}."))
        elif isinstance(node, ast.ImportFrom):
            mod = (node.module or "").split(".")[0]
            if node.level or mod not in ALLOWED_IMPORTS:
                errors.append(_issue(node, "import", f"Import from {node.module or '.'} is not allowed. Allowed: {', '.join(sorted(ALLOWED_IMPORTS))}."))
        elif isinstance(node, ast.Attribute) and node.attr.startswith("__") and node.attr.endswith("__") and node.attr not in ALLOWED_DUNDERS:
            errors.append(_issue(node, "dunder", f"Access to {node.attr} is not allowed."))
        elif isinstance(node, ast.Name) and node.id.startswith("__") and node.id.endswith("__") and node.id != "__name__":
            errors.append(_issue(node, "dunder", f"Use of {node.id} is not allowed."))
        elif isinstance(node, ast.Call):
            f = node.func
            name = f.id if isinstance(f, ast.Name) else None
            if name in BLOCKED_CALLS:
                errors.append(_issue(node, "blocked_call", f"Call to {name}() is not allowed: strategy code may only compute trades from bars and ex."))
            attr = f.attr if isinstance(f, ast.Attribute) else None
            if attr == "shift":
                args = list(node.args) + [k.value for k in node.keywords if k.arg == "periods"]
                if args and _negative_number(args[0]):
                    warnings.append(_issue(node, "negative_shift", "shift() with a negative number reads later rows: look ahead unless it only labels data you never trade on."))
            if attr in ("rolling", "expanding"):
                for k in node.keywords:
                    if k.arg == "center" and isinstance(k.value, ast.Constant) and k.value.value is True:
                        warnings.append(_issue(node, "centered_window", "rolling(center=True) uses bars after each row: look ahead."))
            if attr in ("bfill", "backfill"):
                warnings.append(_issue(node, "backward_fill", f"{attr}() fills gaps from later rows: look ahead."))
            if attr == "fillna":
                for k in node.keywords:
                    if k.arg == "method" and isinstance(k.value, ast.Constant) and k.value.value in ("bfill", "backfill"):
                        warnings.append(_issue(node, "backward_fill", "fillna(method='bfill') fills gaps from later rows: look ahead."))
            if attr in WHOLE_COLUMN_STATS and isinstance(f, ast.Attribute) and _is_bars_column(f.value):
                warnings.append(_issue(node, "whole_column_stat", f"{attr}() of a whole bars column uses every bar, future ones included. Use a rolling or expanding window."))

    errors.sort(key=lambda i: (i["line"] or 0, i["col"] or 0))
    warnings.sort(key=lambda i: (i["line"] or 0, i["col"] or 0))
    return {"ok": not errors, "errors": errors, "warnings": warnings, "params": params, "code_sha256": sha}
