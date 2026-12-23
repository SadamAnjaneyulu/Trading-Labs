"""Prop firm evaluation and funded account Monte Carlo.

Part 1, the evaluation. Each simulated evaluation draws days from a history with replacement (single
days, or contiguous circular blocks) and stops at the first of:
  * balance >= size + target, days with trades >= min_days, and the consistency rule holds -> pass
  * balance (or, with open P&L checks, the open low of a trade) at or below the drawdown threshold -> fail
  * a day's loss reaches the daily loss limit (fail mode)                                      -> fail
  * max_days drawn days used without passing                                                   -> timed out

Part 2, the funded account. A passed account starts again at its size and trades drawn days up to a
horizon. After each day it may request a payout when the payout rules allow; the trader keeps the
profit split. It ends when it breaches its drawdown, reaches the maximum number of payouts (if the
firm closes it then), or reaches the horizon.

Inside a day without trade level data: daily loss limit, drawdown breach against the previous
threshold, end of day trailing update, pass check.

Inside a day with trade level data (MAE and MFE for every trade), trades are replayed in time order.
For each trade the open high (balance + MFE) and open low (balance + MAE) are known but not which came
first, so `excursion_order` chooses: "worst" (default) raises an intraday trailing threshold with the
open high before testing the open low, which can only make a breach more likely; "best" tests the low
first. Overlap between trades is not known from a trade list, so concurrent open positions are treated
as one after another, which can understate combined open drawdown.

Evaluations per funded account = 1 / p. Expected days to the next funded account = E[days per attempt] / p
(Wald's identity). The median of that total comes from simulated chains of attempts.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from typing import Literal

import numpy as np

PASS, DD, DLL, TIME, ACTIVE = 0, 1, 2, 3, -1
DAYS_PER_MONTH = 21                      # trading days a monthly fee pays for
SIZES = (0.25, 0.5, 1.0, 1.5, 2.0, 3.0)  # multiples of the trade list's size that are compared
HARD_CAP_DAYS = 1000
MAX_TRADES_PER_DAY = 500
MAX_CHAIN_ATTEMPTS = 200_000
Z95 = 1.959963984540054

DrawdownType = Literal["eod", "intraday", "static"]


# ---------------------------------------------------------------- day pool
@dataclass
class DayPool:
    """The history that simulations draw from: one entry per day of the series.

    day_pnl and traded always exist. The trade arrays exist only when every trade has MAE and MFE:
    t_pnl, t_mae, t_mfe are [L, K] padded with zeros, t_n[L] holds the number of trades per day.
    """
    day_pnl: np.ndarray
    traded: np.ndarray
    t_pnl: np.ndarray | None = None
    t_mae: np.ndarray | None = None
    t_mfe: np.ndarray | None = None
    t_n: np.ndarray | None = None

    @property
    def has_trades(self) -> bool:
        return self.t_n is not None

    def __len__(self) -> int:
        return len(self.day_pnl)


def pool_from_days(days: np.ndarray, traded: np.ndarray | None = None) -> DayPool:
    d = np.asarray(days, dtype=float)
    t = np.ones(len(d), dtype=bool) if traded is None else np.asarray(traded, dtype=bool)
    if len(t) != len(d):
        raise ValueError("traded mask length does not match the day pool")
    return DayPool(d, t)


def pool_from_trade_days(day_trades: list[list[tuple[float, float, float]]], traded: np.ndarray) -> DayPool:
    """day_trades[i] = list of (pnl, mae, mfe) in time order for day i (empty for a flat day)."""
    L = len(day_trades)
    K = max([len(x) for x in day_trades] + [1])
    if K > MAX_TRADES_PER_DAY:
        raise ValueError(f"more than {MAX_TRADES_PER_DAY} trades on one day")
    t_pnl = np.zeros((L, K))
    t_mae = np.zeros((L, K))
    t_mfe = np.zeros((L, K))
    t_n = np.zeros(L, dtype=np.int32)
    for i, trades in enumerate(day_trades):
        t_n[i] = len(trades)
        for j, (p, a, f) in enumerate(trades):
            t_pnl[i, j], t_mae[i, j], t_mfe[i, j] = p, a, f
    return DayPool(t_pnl.sum(axis=1), np.asarray(traded, dtype=bool), t_pnl, t_mae, t_mfe, t_n)


# ---------------------------------------------------------------- rules
def _pos(v) -> bool:
    return isinstance(v, (int, float)) and math.isfinite(v) and v > 0


@dataclass
class AccountRules:
    """Drawdown rules shared by the evaluation and the funded account."""
    size: float
    max_drawdown: float
    drawdown_type: DrawdownType = "eod"
    trailing_lock: float | None = None       # trailing threshold stops rising at this balance
    daily_loss_limit: float | None = None
    daily_loss_mode: Literal["cap", "fail"] = "cap"
    check_open_pnl: bool = False             # test breaches on each trade's open low (needs MAE)
    excursion_order: Literal["worst", "best"] = "worst"

    def validate_account(self) -> None:
        if not _pos(self.size) or not _pos(self.max_drawdown):
            raise ValueError("size and max_drawdown must be finite numbers above zero")
        if self.max_drawdown >= self.size:
            raise ValueError("max_drawdown must be smaller than the account size")
        if self.drawdown_type not in ("eod", "intraday", "static"):
            raise ValueError("drawdown_type must be eod, intraday or static")
        if self.daily_loss_mode not in ("cap", "fail"):
            raise ValueError("daily_loss_mode must be cap or fail")
        if self.excursion_order not in ("worst", "best"):
            raise ValueError("excursion_order must be worst or best")
        for name in ("trailing_lock", "daily_loss_limit"):
            v = getattr(self, name)
            if v is not None and not _pos(v):
                raise ValueError(f"{name} must be above zero or left empty")
        if self.trailing_lock is not None and self.trailing_lock < self.size - self.max_drawdown:
            raise ValueError("trailing_lock is below the starting threshold (size minus max_drawdown)")

    @property
    def needs_trades(self) -> bool:
        return self.drawdown_type == "intraday" or self.check_open_pnl


@dataclass
class EvalRules(AccountRules):
    target: float = 0.0
    min_days: int = 0                        # minimum days WITH TRADES before a pass counts
    max_days: int | None = None              # maximum days drawn; None = up to 1000
    consistency_pct: float | None = None     # best day's profit must be at most this % of total profit
    eval_fee: float = 0.0
    activation_fee: float = 0.0
    monthly_fee: float = 0.0                 # charged at the start of every 21 trading days of an attempt

    def validate(self) -> None:
        self.validate_account()
        if not _pos(self.target):
            raise ValueError("target must be a finite number above zero")
        if self.max_days is not None and not (1 <= self.max_days <= HARD_CAP_DAYS):
            raise ValueError(f"max_days must be between 1 and {HARD_CAP_DAYS}")
        if self.min_days < 0:
            raise ValueError("min_days cannot be negative")
        if self.max_days is not None and self.min_days > self.max_days:
            raise ValueError("min_days is larger than max_days, so no evaluation could pass")
        if self.consistency_pct is not None and not (0 < self.consistency_pct <= 100):
            raise ValueError("consistency_pct must be above 0 and at most 100")
        for name in ("eval_fee", "activation_fee", "monthly_fee"):
            v = getattr(self, name)
            if not (math.isfinite(v) and v >= 0):
                raise ValueError(f"{name} must be zero or more")


@dataclass
class PayoutRules(AccountRules):
    horizon_days: int = 60                   # days simulated after funding
    min_days_between: int = 0                # days WITH TRADES needed since funding or the last payout
    buffer: float = 0.0                      # balance must stay above size + buffer after a payout
    min_payout: float = 0.0                  # smallest payout a request can be
    max_payout: float | None = None          # largest single payout
    profit_split: float = 1.0                # trader's share of each payout, 0 to 1
    max_payouts: int | None = None
    close_after_max_payouts: bool = False
    consistency_pct: float | None = None     # best day of the payout window at most this % of its profit

    def validate(self) -> None:
        self.validate_account()
        if not (1 <= self.horizon_days <= HARD_CAP_DAYS):
            raise ValueError(f"horizon_days must be between 1 and {HARD_CAP_DAYS}")
        if self.min_days_between < 0 or self.buffer < 0 or self.min_payout < 0:
            raise ValueError("payout minimums and buffer cannot be negative")
        if self.max_payout is not None and self.max_payout < self.min_payout:
            raise ValueError("max_payout is below min_payout, so no payout could be made")
        if self.max_payout is not None and not _pos(self.max_payout):
            raise ValueError("max_payout must be above zero or left empty")
        if not (0 < self.profit_split <= 1):
            raise ValueError("profit_split must be above 0 and at most 1")
        if self.max_payouts is not None and self.max_payouts < 1:
            raise ValueError("max_payouts must be at least 1 or left empty")
        if self.consistency_pct is not None and not (0 < self.consistency_pct <= 100):
            raise ValueError("consistency_pct must be above 0 and at most 100")


# ---------------------------------------------------------------- core
@dataclass
class _State:
    bal: np.ndarray
    peak: np.ndarray
    thr: np.ndarray
    outcome: np.ndarray
    used: np.ndarray
    tdays: np.ndarray
    pos: np.ndarray
    left: np.ndarray
    best_day: np.ndarray       # best single day profit in the current window (consistency)
    window_start: np.ndarray   # balance at the start of the current window

    @classmethod
    def new(cls, n: int, r: AccountRules) -> "_State":
        bal = np.full(n, float(r.size))
        return cls(bal, bal.copy(), np.full(n, float(r.size - r.max_drawdown)), np.full(n, ACTIVE, dtype=np.int8),
                   np.zeros(n, dtype=np.int32), np.zeros(n, dtype=np.int32), np.zeros(n, dtype=np.int64),
                   np.zeros(n, dtype=np.int32), np.zeros(n), bal.copy())


PAYOUT_MARGIN = 0.01   # one cent kept above the threshold after a payout (breach is balance <= threshold)


def _trail(s: _State, idx: np.ndarray, level: np.ndarray, r: AccountRules) -> None:
    """Raise the trailing threshold for sims idx whose `level` makes a new peak."""
    up = level > s.peak[idx]
    ia = idx[up]
    if ia.size == 0:
        return
    s.peak[ia] = level[up]
    t = s.peak[ia] - r.max_drawdown
    if r.trailing_lock is not None:
        t = np.minimum(t, r.trailing_lock)
    s.thr[ia] = np.maximum(s.thr[ia], t)


def _step_day(s: _State, act: np.ndarray, pool: DayPool, r: AccountRules, rng: np.random.Generator, block: int) -> np.ndarray:
    """Advance the active sims by one drawn day. Returns the sims still active afterwards."""
    L = len(pool)
    need = act[s.left[act] <= 0]
    if need.size:
        s.pos[need] = rng.integers(0, L, size=need.size)
        s.left[need] = block
    k = s.pos[act] % L
    s.pos[act] += 1
    s.left[act] -= 1
    s.used[act] += 1
    s.tdays[act] += pool.traded[k]
    start = s.bal[act].copy()
    dll = r.daily_loss_limit

    if not r.needs_trades:
        p = pool.day_pnl[k].copy()
        if dll is not None:
            hit = p <= -dll
            if r.daily_loss_mode == "fail":
                s.outcome[act[hit]] = DLL
                keep = ~hit
                act, p, k, start = act[keep], p[keep], k[keep], start[keep]
            else:
                p[hit] = -dll
        s.bal[act] += p
        breach = s.bal[act] <= s.thr[act]
        s.outcome[act[breach]] = DD
        keep = ~breach
        act, start = act[keep], start[keep]
    else:
        assert pool.has_trades
        stopped = np.zeros(act.size, dtype=bool)  # day ended early by a capped daily loss limit
        alive = np.ones(act.size, dtype=bool)
        n_tr = pool.t_n[k]
        for j in range(int(n_tr.max(initial=0))):
            m = alive & ~stopped & (n_tr > j)
            if not m.any():
                break
            ii = np.flatnonzero(m)
            sims, kk = act[ii], k[ii]
            pnl, mae, mfe = pool.t_pnl[kk, j], pool.t_mae[kk, j], pool.t_mfe[kk, j]
            hi = s.bal[sims] + mfe
            if r.drawdown_type == "intraday" and r.excursion_order == "worst":
                _trail(s, sims, hi, r)
            lo = s.bal[sims] + mae
            if dll is not None:
                hit = (lo - start[ii]) <= -dll
                if r.daily_loss_mode == "fail":
                    s.outcome[sims[hit]] = DLL
                    alive[ii[hit]] = False
                else:
                    s.bal[sims[hit]] = start[ii[hit]] - dll
                    stopped[ii[hit]] = True
                ok = ~hit
                sims, ii, pnl, lo, hi = sims[ok], ii[ok], pnl[ok], lo[ok], hi[ok]
            low_test = lo if (r.check_open_pnl or r.drawdown_type == "intraday") else s.bal[sims] + pnl
            breach = low_test <= s.thr[sims]
            s.outcome[sims[breach]] = DD
            alive[ii[breach]] = False
            ok = ~breach
            sims, ii, pnl, hi = sims[ok], ii[ok], pnl[ok], hi[ok]
            if r.drawdown_type == "intraday" and r.excursion_order == "best":
                _trail(s, sims, hi, r)
            s.bal[sims] += pnl
        # a capped day can still breach on its closing balance
        live_idx = np.flatnonzero(alive)
        breach = s.bal[act[live_idx]] <= s.thr[act[live_idx]]
        s.outcome[act[live_idx[breach]]] = DD
        alive[live_idx[breach]] = False
        act, start = act[alive], start[alive]

    if r.drawdown_type == "eod" and act.size:
        _trail(s, act, s.bal[act], r)
    if act.size:
        s.best_day[act] = np.maximum(s.best_day[act], s.bal[act] - start)
    return act


def _consistent(s: _State, idx: np.ndarray, pct: float | None) -> np.ndarray:
    if pct is None:
        return np.ones(idx.size, dtype=bool)
    profit = s.bal[idx] - s.window_start[idx]
    return (profit > 0) & (s.best_day[idx] <= pct / 100.0 * profit)


def simulate_attempts(pool: DayPool | np.ndarray, r: EvalRules, n: int, rng: np.random.Generator, block: int = 1,
                      traded: np.ndarray | None = None, *, min_day_profit: float = 0,
                      horizon: int | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Return outcomes and days used. A research horizon may end before a pass is possible."""
    r.validate()
    if not isinstance(pool, DayPool):
        pool = pool_from_days(pool, traded)
    if len(pool) == 0:
        raise ValueError("empty day pool")
    if r.needs_trades and not pool.has_trades:
        raise ValueError("intraday drawdown or open P&L checks need MAE and MFE on every trade")
    cap = min(int(r.max_days), HARD_CAP_DAYS) if r.max_days else HARD_CAP_DAYS
    if horizon is not None:
        if horizon < 1:
            raise ValueError("horizon must be at least one day")
        cap = min(cap, horizon)
    block = max(1, int(block))
    s = _State.new(n, r)
    qualifying = np.zeros(n, dtype=np.int32) if min_day_profit else None
    goal = r.size + r.target
    for _ in range(cap):
        act = np.flatnonzero(s.outcome == ACTIVE)
        if act.size == 0:
            break
        if qualifying is not None:
            before = s.bal.copy()
        act = _step_day(s, act, pool, r, rng, block)
        if act.size:
            if qualifying is not None:
                qualifying[act] += s.bal[act] - before[act] >= min_day_profit
            counted = s.tdays if qualifying is None else qualifying
            won = (s.bal[act] >= goal) & (counted[act] >= r.min_days) & _consistent(s, act, r.consistency_pct)
            s.outcome[act[won]] = PASS
    s.outcome[s.outcome == ACTIVE] = TIME
    return s.outcome, s.used


