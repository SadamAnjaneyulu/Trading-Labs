"""Validation statistics for mass parameter searches.

* Probability of Backtest Overfitting (PBO) by Combinatorially Symmetric Cross Validation
  (Bailey, Borwein, Lopez de Prado, Zhu, 2017).
* White's Reality Check for the best of N strategies with a stationary bootstrap
  (White 2000; Politis and Romano 1994), plus the null distribution of the best Sharpe.
* Walk forward efficiency: annualised out of sample return over annualised in sample return.
* Cost stress: desk metrics again after charging an extra cost on every trade.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from itertools import combinations

import numpy as np

from .metrics import compute_metrics
from .trades import Trade


def _sharpe_cols(x: np.ndarray) -> np.ndarray:
    """Per column (per strategy) mean / std (ddof=1). Zero std gives 0, never inf."""
    mu = x.mean(axis=0)
    sd = x.std(axis=0, ddof=1)
    out = np.zeros_like(mu)
    np.divide(mu, sd, out=out, where=sd > 0)
    return out


@dataclass
class PBOResult:
    pbo: float                 # share of splits where the in sample winner ranks at or below the OOS median
    n_splits: int
    n_strategies: int
    n_blocks: int
    logits: list[float]
    median_oos_rank: float     # relative rank of the IS winner out of sample, 0 worst .. 1 best
    prob_oos_loss: float       # share of splits where the IS winner's OOS Sharpe is below zero

    def to_dict(self) -> dict:
        return asdict(self)


def pbo_cscv(returns: np.ndarray, n_blocks: int = 16, max_splits: int | None = 5000, seed: int = 0) -> PBOResult:
    """returns: T x N matrix, one column per parameter combination, rows aligned in time.

    The T rows are cut into n_blocks equal contiguous blocks (remainder rows at the end are dropped).
    For every choice of n_blocks/2 blocks as in sample, the strategy with the best IS Sharpe is found
    and its OOS Sharpe is ranked among all N. omega = rank / (N + 1), logit = ln(omega / (1 - omega)).
    PBO = share of splits with logit <= 0. When max_splits is set and smaller than C(S, S/2),
    that many splits are sampled at random without replacement.
    """
    m = np.asarray(returns, dtype=float)
    if m.ndim != 2 or m.shape[1] < 2:
        raise ValueError("need a T x N matrix with N >= 2 strategies")
    if n_blocks < 2 or n_blocks % 2:
        raise ValueError("n_blocks must be an even number >= 2")
    t, n = m.shape
    size = t // n_blocks
    if size < 2:
        raise ValueError("not enough rows for that many blocks")
    blocks = [m[i * size:(i + 1) * size] for i in range(n_blocks)]
    half = n_blocks // 2
    total = math.comb(n_blocks, half)
    if max_splits and max_splits < total:
        # sample distinct splits without building all C(S, S/2) of them
        rng = np.random.default_rng(seed)
        seen: set[tuple[int, ...]] = set()
        while len(seen) < max_splits:
            seen.add(tuple(sorted(rng.choice(n_blocks, size=half, replace=False).tolist())))
        all_splits = sorted(seen)
    else:
        all_splits = list(combinations(range(n_blocks), half))

    logits, ranks, losses = [], [], 0
    for is_idx in all_splits:
        oos_idx = [i for i in range(n_blocks) if i not in is_idx]
        is_sr = _sharpe_cols(np.vstack([blocks[i] for i in is_idx]))
        oos_sr = _sharpe_cols(np.vstack([blocks[i] for i in oos_idx]))
        best = int(np.argmax(is_sr))
        # rank 1 = worst .. N = best; ties share the average rank
        less = float((oos_sr < oos_sr[best]).sum())
        equal = float((oos_sr == oos_sr[best]).sum())
        rank = less + (equal + 1) / 2
        omega = rank / (n + 1)
        logits.append(math.log(omega / (1 - omega)))
        ranks.append((rank - 1) / (n - 1))
        losses += oos_sr[best] < 0
    lg = np.array(logits)
    return PBOResult(pbo=float((lg <= 0).mean()), n_splits=len(lg), n_strategies=n, n_blocks=n_blocks,
                     logits=[float(x) for x in lg], median_oos_rank=float(np.median(ranks)),
                     prob_oos_loss=losses / len(lg))


def stationary_bootstrap_indices(t: int, mean_block: float, rng: np.random.Generator) -> np.ndarray:
    """Politis and Romano stationary bootstrap: blocks with geometric lengths, mean `mean_block`, wrapping."""
    p = 1.0 / max(1.0, mean_block)
    starts = rng.random(t) < p
    starts[0] = True
    fresh = rng.integers(0, t, size=t)
    pos = np.arange(t)
    block_start = np.maximum.accumulate(np.where(starts, pos, 0))  # index where the current block began
    return (fresh[block_start] + (pos - block_start)) % t


@dataclass
class RealityCheckResult:
    best_index: int               # strategy with the highest mean (what the Reality Check tests)
    best_mean: float
    best_sharpe_annual: float     # annual Sharpe of that same strategy
    max_sharpe_annual: float      # highest annual Sharpe of any strategy (compared to the null below)
    p_value: float                # White's Reality Check p-value for H0: no strategy beats zero
    null_best_sharpe_p50: float   # annual Sharpe of the best of N under the null, median
    null_best_sharpe_p95: float
    null_best_sharpe_p99: float
    sharpe_percentile: float      # where the observed best Sharpe falls in the null best of N distribution
    n_boot: int
    n_strategies: int

    def to_dict(self) -> dict:
        return asdict(self)


def reality_check(returns: np.ndarray, n_boot: int = 2000, mean_block: float = 5.0, seed: int = 0,
                  periods_per_year: int = 252) -> RealityCheckResult:
    """returns: T x N matrix of per period returns (or P&L) for the N strategies searched, time aligned.

    The null is imposed by demeaning each column, so every strategy has zero expected return while the
    cross correlation and serial dependence (via stationary bootstrap blocks) are kept. The same resampled
    rows are used for all columns in each replication, which preserves the dependence between strategies.
    """
    m = np.asarray(returns, dtype=float)
    if m.ndim == 1:
        m = m[:, None]
    t, n = m.shape
    if t < 10:
        raise ValueError("need at least 10 periods")
    rng = np.random.default_rng(seed)
    mu = m.mean(axis=0)
    sr = _sharpe_cols(m)
    best = int(np.argmax(mu))
    stat = math.sqrt(t) * mu.max()
    centred = m - mu
    vbar = np.empty(n_boot)
    best_sr = np.empty(n_boot)
    for b in range(n_boot):
        s = centred[stationary_bootstrap_indices(t, mean_block, rng)]
        vbar[b] = math.sqrt(t) * s.mean(axis=0).max()
        best_sr[b] = _sharpe_cols(s).max()
    ann = math.sqrt(periods_per_year)
    obs_best_sr = sr.max()
    return RealityCheckResult(
        best_index=best, best_mean=float(mu[best]), best_sharpe_annual=float(sr[best] * ann),
        max_sharpe_annual=float(obs_best_sr * ann),
        p_value=float((1 + (vbar >= stat).sum()) / (n_boot + 1)),
        null_best_sharpe_p50=float(np.percentile(best_sr, 50) * ann),
        null_best_sharpe_p95=float(np.percentile(best_sr, 95) * ann),
        null_best_sharpe_p99=float(np.percentile(best_sr, 99) * ann),
        sharpe_percentile=float((best_sr < obs_best_sr).mean() * 100),
        n_boot=n_boot, n_strategies=n,
    )


def null_best_sharpes(returns: np.ndarray, n_boot: int = 2000, mean_block: float = 5.0, seed: int = 0) -> np.ndarray:
    """Per period Sharpe of the best of the N columns in each resample where no column has any edge."""
    m = np.asarray(returns, dtype=float)
    centred = m - m.mean(axis=0)
    rng = np.random.default_rng(seed)
    return np.array([_sharpe_cols(centred[stationary_bootstrap_indices(len(m), mean_block, rng)]).max()
                     for _ in range(n_boot)])


def walk_forward_efficiency(folds: list[tuple[float, int, float, int]], days_per_year: int = 252) -> dict:
    """folds: (in_sample_total_return, in_sample_days, out_of_sample_total_return, oos_days) per fold.

    Each side is annualised linearly (return / days * days_per_year) so different window lengths compare.
    WFE = mean annualised OOS / mean annualised IS. Undefined (None) when mean IS is not positive.
    """
    if not folds:
        raise ValueError("no folds")
    is_ann = [r / d * days_per_year for r, d, _, _ in folds if d > 0]
    oos_ann = [r / d * days_per_year for _, _, r, d in folds if d > 0]
    mi, mo = float(np.mean(is_ann)), float(np.mean(oos_ann))
    return {
        "wfe": (mo / mi) if mi > 0 else None,
        "mean_is_annual": mi, "mean_oos_annual": mo,
        "oos_positive_folds": int(sum(x > 0 for x in oos_ann)), "folds": len(folds),
    }


def cost_stress(trades: list[Trade], capital: float, extra_costs: list[float], days_per_year: int = 252) -> list[dict]:
    """Desk metrics after subtracting each extra cost (account currency per trade) from every trade."""
    out = []
    for c in extra_costs:
        stressed = [Trade(t.day, t.ts, t.pnl - c) for t in trades]
        m = compute_metrics(stressed, capital, days_per_year)
        out.append({"extra_cost_per_trade": c, **(m.to_dict() if m else {})})
    return out
