"""Prop firm evaluation Monte Carlo.

Each simulated evaluation draws days from a daily P&L history with replacement (single days, or
contiguous circular blocks) and stops at the first of:
  * balance >= size + target and trading days with trades >= min_days  -> pass
  * balance <= drawdown threshold                                     -> fail: drawdown
  * a day loses at least the daily loss limit (fail mode)             -> fail: daily limit
  * max_days drawn days used without passing                          -> timed out

Order inside a day: daily loss limit, drawdown breach against the previous end of day threshold,
end of day trailing update (only on a new peak, optionally locked), pass check.

Drawdown is checked at end of day only. Intraday trailing and consistency rules are not modelled.
All simulations advance together one day at a time: O(max_days * n_sims) numpy work.

Evaluations per funded account = 1 / p (geometric number of attempts). Expected trading days to the
next funded account = E[days per attempt] / p by Wald's identity, since attempts are iid and the
number of attempts is a stopping time. The median of that total is estimated from simulated chains.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from typing import Literal

import numpy as np

PASS, DD, DLL, TIME, ACTIVE = 0, 1, 2, 3, -1
HARD_CAP_DAYS = 1000
MAX_CHAIN_ATTEMPTS = 200_000
Z95 = 1.959963984540054


@dataclass
class EvalRules:
    size: float
    target: float
    max_drawdown: float
    drawdown_type: Literal["eod", "static"] = "eod"
    trailing_lock: float | None = None      # trailing threshold stops rising at this balance
    daily_loss_limit: float | None = None
    daily_loss_mode: Literal["cap", "fail"] = "cap"
    min_days: int = 0                       # minimum days WITH TRADES before a pass counts
    max_days: int | None = None             # maximum days drawn (trading calendar days); None = up to 1000
    eval_fee: float = 0.0
    activation_fee: float = 0.0

    def validate(self) -> None:
        for name in ("size", "target", "max_drawdown"):
            v = getattr(self, name)
            if not (isinstance(v, (int, float)) and math.isfinite(v) and v > 0):
                raise ValueError(f"{name} must be a finite number above zero")
        if self.max_drawdown >= self.size:
            raise ValueError("max_drawdown must be smaller than the account size")
        if self.drawdown_type not in ("eod", "static"):
            raise ValueError("drawdown_type must be eod or static")
        if self.daily_loss_mode not in ("cap", "fail"):
            raise ValueError("daily_loss_mode must be cap or fail")
        if self.max_days is not None and not (1 <= self.max_days <= HARD_CAP_DAYS):
            raise ValueError(f"max_days must be between 1 and {HARD_CAP_DAYS}")
        if self.min_days < 0:
            raise ValueError("min_days cannot be negative")
        if self.max_days is not None and self.min_days > self.max_days:
            raise ValueError("min_days is larger than max_days, so no evaluation could pass")
        for name in ("trailing_lock", "daily_loss_limit"):
            v = getattr(self, name)
            if v is not None and not (math.isfinite(v) and v > 0):
                raise ValueError(f"{name} must be above zero or left empty")
        for name in ("eval_fee", "activation_fee"):
            v = getattr(self, name)
            if not (math.isfinite(v) and v >= 0):
                raise ValueError(f"{name} must be zero or more")


@dataclass
class EvalResult:
    n_sims: int
    pass_rate: float
    pass_ci_low: float          # Wilson 95% interval: simulation error only
    pass_ci_high: float
    fail_drawdown: float
    fail_daily_limit: float
    timed_out: float
    median_days_to_pass: float | None
    avg_days_per_attempt: float
    evals_per_funded: float | None
    cost_per_funded: float | None
    days_to_funded: float | None
    median_days_to_funded: float | None
    pool_days: int
    pool_trading_days: int
    capped_at_hard_limit: bool  # True when max_days was empty and the 1000 day cap applied

    def to_dict(self) -> dict:
        return asdict(self)


def wilson(p: float, n: int, z: float = Z95) -> tuple[float, float]:
    if n <= 0:
        return 0.0, 1.0
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return max(0.0, centre - half), min(1.0, centre + half)


def simulate_attempts(days: np.ndarray, r: EvalRules, n: int, rng: np.random.Generator, block: int = 1,
                      traded: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Return (outcome, days_used) arrays of length n."""
    r.validate()
    pool = np.asarray(days, dtype=float)
    L = len(pool)
    if L == 0:
        raise ValueError("empty day pool")
    tmask = np.ones(L, dtype=bool) if traded is None else np.asarray(traded, dtype=bool)
    if len(tmask) != L:
        raise ValueError("traded mask length does not match the day pool")
    cap = min(int(r.max_days), HARD_CAP_DAYS) if r.max_days else HARD_CAP_DAYS
    block = max(1, int(block))

    bal = np.full(n, float(r.size))
    peak = bal.copy()
    thr = np.full(n, float(r.size - r.max_drawdown))
    outcome = np.full(n, ACTIVE, dtype=np.int8)
    used = np.zeros(n, dtype=np.int32)
    tdays = np.zeros(n, dtype=np.int32)
    pos = np.zeros(n, dtype=np.int64)
    left = np.zeros(n, dtype=np.int32)
    goal = r.size + r.target
    dll = r.daily_loss_limit

    for d in range(1, cap + 1):
        act = np.flatnonzero(outcome == ACTIVE)
        if act.size == 0:
            break
        need = act[left[act] <= 0]
        if need.size:
            pos[need] = rng.integers(0, L, size=need.size)
            left[need] = block
        k = pos[act] % L
        p = pool[k].copy()
        tdays[act] += tmask[k]
        pos[act] += 1
        left[act] -= 1
        used[act] = d

        if dll is not None:
            hit = p <= -dll
            if r.daily_loss_mode == "fail":
                outcome[act[hit]] = DLL
                act, p = act[~hit], p[~hit]
            else:
                p[hit] = -dll

        bal[act] += p
        breach = bal[act] <= thr[act]
        outcome[act[breach]] = DD
        act = act[~breach]

        if r.drawdown_type == "eod" and act.size:
            ia = act[bal[act] > peak[act]]
            peak[ia] = bal[ia]
            t = peak[ia] - r.max_drawdown
            if r.trailing_lock is not None:
                t = np.minimum(t, r.trailing_lock)
            thr[ia] = np.maximum(thr[ia], t)

        won = (bal[act] >= goal) & (tdays[act] >= r.min_days)
        outcome[act[won]] = PASS

    outcome[outcome == ACTIVE] = TIME
    return outcome, used