# ---------------------------------------------------------------- results
def wilson(p: float, n: int, z: float = Z95) -> tuple[float, float]:
    if n <= 0:
        return 0.0, 1.0
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return max(0.0, centre - half), min(1.0, centre + half)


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
    used_trade_level: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


def _cost(used: np.ndarray, passed: float, r: EvalRules) -> float | None:
    """What one funded account costs on average: every attempt's fees over the pass rate, plus activation."""
    if passed <= 0:
        return None
    months = np.ceil(used / DAYS_PER_MONTH)
    return (r.eval_fee + r.monthly_fee * float(months.mean())) / passed + r.activation_fee


def scaled(pool: DayPool, k: float) -> DayPool:
    """The same history traded k times as large."""
    if not pool.has_trades:
        return DayPool(pool.day_pnl * k, pool.traded)
    return DayPool(pool.day_pnl * k, pool.traded, pool.t_pnl * k, pool.t_mae * k, pool.t_mfe * k, pool.t_n)


def no_edge(pool: DayPool) -> DayPool:
    """The same ups and downs with the average taken out: what this size does with no edge at all."""
    if not pool.has_trades:
        mean = pool.day_pnl[pool.traded].mean() if pool.traded.any() else 0.0
        return DayPool(np.where(pool.traded, pool.day_pnl - mean, pool.day_pnl), pool.traded)
    real = np.arange(pool.t_pnl.shape[1]) < pool.t_n[:, None]
    mean = pool.t_pnl[real].mean() if real.any() else 0.0
    pnl = np.where(real, pool.t_pnl - mean, 0.0)
    mae = np.where(real, np.minimum(np.minimum(pool.t_mae, pnl), 0.0), 0.0)
    mfe = np.where(real, np.maximum(np.maximum(pool.t_mfe, pnl), 0.0), 0.0)
    return DayPool(pnl.sum(axis=1), pool.traded, pnl, mae, mfe, pool.t_n)


