"""The protective put: hand computed nights, and the base trade must equal the single study's."""
from datetime import date

import numpy as np
import pytest

from engine import overnight_hedge as h
from engine.option_orb import charges
from engine.overnight_study import Rule, run

from test_overnight_grid import market

NIGHT = {"day": date(2024, 1, 1), "call": (120.0, 40.0), "put": (100.0, 420.0), "low": (30.0, 230.0)}


def test_one_crash_night_by_hand():
    # Nifty gaps down about 400: the call loses 80, the sold put loses 320, the bought put gains 200.
    rule = Rule()
    values = h.net(rule, [NIGHT], 1)
    base = (39.5 - 120.5) + (99.5 - 420.5) - charges(120.5, 39.5, 65) - charges(420.5, 99.5, 65)
    low = (229.5 - 30.5) - charges(30.5, 229.5, 65)
    assert values["no put"][0] == pytest.approx(base)
    assert values["with put"][0] == pytest.approx(base + low)


def test_the_cap_check_flags_only_impossible_losses():
    assert h.over_cap([NIGHT]) == 0             # lost 200 before costs, the cap allows 200 + 50 paid
    assert h.over_cap([{**NIGHT, "low": (30.0, 40.0)}]) == 1        # the lower put barely moved: a stale price


def test_the_base_trade_is_the_single_studys_trade():
    rule = Rule()
    index, futures, expiries, load = market()
    found, skipped, sessions = h.nights(rule, "15:20", "09:20", index, expiries, load)
    # the first night's expiry is 9 days past its exit, which the rule skips
    assert skipped == {"no stored expiry within 8 days of the exit": 1} and len(found) == len(sessions) - 2
    days = [x["day"] for x in found]
    got = h.measures(rule, days, h.net(rule, found, 1)["no put"], sessions)[0]
    single = run(rule, index, futures, expiries, load)
    want = next(x["all"] for x in single["results"]
                if (x["instrument"], x["exit"], x["slippage"]) == ("options", "09:20", 0.5))
    assert got == pytest.approx(want)


def test_a_missing_lower_put_skips_the_night_for_both():
    rule = Rule()
    index, futures, expiries, load = market()
    chain = load(expiries[0])
    gone = {n: {k: v for k, v in legs.items() if not (k[1] == "P" and k[0] < 21_600)} for n, legs in chain.items()}
    found, skipped, _ = h.nights(rule, "15:20", "09:20", index, expiries, lambda e: gone)
    full, _, _ = h.nights(rule, "15:20", "09:20", index, expiries, load)
    assert len(found) + skipped.get("no price for the lower put", 0) == len(full)


def test_report_prints_both_pairs(capsys):
    h.report(Rule(), *market())
    out = capsys.readouterr().out
    assert "buy 15:20, sell 09:20" in out and "buy 15:07, sell 09:15" in out
    assert out.count("with put") == 2 * 2 * 2          # 2 pairs x 2 slippages x (all + one year)