def simulate_evaluation(days: np.ndarray, r: EvalRules, n_sims: int = 20000, seed: int = 1, block: int = 1,
                        traded: np.ndarray | None = None, n_chains: int = 5000) -> EvalResult:
    rng = np.random.default_rng(seed)
    out, used = simulate_attempts(days, r, n_sims, rng, block, traded)
    p = float((out == PASS).mean())
    lo, hi = wilson(p, n_sims)
    pass_days = used[out == PASS]
    avg_days = float(used.mean())

    evals = days_f = med_f = None
    if p > 0:
        evals = 1.0 / p
        days_f = avg_days / p
        # Median of total days to the first pass, from chains of iid attempts consumed in order.
        need = int(min(MAX_CHAIN_ATTEMPTS, math.ceil(n_chains / p * 1.2)))
        o2, u2 = simulate_attempts(days, r, need, rng, block, traded)
        totals, t = [], 0
        for oc, du in zip(o2.tolist(), u2.tolist()):
            t += du
            if oc == PASS:
                totals.append(t)
                t = 0
                if len(totals) >= n_chains:
                    break
        if len(totals) >= 200:  # too few complete chains gives an unreliable median
            med_f = float(np.median(totals))

    pool_days = int(len(days))
    return EvalResult(
        n_sims=n_sims, pass_rate=p, pass_ci_low=lo, pass_ci_high=hi,
        fail_drawdown=float((out == DD).mean()), fail_daily_limit=float((out == DLL).mean()),
        timed_out=float((out == TIME).mean()),
        median_days_to_pass=float(np.median(pass_days)) if pass_days.size else None,
        avg_days_per_attempt=avg_days, evals_per_funded=evals,
        cost_per_funded=(evals * r.eval_fee + r.activation_fee) if evals is not None else None,
        days_to_funded=days_f, median_days_to_funded=med_f, pool_days=pool_days,
        pool_trading_days=int(np.sum(traded)) if traded is not None else pool_days,
        capped_at_hard_limit=r.max_days is None,
    )
