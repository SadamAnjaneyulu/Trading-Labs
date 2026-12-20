"""Static checks on AI written code (engine/codecheck.py)."""
import pytest

from engine.codecheck import check_code

GOOD = '''
import numpy as np
import pandas as pd

PARAMS = {"window": 20, "k": 1.5}

def strategy(bars, ex):
    c = bars["close"]
    ma = c.rolling(PARAMS["window"]).mean().shift(1)
    out = []
    for i in range(1, len(bars) - 1):
        if c.iloc[i] > ma.iloc[i]:
            out.append({"exit_time": str(bars["ts"].iloc[i + 1]), "pnl": 1.0})
    return out
'''


def codes(issues):
    return [i["code"] for i in issues]


def test_clean_code_passes_and_reports_params():
    r = check_code(GOOD)
    assert r["ok"] and r["errors"] == [] and r["warnings"] == []
    assert r["params"] == {"window": 20, "k": 1.5}
    assert len(r["code_sha256"]) == 64


def test_hash_changes_with_any_character():
    assert check_code(GOOD)["code_sha256"] != check_code(GOOD + " ")["code_sha256"]


def test_syntax_error_is_blocking_with_line():
    r = check_code("def strategy(bars, ex)\n    return []\n")
    assert not r["ok"] and r["errors"][0]["code"] == "syntax" and r["errors"][0]["line"] == 1


@pytest.mark.parametrize("src,code", [
    ("def run(bars, ex):\n    return []\n", "no_strategy"),
    ("def strategy(bars):\n    return []\n", "signature"),
    ("def strategy(bars, ex, extra):\n    return []\n", "signature"),
    ("import os\ndef strategy(bars, ex):\n    return []\n", "import"),
    ("from subprocess import run\ndef strategy(bars, ex):\n    return []\n", "import"),
    ("from . import x\ndef strategy(bars, ex):\n    return []\n", "import"),
    ("def strategy(bars, ex):\n    open('bars.csv')\n    return []\n", "blocked_call"),
    ("def strategy(bars, ex):\n    eval('1')\n    return []\n", "blocked_call"),
    ("def strategy(bars, ex):\n    return ().__class__.__bases__\n", "dunder"),
    ("def strategy(bars, ex):\n    return __builtins__\n", "dunder"),
    ("PARAMS = dict(a=1)\ndef strategy(bars, ex):\n    return []\n", "params"),
])
def test_blocking_errors(src, code):
    r = check_code(src)
    assert not r["ok"] and code in codes(r["errors"])


def test_parent_constructor_and_name_are_allowed():
    src = ("class A:\n    def __init__(self):\n        pass\nclass B(A):\n    def __init__(self):\n        super().__init__()\n"
           "def strategy(bars, ex):\n    return []\nif __name__ == 'x':\n    pass\n")
    assert check_code(src)["ok"]


@pytest.mark.parametrize("line,code", [
    ("x = bars['close'].shift(-1)", "negative_shift"),
    ("x = bars['close'].shift(periods=-3)", "negative_shift"),
    ("x = bars['close'].rolling(5, center=True).mean()", "centered_window"),
    ("x = bars['close'].bfill()", "backward_fill"),
    ("x = bars['close'].fillna(method='bfill')", "backward_fill"),
    ("x = bars['close'].mean()", "whole_column_stat"),
    ("x = bars.high.max()", "whole_column_stat"),
])
def test_look_ahead_patterns_warn_but_do_not_block(line, code):
    r = check_code(f"def strategy(bars, ex):\n    {line}\n    return []\n")
    assert r["ok"] and code in codes(r["warnings"]) and r["warnings"][0]["line"] == 2


def test_rolling_statistics_do_not_warn():
    r = check_code("def strategy(bars, ex):\n    x = bars['close'].rolling(5).mean().shift(1)\n    return []\n")
    assert r["warnings"] == []


def test_too_long_code_is_refused():
    r = check_code("#" * 20_001)
    assert not r["ok"] and r["errors"][0]["code"] == "too_long"
