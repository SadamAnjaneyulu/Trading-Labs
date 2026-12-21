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


@pytest.mark.skipif(not EXAMPLES_TS.exists(), reason="web app not checked out")
def test_overnight_thirds_bias_atr_costs_and_intrabar_order():
    pd = pytest.importorskip("pandas")
    example = dict(_examples())["overnight_thirds"]
    scope = {}
    exec(example, scope)
    ex = dict(params=scope["PARAMS"], point_value=2, contracts=1,
              cost_per_contract=1, slippage_points=0.25, intrabar="stop_first")
    # Cross the Chicago daylight saving boundary. 16 previous sessions establish 15 true ranges of 10.
    dates = pd.bdate_range("2025-02-20", periods=17)
    ts = [t for d in dates for t in pd.date_range(d, periods=60, freq="15min", tz="America/Chicago")]
    bars = pd.DataFrame(dict(ts=pd.to_datetime(ts, utc=True), open=100., high=105., low=95., close=100.))
    bars.loc[16*60+35, ["high", "close"]] = [107., 106.]
    bars.loc[16*60+36, ["open", "high", "low"]] = [107., 119., 99.]
    assert scope["strategy"](bars, ex) == []  # middle third
    bars.loc[16*60+34, "open"] = 104.
    assert scope["strategy"](bars, ex)[0]["pnl"] == (102.75 - 107.25)*2 - 1
    ex["intrabar"] = "target_first"
    assert scope["strategy"](bars, ex)[0]["pnl"] == (115 - 107.25)*2 - 1
    ex["intrabar"] = "skip"
    assert scope["strategy"](bars, ex) == []
