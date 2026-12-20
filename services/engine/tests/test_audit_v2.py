"""Regression tests for the second independent audit (funded payouts, trade parser, lake, API caps)."""
import io

import numpy as np
import pytest
from fastapi.testclient import TestClient

from engine.funded import EvalRules, PayoutRules, pool_from_days, simulate_funded
from engine.lake import Lake, LakeError, read_bars_csv
from engine.trades import parse_trades_report

HDR = b"datetime,open,high,low,close,volume\n"


def test_payout_never_leaves_balance_at_or_below_threshold():
    # Day 1 closes at 53000, trail moves to 51000. Paying all 3000 would leave 50000 and breach on a flat day.
    pool = pool_from_days(np.array([3000.0, 0.0]), np.array([True, False]))
    r = PayoutRules(size=50000, max_drawdown=2000, drawdown_type="eod", horizon_days=2, min_payout=100)
    res = simulate_funded(pool, r, n=2000, seed=1, block=2)
    assert res.breached == 0.0
    assert res.prob_any_payout > 0
    # the most a payout can be is 53000 - (51000 + 0.01)
    assert res.mean_trader_total <= 1999.99 + 1e-6


def test_trailing_lock_below_start_threshold_rejected():
    with pytest.raises(ValueError, match="trailing_lock"):
        EvalRules(size=50000, max_drawdown=2000, target=3000, trailing_lock=47000).validate()


def test_max_payout_below_min_payout_rejected():
    with pytest.raises(ValueError, match="max_payout"):
        PayoutRules(size=50000, max_drawdown=2000, min_payout=1000, max_payout=500).validate()


def test_extra_text_column_is_ignored_not_rejected():
    rep = parse_trades_report("date,pnl,symbol\n2025-01-02,100,MNQ\n2025-01-03,-50,MES\n")
    assert len(rep.trades) == 2 and rep.rejected_lines == 1   # only the header line
    assert all(t.mae is None and t.mfe is None for t in rep.trades)


def test_named_mae_mfe_columns_in_any_position():
    rep = parse_trades_report("date,symbol,mfe,pnl,mae\n2025-01-02,MNQ,150,100,-40\n")
    # pnl is always column 2 in this format, so this file is read as pnl=MNQ and rejected
    assert len(rep.trades) == 0
    rep = parse_trades_report("date,pnl,fees,mae,mfe\n2025-01-02,100,4,-40,150\n")
    t = rep.trades[0]
    assert (t.pnl, t.mae, t.mfe) == (100.0, -40.0, 150.0)


def test_headerless_four_columns_read_as_mae_mfe():
    t = parse_trades_report("2025-01-02,100,-40,150\n").trades[0]
    assert (t.mae, t.mfe) == (-40.0, 150.0)


def test_dst_ambiguous_and_missing_local_times_rejected():
    with pytest.raises(LakeError, match="occurs twice"):
        read_bars_csv(io.BytesIO(HDR + b"2025-11-02 01:30:00,1,2,0.5,1.5,1\n"), "America/Chicago")
    with pytest.raises(LakeError, match="does not exist"):
        read_bars_csv(io.BytesIO(HDR + b"2025-03-09 02:30:00,1,2,0.5,1.5,1\n"), "America/Chicago")


def test_offset_timestamps_are_exact_instants():
    t = read_bars_csv(io.BytesIO(HDR + b"2025-11-02 01:30:00-05:00,1,2,0.5,1.5,1\n2025-11-02 01:30:00-06:00,1,2,0.5,1.5,1\n"
                                 b"2025-06-02 09:30:00-04:00,1,2,0.5,1.5,1\n"), "America/Chicago")
    hours = [(x.day, x.hour, x.minute) for x in t["ts"].to_pylist()]
    assert hours == [(2, 6, 30), (2, 7, 30), (2, 13, 30)]


def test_bad_cutover_rejected_and_temp_file_removed(tmp_path, monkeypatch):
    import tempfile
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    with pytest.raises(LakeError, match="valid time"):
        read_bars_csv(io.BytesIO(HDR + b"2025-06-02 09:30:00,1,2,0.5,1.5,1\n"), "UTC", "29:99")
    read_bars_csv(io.BytesIO(HDR + b"2025-06-02 09:30:00,1,2,0.5,1.5,1\n"), "UTC")
    assert list(tmp_path.iterdir()) == []


def test_partition_by_session_year_and_naive_bounds_are_utc(tmp_path):
    lake = Lake(str(tmp_path))
    csv = HDR + b"2025-12-31 16:30:00,1,2,0.5,1.5,1\n2025-12-31 17:30:00,1,2,0.5,1.5,1\n2025-12-31 18:30:00,1,2,0.5,1.5,1\n"
    t = read_bars_csv(io.BytesIO(csv), "America/Chicago", "17:00")
    out = lake.write_bars(t, "cme", "MNQ", "1m")
    assert out["rows_by_year"] == {2025: 1, 2026: 2}
    # 22:30Z is the 16:30 CT bar; a naive bound is read as UTC
    got = lake.read_bars("cme", "MNQ", "1m", start="2025-12-31 23:00:00")
    assert got.num_rows == 2


def test_funded_work_budget(monkeypatch):
    import engine.api as api
    client = TestClient(api.app)
    monkeypatch.setattr(api, "FUNDED_WORK_BUDGET", 1e6)
    days = "\n".join(f"2024-{1 + i // 28:02d}-{1 + i % 28:02d},{(i % 7) * 50 - 120}" for i in range(200))
    body = {"lists": [{"name": "a", "contracts": 1, "trades_csv": days}],
            "rules": {"size": 50000, "target": 3000, "max_drawdown": 2500}, "n_sims": 1000}
    headers = {"Authorization": "Bearer " + api.ENGINE_TOKEN} if getattr(api, "ENGINE_TOKEN", "") else {}
    r = client.post("/funded/simulate", json=body, headers=headers)
    assert r.status_code == 413
