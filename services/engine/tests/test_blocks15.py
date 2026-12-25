import numpy as np
import pytest

from engine import blocks15 as bk
from engine import blocks15_study as study
from engine import next15_markets as m

from test_next15_markets import NQ, changed, grid


@pytest.fixture(scope="module")
def world():
    g = grid(600)
    x = bk.inputs(NQ, g)
    v = m.table(NQ, g)["y"]["size"]
    every = np.ones(g.n, bool)
    return g, x, v, every


def said(x, v, known, model):
    return bk.line_said(x, known, v) if model == "line" else bk.sv_said(x, known)


@pytest.mark.parametrize("model", ["line", "sv"])
def test_a_range_is_fixed_by_what_had_printed_when_its_block_started(world, model):
    g, x, v, every = world
    day, bar = 500, 30                                               # everything from this bar on is replaced
    other = changed(g, day, bar)
    other.h[day, bar:] *= 1.01                                       # wider bars too: the filter reads only high and low
    y = bk.inputs(NQ, other)
    a = bk.ranges(x, said(x, v, every, model), every)
    b = bk.ranges(y, said(y, m.table(NQ, other)["y"]["size"], every, model), every)
    upto = bar // bk.BLOCK + 1                                        # the block starting at that bar included
    for kind in bk.KINDS:
        for level in bk.LEVELS:
            np.testing.assert_allclose(a[kind][level][day, :upto], b[kind][level][day, :upto], rtol=1e-9)
            np.testing.assert_allclose(a[kind][level][:day], b[kind][level][:day], rtol=1e-9)
    assert not np.allclose(a["ends"][0.8][day, upto:], b["ends"][0.8][day, upto:])


@pytest.mark.parametrize("model", ["line", "sv"])
def test_ranges_hold_about_as_often_as_they_promise(world, model):
    g, x, v, every = world
    r = bk.ranges(x, said(x, v, every, model), every)
    use = np.arange(g.n)[:, None] >= 400
    use = np.repeat(use, len(x["blocks"]), axis=1)
    for level in bk.LEVELS:
        assert abs(bk.score(x, r["ends"][level], use)["ended_inside"] - level) < 0.04
        assert abs(bk.score(x, r["stays"][level], use)["stayed_inside"] - level) < 0.04
    ends, stays = bk.score(x, r["ends"][0.8], use), bk.score(x, r["stays"][0.8], use)
    assert stays["points"] > ends["points"] and ends["stayed_inside"] < ends["ended_inside"]


def test_days_that_are_not_known_are_neither_fitted_nor_counted(world):
    g, x, v, _ = world
    known = np.arange(g.n) < 450
    a = bk.ranges(x, bk.line_said(x, known, v), known)
    wild = dict(x, ahead=np.where(known[:, None], x["ahead"], x["ahead"] * 9))
    b = bk.ranges(wild, bk.line_said(wild, known, np.where(known[:, None], v, v * 9)), known)
    np.testing.assert_allclose(a["ends"][0.8][450:], b["ends"][0.8][450:], rtol=1e-9)


def test_the_study_reports_each_model_and_the_bell_curve(world):
    g, _, _, every = world
    out = study.measure(NQ, g, None, every, {"days": np.arange(g.n) >= 400})["days"]
    assert out["days"] == 200 and set(study.MODELS) <= set(out)
    assert 0.6 < out["line"]["ends"]["70"]["ended_inside"] < 0.8
    assert out["sv"]["error"] > 0 and out["bell"]["70"]["blocks"] == out["line"]["ends"]["70"]["blocks"]