def compare_sizes(pool: DayPool, r: EvalRules, n_sims: int, seed: int = 1, block: int = 1,
                  sizes: tuple[float, ...] = SIZES) -> list[dict]:
    """The evaluation at several trade sizes, each beside the same size with no edge."""
    out = []
    for k in sizes:
        at = scaled(pool, k)
        outcome, used = simulate_attempts(at, r, n_sims, np.random.default_rng(seed), block)
        luck, _ = simulate_attempts(no_edge(at), r, n_sims, np.random.default_rng(seed), block)
        p, passed = float((outcome == PASS).mean()), used[outcome == PASS]
        out.append({"size": k, "pass_rate": p, "no_edge_pass_rate": float((luck == PASS).mean()),
                    "median_days_to_pass": float(np.median(passed)) if passed.size else None,
                    "fail_drawdown": float((outcome == DD).mean()), "timed_out": float((outcome == TIME).mean()),
                    "cost_per_funded": _cost(used, p, r)})
    return out


def simulate_evaluation(pool: DayPool | np.ndarray, r: EvalRules, n_sims: int = 20000, seed: int = 1, block: int = 1,
                        traded: np.ndarray | None = None, n_chains: int = 5000) -> EvalResult:
    if not isinstance(pool, DayPool):
        pool = pool_from_days(pool, traded)
    rng = np.random.default_rng(seed)
    out, used = simulate_attempts(pool, r, n_sims, rng, block)
    p = float((out == PASS).mean())
    lo, hi = wilson(p, n_sims)
    pass_days = used[out == PASS]
    avg_days = float(used.mean())

    evals = days_f = med_f = None
    if p > 0:
        evals = 1.0 / p
        days_f = avg_days / p
        need = int(min(MAX_CHAIN_ATTEMPTS, math.ceil(n_chains / p * 1.2)))
        o2, u2 = simulate_attempts(pool, r, need, rng, block)
        totals, t = [], 0
        for oc, du in zip(o2.tolist(), u2.tolist()):
            t += du
            if oc == PASS:
                totals.append(t)
                t = 0
                if len(totals) >= n_chains:
                    break
        if len(totals) >= 200:
            med_f = float(np.median(totals))

    return EvalResult(
        n_sims=n_sims, pass_rate=p, pass_ci_low=lo, pass_ci_high=hi,
        fail_drawdown=float((out == DD).mean()), fail_daily_limit=float((out == DLL).mean()),
        timed_out=float((out == TIME).mean()),
        median_days_to_pass=float(np.median(pass_days)) if pass_days.size else None,
        avg_days_per_attempt=avg_days, evals_per_funded=evals,
        cost_per_funded=_cost(used, p, r),
        days_to_funded=days_f, median_days_to_funded=med_f, pool_days=len(pool),
        pool_trading_days=int(pool.traded.sum()), capped_at_hard_limit=r.max_days is None,
        used_trade_level=r.needs_trades,
    )


