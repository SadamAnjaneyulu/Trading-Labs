import numpy as np
from engine import four_markets as fm


def test_first_break_uses_next_open_not_trigger_and_skips_last_minute():
    o,h,l,c = [np.full((3,30),100.) for _ in range(4)]
    c[0,16] = 101
    o[0,17] = 103
    c[0,20] = 98
    c[0,-1] = 107
    c[1,-1] = 101
    c[2,15] = 99
    o[2,16] = 98
    c[2,-1] = 97
    s, x = fm.breaks((o,h,l,c))
    assert s.ravel().tolist() == [1,0,-1]
    assert (s*x).ravel().tolist() == [4,0,1]


def test_all_extra_signals_are_invariant_to_target_block_and_later_changes():
    rng = np.random.default_rng(2)
    g = [rng.uniform(100,101,(15,390)) for _ in range(4)]
    g[1] += .2
    g[2] -= .2
    for i in (6,17,25):
        changed=[a.copy() for a in g]
        for a in changed:
            a[:,15*i:] = rng.uniform(90,110,a[:,15*i:].shape)
        b=fm.extras(changed)
        assert len(b)==10
        for k,(s,x) in fm.extras(g).items():
            j = i-26
            np.testing.assert_array_equal(s[:,j],b[k][0][:,j])
            np.testing.assert_allclose(x[:,j],g[3][:,15*i+14]-g[0][:,15*i])


def test_hours_start_at_open_and_ignore_final_partial_hour():
    for width in (390,375):
        x=np.arange(width)[None,:]
        o,h,l,c=fm.bars([x]*4,60)
        assert o.shape==(1,6)
        assert c[0,-1]==359 and o[0,1]==60


def test_directional_excursions_from_open_and_joint_break():
    x=np.full((1,30),100.)
    high=x.copy()
    low=x.copy()
    high[0,14]=102.
    low[0,15]=97.
    u,d=fm.excursions((x,high,low,x))
    np.testing.assert_allclose(u,[[200,0]])
    np.testing.assert_allclose(d,[[0,300]])


def test_duplicating_signals_in_one_week_does_not_create_more_evidence():
    days=np.arange("2023-01-01","2024-01-01",dtype="datetime64[D]")
    g=np.random.default_rng(1).normal(size=(len(days),1))
    x=fm.test(days,g,np.ones_like(g,bool))
    y=fm.test(days,np.tile(g,(1,4)),np.ones((len(days),4),bool))
    assert x["weeks"]==y["weeks"] and y["n"]==4*x["n"]
    np.testing.assert_allclose(x["se"],y["se"])


def test_holm_is_step_down_and_monotone():
    from engine.four_results import adjust
    x=[{"p":p} for p in (.02,.04,.001,.019)]
    adjust(dict(enumerate(x)))
    np.testing.assert_allclose([v["holm"] for v in x],[.057,.057,.004,.057])
