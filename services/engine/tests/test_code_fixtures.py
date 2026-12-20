"""Failure fixtures for the code check, and the example library.

Each file in fixtures/code starts with '# expect: ok', '# expect: error <code>' or
'# expect: warning <code>'. A known bad pattern that stops being caught fails here, so the check
cannot quietly get weaker. The examples the agent copies (apps/web/src/lib/research/examples.ts)
must pass with no errors and no warnings.
"""
import re
from pathlib import Path

import pytest

from engine.codecheck import check_code

FIXTURES = sorted((Path(__file__).parent / "fixtures" / "code").glob("*.py"))
EXAMPLES_TS = Path(__file__).resolve().parents[3] / "apps" / "web" / "src" / "lib" / "research" / "examples.ts"


def _expect(src: str):
    m = re.match(r"# expect: (ok|error|warning)(?: (\w+))?", src)
    assert m, "fixture must start with '# expect: ...'"
    return m.group(1), m.group(2)


def test_fixtures_exist():
    assert len(FIXTURES) >= 10


@pytest.mark.parametrize("path", FIXTURES, ids=lambda p: p.stem)
def test_fixture_is_caught(path):
    src = path.read_text()
    kind, code = _expect(src)
    r = check_code(src)
    if kind == "ok":
        assert r["ok"] and not r["warnings"], (r["errors"], r["warnings"])
    elif kind == "error":
        assert not r["ok"] and code in {e["code"] for e in r["errors"]}, r["errors"]
    else:
        assert code in {w["code"] for w in r["warnings"]}, r["warnings"]


def _examples():
    text = EXAMPLES_TS.read_text()
    names = re.findall(r'name: "(\w+)"', text)
    codes = re.findall(r"code: String\.raw`(.*?)`", text, flags=re.S)
    assert names and len(names) == len(codes)
    return list(zip(names, codes))


@pytest.mark.skipif(not EXAMPLES_TS.exists(), reason="web app not checked out")
@pytest.mark.parametrize("name,code", _examples() if EXAMPLES_TS.exists() else [], ids=lambda x: x if isinstance(x, str) and len(x) < 40 else "")
def test_example_passes_the_check(name, code):
    r = check_code(code)
    assert r["ok"], r["errors"]
    assert not r["warnings"], r["warnings"]
    assert r["params"], "examples declare PARAMS so they run as a grid"