@dataclass
class PayoutResult:
    n_accounts: int
    prob_any_payout: float
    prob_any_payout_ci_low: float
    prob_any_payout_ci_high: float
    mean_payouts: float
    mean_trader_total: float        # trader's share, all accounts (zeros included)
    median_trader_total: float
    p90_trader_total: float
    mean_days_to_first_payout: float | None
    median_days_to_first_payout: float | None
    breached: float                 # share of funded accounts that hit drawdown or daily limit fail
    closed_after_max_payouts: float
    survived_horizon: float
    mean_days_alive: float
    net_per_funded: float | None    # mean trader total minus the evaluation cost per funded account
    net_per_eval_dollar: float | None  # mean trader total / cost per funded account
    breached_before_payout: float
    payout_reach: list[float]       # unconditional probability of reaching payout 1, 2, ... up to 6
    payouts_hist: list[int] = field(default_factory=list)  # accounts with 0, 1, 2, ... payouts

    def to_dict(self) -> dict:
        return asdict(self)


def simulate_funded(pool: DayPool | np.ndarray, r: PayoutRules, n: int = 20000, seed: int = 1, block: int = 1,
                    traded: np.ndarray | None = None, cost_per_funded: float | None = None) -> PayoutResult:
    """Simulate n freshly funded accounts over the horizon with the payout rules."""
    r.validate()
    if not isinstance(pool, DayPool):
        pool = pool_from_days(pool, traded)
    if r.needs_trades and not pool.has_trades:
        raise ValueError("intraday drawdown or open P&L checks need MAE and MFE on every trade")
    rng = np.random.default_rng(seed)
    block = max(1, int(block))
    s = _State.new(n, r)
    closed = np.zeros(n, dtype=bool)
    n_pay = np.zeros(n, dtype=np.int32)
    total = np.zeros(n)
    first_day = np.full(n, -1, dtype=np.int32)
    tdays_at_last = np.zeros(n, dtype=np.int32)
    floor = r.size + r.buffer

    for d in range(1, r.horizon_days + 1):
        act = np.flatnonzero((s.outcome == ACTIVE) & ~closed)
        if act.size == 0:
            break
        act = _step_day(s, act, pool, r, rng, block)
        if not act.size:
            continue
        # A payout may never take the balance to or below the drawdown threshold: the threshold is not
        # lowered after a payout, so the account must keep at least PAYOUT_MARGIN above it.
        withdrawable = s.bal[act] - np.maximum(floor, s.thr[act] + PAYOUT_MARGIN)
        eligible = ((s.tdays[act] - tdays_at_last[act]) >= r.min_days_between) & (withdrawable >= max(r.min_payout, 1e-9))
        eligible &= _consistent(s, act, r.consistency_pct)
        if r.max_payouts is not None:
            eligible &= n_pay[act] < r.max_payouts
        idx = act[eligible]
        if idx.size == 0:
            continue
        amt = withdrawable[eligible]
        if r.max_payout is not None:
            amt = np.minimum(amt, r.max_payout)
        s.bal[idx] -= amt
        total[idx] += amt * r.profit_split
        n_pay[idx] += 1
        first_day[idx] = np.where(first_day[idx] < 0, d, first_day[idx])
        tdays_at_last[idx] = s.tdays[idx]
        s.window_start[idx] = s.bal[idx]
        s.best_day[idx] = 0.0
        if r.max_payouts is not None and r.close_after_max_payouts:
            closed[idx[n_pay[idx] >= r.max_payouts]] = True

    any_pay = n_pay > 0
    p_any = float(any_pay.mean())
    lo, hi = wilson(p_any, n)
    fd = first_day[any_pay]
    mean_total = float(total.mean())
    breached = (s.outcome == DD) | (s.outcome == DLL)
    hist = np.bincount(n_pay).tolist()
    return PayoutResult(
        n_accounts=n, prob_any_payout=p_any, prob_any_payout_ci_low=lo, prob_any_payout_ci_high=hi,
        mean_payouts=float(n_pay.mean()), mean_trader_total=mean_total,
        median_trader_total=float(np.median(total)), p90_trader_total=float(np.percentile(total, 90)),
        mean_days_to_first_payout=float(fd.mean()) if fd.size else None,
        median_days_to_first_payout=float(np.median(fd)) if fd.size else None,
        breached=float(breached.mean()), closed_after_max_payouts=float(closed.mean()),
        survived_horizon=float(((s.outcome == ACTIVE) & ~closed).mean()),
        mean_days_alive=float(s.used.mean()),
        net_per_funded=(mean_total - cost_per_funded) if cost_per_funded is not None else None,
        net_per_eval_dollar=(mean_total / cost_per_funded) if cost_per_funded else None,
        breached_before_payout=float((breached & ~any_pay).mean()),
        payout_reach=[float((n_pay >= k).mean()) for k in range(1, min(6, r.max_payouts or 6) + 1)],
        payouts_hist=hist,
    )
