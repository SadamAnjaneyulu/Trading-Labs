from datetime import date, timedelta

import numpy as np

from engine import forced_flow_india as ff


def _cal(n, start=date(2020, 1, 1)):
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += timedelta(days=1)
    return out


def test_holm_is_monotone_and_capped():
    adj = ff.holm([0.01, 0.04, 0.03, 0.5])
    assert adj[0] == 0.04 and adj[2] == 0.09 and adj[1] == 0.09 and adj[3] == 0.5


def test_month_turn_holds_last_and_first_three():
    days = _cal(80)
    m = ff.month_masks(days)["M1"]
    held = [d for d, x in zip(days, m) if x]
    jan_last = max(d for d in days if d.month == 1)
    assert jan_last in held
    feb = [d for d in days if d.month == 2]
    assert feb[0] in held and feb[2] in held and feb[3] not in held


def test_sip_days_pick_first_session_on_or_after_anchor():
    days = _cal(30)
    m2 = ff.month_masks(days)["M2"]
    held = {d for d, x in zip(days, m2) if x}
    assert date(2020, 1, 1) in held and date(2020, 1, 6) in held      # 5 Jan 2020 is a Sunday
    assert date(2020, 1, 10) in held and date(2020, 1, 15) in held


def test_rebalance_days_take_last_session_of_msci_months():
    days = _cal(200)
    ev = ff.rebalance_days(days, [date(2020, 3, 26)])
    assert date(2020, 3, 26) in ev and date(2020, 2, 28) in ev and date(2020, 5, 29) in ev


def test_f1_finds_a_planted_runup_and_charges_costs():
    cal = _cal(900, date(2019, 1, 1))
    rng = np.random.default_rng(1)
    eq = {"NIFTYBEES": (cal, 1 + rng.normal(0, 0.01, len(cal)))}
    evs = []
    for k, i in enumerate(range(150, 850, 120)):
        sym = f"S{k}"
        g = 1 + rng.normal(0, 0.01, len(cal))
        g[i + 1:i + 21] = eq["NIFTYBEES"][1][i + 1:i + 21] * 1.004         # +0.4% a day over the market
        eq[sym] = (cal, g)
        evs.append({"group": "N50_in", "symbol": sym, "announced": cal[i - 1].isoformat(),
                    "close_of": cal[i + 20].isoformat()})
    out = ff.f1(eq, evs, np.random.default_rng(2))
    r1 = out["F1 R1 N50_in"]
    assert r1["total_trades"] == len(evs)
    assert r1["mean_net_trade"] > 0.05 and r1["p"] < 0.05
    assert out["F1 R1 N50_out"]["total_trades"] == 0


def test_f3_fades_the_last_half_hour():
    days = _cal(300, date(2021, 1, 1))
    md = {}
    for k, d in enumerate(days):
        md[d] = {"c0919": 100.0, "c1459": 100.0, "c1529": 100.0 + (1 if k % 2 else -1) * 0.5}
    res = ff.f3_one(md, "X", [], np.random.default_rng(3))
    assert res["F3 C1 X"]["events"] > 0 and res["F3 C2 X"]["total_trades"] > 0
