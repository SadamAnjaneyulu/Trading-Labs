"""Classic machine learning models as trading signals or as filters on a template's entries.

Three models, all plain numpy, all deterministic:

* linear          ridge regression (least squares with an L2 penalty), solved exactly
* logistic        L2 logistic regression fitted by batch gradient descent
* boosted_trees   gradient boosted decision trees on the logistic loss, with 32 quantile bins per feature

How a run works (the rules are fixed and echoed in the output, so results can be read without the code):

1. Features are computed at the close of bar i from bars 0..i only. Every listed feature must be finite.
2. The trade enters at the open of bar i + 1, as with every template.
3. Labels
   mode signal: the log return from the open of bar i + 1 to the open of bar i + 1 + horizon_bars
     (to the close of the session's last bar when intraday and the horizon crosses the session end).
     linear learns that return in basis points, the classifiers learn whether it is above zero.
   mode filter: the template's own trades, run without the filter. A trade's label is its P&L
     (linear: in basis points of capital, classifiers: win or not), known at its exit bar.
4. Purged walk forward. The in sample sessions are cut into folds + 1 chunks. Chunk 0 only trains.
   Each later chunk is predicted by a model trained on earlier chunks (anchored: all of them, rolling:
   the one before), using only samples whose label was known before the chunk's first bar (purge).
   Out of sample, oos_mode frozen applies one model trained on all of in sample; refit keeps
   training forward in chunks of the in sample chunk size, as it would live. Nothing is ever
   predicted by a model that saw its label.
5. Every model setting, threshold and exit setting is a combination. All are reported; the deflated
   Sharpe counts all of them plus prior_trials from earlier runs of the same idea.

Standardisation (linear, logistic) and tree bins use the training rows of each fit only.
"""
from __future__ import annotations

import itertools
import math
from datetime import date

import numpy as np

from .backtest import COMMON, DIRECTIONS, TEMPLATES, BacktestError, Bars, Execution, _cast, _check, _rsi, _sma, expand_grid, signals, simulate, simulate_split

MODELS = {
    "linear": {"l2": float},
    "logistic": {"l2": float, "learning_rate": float, "iterations": int},
    "boosted_trees": {"trees": int, "depth": int, "learning_rate": float, "min_leaf": int},
}
TREE_L2 = 1.0          # leaf weight penalty (fixed)
TREE_BINS = 32
MAX_FEATURES = 16
MAX_ML_COMBOS = 300
MAX_MODEL_CONFIGS = 24
MAX_SAMPLES = 400_000
MAX_FIT_WORK = 4_000_000_000   # summed over fits: samples x features x (iterations, or trees x depth x 3)
MAX_SIM_WORK = 150_000_000     # combinations x bars


# ------------------------------------------------------------------ features
def _shift(x: np.ndarray, k: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if k < len(x):
        out[k:] = x[:-k] if k else x
    return out


def _roll_mean(x: np.ndarray, w: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    ok = np.isfinite(x)
    v = np.where(ok, x, 0.0)
    cs, cn = np.cumsum(np.r_[0.0, v]), np.cumsum(np.r_[0, ok.astype(int)])
    if w <= len(x):
        s, c = cs[w:] - cs[:-w], cn[w:] - cn[:-w]
        out[w - 1:] = np.where(c == w, s / w, np.nan)
    return out


def _roll_std(x: np.ndarray, w: int) -> np.ndarray:
    m = _roll_mean(x, w)
    m2 = _roll_mean(x * x, w)
    return np.sqrt(np.clip(m2 - m * m, 0, None) * w / (w - 1))


def _features(b: Bars, first: np.ndarray, last: np.ndarray) -> dict[str, np.ndarray]:
    lc = np.log(b.c)
    r1 = lc - _shift(lc, 1)
    s_first = first[b.session]
    prev_close = np.full(len(first), np.nan)
    prev_close[1:] = b.c[last[:-1]]
    rng = np.where(b.h > b.l, b.h - b.l, np.nan)
    f = {f"ret_{k}": lc - _shift(lc, k) for k in (1, 3, 6, 12, 24)}
    f |= {
        "vol_12": _roll_std(r1, 12),
        "vol_48": _roll_std(r1, 48),
        "range_1": np.log(b.h / b.l),
        "range_12": _roll_mean(np.log(b.h / b.l), 12),
        "dist_sma_20": lc - np.log(_sma(b.c, 20)),
        "dist_sma_50": lc - np.log(_sma(b.c, 50)),
        "rsi_14": (_rsi(b.c, 14) - 50) / 50,
        "close_location": np.where(np.isfinite(rng), (b.c - b.l) / rng, 0.5),
        "bars_into_session": np.log1p(np.arange(b.n) - s_first),
        "session_gap": np.log(b.o[s_first] / prev_close[b.session]),
        "session_return": lc - np.log(b.o[s_first]),
    }
    return f


FEATURE_DOCS = {
    "ret_1": "log return over the last 1 bar", "ret_3": "over 3 bars", "ret_6": "over 6 bars",
    "ret_12": "over 12 bars", "ret_24": "over 24 bars",
    "vol_12": "standard deviation of 1 bar log returns, last 12 bars", "vol_48": "same, last 48 bars",
    "range_1": "ln(high / low) of the bar", "range_12": "mean of range_1 over 12 bars",
    "dist_sma_20": "ln(close / 20 bar simple average)", "dist_sma_50": "ln(close / 50 bar simple average)",
    "rsi_14": "(Wilder RSI 14 - 50) / 50", "close_location": "(close - low) / (high - low) of the bar",
    "bars_into_session": "ln(1 + bars since the session's first bar)",
    "session_gap": "ln(session open / previous session close)",
    "session_return": "ln(close / session open)",
}


# ------------------------------------------------------------------ models
class _Fit:
    def predict(self, x: np.ndarray) -> np.ndarray: ...
    importance: np.ndarray


def _standardise(x: np.ndarray):
    mu, sd = x.mean(axis=0), x.std(axis=0)
    sd = np.where(sd > 0, sd, 1.0)
    return mu, sd


class Linear(_Fit):
    def __init__(self, x, y, l2):
        self.mu, self.sd = _standardise(x)
        z = (x - self.mu) / self.sd
        self.b0 = float(y.mean())
        a = z.T @ z + l2 * len(z) * np.eye(z.shape[1])     # penalty l2 per sample on standardised weights
        try:
            self.w = np.linalg.solve(a, z.T @ (y - self.b0))
        except np.linalg.LinAlgError:                       # l2 = 0 with collinear features
            self.w = np.linalg.lstsq(z, y - self.b0, rcond=None)[0]
        self.importance = np.abs(self.w)

    def predict(self, x):
        return self.b0 + ((x - self.mu) / self.sd) @ self.w


def _sigmoid(v):
    return 1 / (1 + np.exp(-np.clip(v, -35, 35)))


class Logistic(_Fit):
    def __init__(self, x, y, l2, learning_rate, iterations):
        self.mu, self.sd = _standardise(x)
        z = (x - self.mu) / self.sd
        n = len(z)
        w, b0 = np.zeros(z.shape[1]), 0.0
        for _ in range(iterations):            # batch gradient descent on the mean log loss + l2/2 |w|^2
            g = _sigmoid(z @ w + b0) - y
            w -= learning_rate * (z.T @ g / n + l2 * w)
            b0 -= learning_rate * g.mean()
        self.w, self.b0 = w, b0
        self.importance = np.abs(w)

    def predict(self, x):
        return _sigmoid(((x - self.mu) / self.sd) @ self.w + self.b0)


class BoostedTrees(_Fit):
    """Level wise trees on binned features; Newton leaf values on the logistic loss."""

    def __init__(self, x, y, trees, depth, learning_rate, min_leaf):
        n, nf = x.shape
        qs = np.linspace(0, 1, TREE_BINS + 1)[1:-1]
        self.edges = [np.unique(np.quantile(x[:, j], qs)) for j in range(nf)]
        xb = self._bin(x)
        p0 = min(max(y.mean(), 1e-6), 1 - 1e-6)
        self.base = math.log(p0 / (1 - p0))
        self.lr, self.depth, self.trees = learning_rate, depth, []
        self.importance = np.zeros(nf)
        f = np.full(n, self.base)
        B = TREE_BINS
        for _ in range(trees):
            p = _sigmoid(f)
            g, h = p - y, np.maximum(p * (1 - p), 1e-12)
            node = np.zeros(n, dtype=np.int64)
            levels = []
            for d in range(depth):
                m = 2 ** d
                best_gain = np.zeros(m)
                best_f = np.full(m, -1)
                best_t = np.full(m, B)
                G = np.bincount(node, g, m)
                H = np.bincount(node, h, m)
                parent = G * G / (H + TREE_L2)
                for j in range(nf):
                    key = node * B + xb[:, j]
                    gs = np.bincount(key, g, m * B).reshape(m, B).cumsum(1)
                    hs = np.bincount(key, h, m * B).reshape(m, B).cumsum(1)
                    cs = np.bincount(key, None, m * B).reshape(m, B).cumsum(1)
                    gl, hl, cl = gs[:, :-1], hs[:, :-1], cs[:, :-1]
                    gr, hr, cr = G[:, None] - gl, H[:, None] - hl, cs[:, -1:] - cl
                    gain = gl * gl / (hl + TREE_L2) + gr * gr / (hr + TREE_L2) - parent[:, None]
                    gain = np.where((cl >= min_leaf) & (cr >= min_leaf), gain, 0.0)
                    t = gain.argmax(1)
                    gv = gain[np.arange(m), t]
                    better = gv > best_gain + 1e-12
                    best_gain = np.where(better, gv, best_gain)
                    best_f = np.where(better, j, best_f)
                    best_t = np.where(better, t, best_t)
                for k in range(m):
                    if best_f[k] >= 0:
                        self.importance[best_f[k]] += best_gain[k]
                levels.append((best_f, best_t))
                node = self._step(node, xb, best_f, best_t)
            G = np.bincount(node, g, 2 ** depth)
            H = np.bincount(node, h, 2 ** depth)
            leaf = -G / (H + TREE_L2) * learning_rate
            self.trees.append((levels, leaf))
            f += leaf[node]

    @staticmethod
    def _step(node, xb, bf, bt):
        fj = bf[node]
        go_right = (fj >= 0) & (xb[np.arange(len(node)), np.maximum(fj, 0)] > bt[node])
        return node * 2 + go_right

    def _bin(self, x):
        return np.stack([np.searchsorted(e, x[:, j], side="right") for j, e in enumerate(self.edges)], axis=1)

    def predict(self, x):
        xb = self._bin(x)
        f = np.full(len(x), self.base)
        for levels, leaf in self.trees:
            node = np.zeros(len(x), dtype=np.int64)
            for bf, bt in levels:
                node = self._step(node, xb, bf, bt)
            f += leaf[node]
        return _sigmoid(f)


def _fit(model: str, hp: dict, x, y) -> _Fit:
    if model == "linear":
        return Linear(x, y, hp["l2"])
    if model == "logistic":
        return Logistic(x, y, hp["l2"], hp["learning_rate"], hp["iterations"])
    return BoostedTrees(x, y, hp["trees"], hp["depth"], hp["learning_rate"], hp["min_leaf"])


def _fit_cost(model: str, hp: dict, n: int, nf: int) -> float:
    if model == "linear":
        return n * nf * nf
    if model == "logistic":
        return n * nf * hp["iterations"] * 2
    return n * nf * hp["trees"] * hp["depth"] * 3


# ------------------------------------------------------------------ grid
def _values(k, typ, v):
    vs = v if isinstance(v, list) else [v]
    if not vs:
        raise BacktestError(f"{k} has an empty list")
    return [_cast(k, typ, x) for x in vs]


def _model_grid(model: str, hp: dict, mode: str) -> list[dict]:
    if model not in MODELS:
        raise BacktestError(f"model must be one of {', '.join(MODELS)}")
    spec = dict(MODELS[model]) | ({"horizon_bars": int} if mode == "signal" else {})
    unknown, missing = set(hp) - set(spec), set(spec) - set(hp)
    if unknown:
        raise BacktestError(f"Unknown model settings for {model}: {', '.join(sorted(unknown))}")
    if missing:
        raise BacktestError(f"Missing model settings for {model}: {', '.join(sorted(missing))}")
    keys = list(spec)
    out = [dict(zip(keys, vs)) for vs in itertools.product(*[_values(k, spec[k], hp[k]) for k in keys])]
    for c in out:
        if not c.get("l2", 0) >= 0:
            raise BacktestError("l2 must be 0 or more")
        if model == "logistic" and not (0 < c["learning_rate"] <= 10 and 1 <= c["iterations"] <= 5000):
            raise BacktestError("logistic needs 0 < learning_rate <= 10 and iterations 1 to 5000")
        if model == "boosted_trees" and not (1 <= c["trees"] <= 500 and 1 <= c["depth"] <= 6
                                             and 0 < c["learning_rate"] <= 1 and c["min_leaf"] >= 1):
            raise BacktestError("boosted_trees needs trees 1 to 500, depth 1 to 6, 0 < learning_rate <= 1, min_leaf >= 1")
        if mode == "signal" and not 1 <= c["horizon_bars"] <= 500:
            raise BacktestError("horizon_bars must be 1 to 500")
    return out


def _check_threshold(model: str, mode: str, t: float):
    if model != "linear" and not 0.5 <= t < 1:
        raise BacktestError("For logistic and boosted_trees the threshold is a probability from 0.5 to below 1")
    if model == "linear" and mode == "signal" and t < 0:
        raise BacktestError("For linear in signal mode the threshold is a predicted return in basis points, 0 or more")


# ------------------------------------------------------------------ run
def _chunks(idx: list[int], k: int) -> list[np.ndarray]:
    return [c for c in np.array_split(np.asarray(idx), k) if len(c)]


def run_ml(*, mode: str, model: str, model_params: dict, features: list[str], thresholds: list[float],
           exits: dict, direction: str, b: Bars, ex: Execution, is_end: date, folds: int, train_mode: str,
           oos_mode: str, template: str | None = None, template_params: dict | None = None) -> dict:
    """Out of fold predictions and their trades for every combination. Returns the pieces the research
    evaluator needs plus model diagnostics."""
    if mode not in ("signal", "filter"):
        raise BacktestError("mode must be signal or filter")
    if train_mode not in ("rolling", "anchored"):
        raise BacktestError("train_mode must be rolling or anchored")
    if oos_mode not in ("frozen", "refit"):
        raise BacktestError("oos_mode must be frozen or refit")
    if not 2 <= folds <= 20:
        raise BacktestError("folds must be 2 to 20")
    if not features or len(features) > MAX_FEATURES or len(set(features)) != len(features):
        raise BacktestError(f"List 1 to {MAX_FEATURES} different features")
    bad = [f for f in features if f not in FEATURE_DOCS]
    if bad:
        raise BacktestError(f"Unknown features: {', '.join(bad)}. Use: {', '.join(FEATURE_DOCS)}")
    if direction not in DIRECTIONS:
        raise BacktestError("direction must be long, short or both")
    if not thresholds:
        raise BacktestError("List at least one threshold")
    for t in thresholds:
        _check_threshold(model, mode, t)
    configs = _model_grid(model, model_params, mode)
    if len(configs) > MAX_MODEL_CONFIGS:
        raise BacktestError(f"{len(configs)} model settings; the limit is {MAX_MODEL_CONFIGS} per run")

    first, last = b.session_bounds()
    if mode == "filter":
        if template not in TEMPLATES:
            raise BacktestError(f"filter mode needs a template: {', '.join(TEMPLATES)}")
        base = expand_grid(template, template_params or {})
        if len(base) != 1:
            raise BacktestError("filter mode needs one frozen template setting (no lists in template_params)")
        base_p = base[0]
        exit_grid = [base_p]
    else:
        spec = {k: v for k, v in COMMON.items()}
        missing = set(spec) - set(exits)
        unknown = set(exits) - set(spec)
        if missing or unknown:
            raise BacktestError(f"exits needs exactly: {', '.join(spec)}")
        keys = list(spec)
        exit_grid = [dict(zip(keys, vs)) for vs in itertools.product(*[_values(k, spec[k], exits[k]) for k in keys])]
        for e in exit_grid:
            if e["stop_type"] == "range":
                raise BacktestError("stop_type range is only for opening_range_breakout")
            _check("ma_cross", {"fast": 1, "slow": 2, "direction": direction, **e})   # the templates' exit checks

    n_combos = len(configs) * len(thresholds) * len(exit_grid)
    if n_combos > MAX_ML_COMBOS:
        raise BacktestError(f"{n_combos} combinations; the limit per ML run is {MAX_ML_COMBOS}. Split the grid.")
    if n_combos * b.n > MAX_SIM_WORK:
        raise BacktestError("Too many combinations for this many bars. Narrow the dates, resample or split the grid.")

    feats = _features(b, first, last)
    X_all = np.column_stack([feats[f] for f in features])
    finite = np.isfinite(X_all).all(axis=1)
    n = b.n

    # decision bars and when each label becomes known
    if mode == "filter":
        t_entry, t_exit_, t_stop = signals(template, base_p, b, first, last)
        cand_j = np.flatnonzero(t_entry)
        cand_j = cand_j[cand_j >= 1]
        base_tr = simulate(template, base_p, b, ex, first, last)[0]
        tr = base_tr
        ts_list = np.array([np.datetime64(d["entry_ts"].replace("+00:00", "")).astype("datetime64[us]").astype(np.int64)
                            for _, d in tr], dtype=np.int64)
        entry_j = np.searchsorted(b.ts, ts_list)
        exit_ts = np.array([np.datetime64(d["exit_ts"].replace("+00:00", "")).astype("datetime64[us]").astype(np.int64)
                            for _, d in tr], dtype=np.int64)
        exit_k = np.searchsorted(b.ts, exit_ts)
        pnl = np.array([t.pnl for t, _ in tr])
        lab_i = entry_j - 1
        keep = (lab_i >= 0) & finite[np.clip(lab_i, 0, n - 1)]
        lab_i, known = lab_i[keep], exit_k[keep]
        y_reg = pnl[keep] / ex.capital * 1e4
        labels = {None: (lab_i, known, y_reg)}
        pred_i = cand_j - 1
        pred_i = pred_i[finite[pred_i]]
    else:
        s_last = last[b.session]
        j = np.arange(1, n)
        labels = {h: (j, j + h, j + h <= n - 1, s_last) for h in sorted({c["horizon_bars"] for c in configs})}
        pred_i = np.flatnonzero(finite[:-1])

    # sessions to fold chunks (by bar index of each session start)
    sessions = list(b.session_date)
    is_sess = [s for s, d in enumerate(sessions) if d <= is_end]
    oos_sess = [s for s, d in enumerate(sessions) if d > is_end]
    if len(is_sess) < folds + 1 or len(oos_sess) < 2:
        raise BacktestError("Not enough sessions on each side of is_end for these folds")
    is_chunks = _chunks(is_sess, folds + 1)
    chunk_len = max(1, len(is_chunks[0]))
    oos_chunks = [np.asarray(oos_sess)] if oos_mode == "frozen" else _chunks(oos_sess, math.ceil(len(oos_sess) / chunk_len))
    test_chunks = is_chunks[1:] + oos_chunks
    # bar ranges [start, end] per chunk
    def bar_span(c):
        return int(first[c[0]]), int(last[c[-1]])

    plan = []   # (test_start_bar, test_end_bar, train_start_bar, label, in_sample_test)
    for ci, c in enumerate(test_chunks):
        t0, t1 = bar_span(c)
        if ci < folds:            # in sample folds
            tr_from = 0 if train_mode == "anchored" else bar_span(is_chunks[ci])[0]
            plan.append((t0, t1, tr_from, True))
        else:
            if oos_mode == "frozen":
                tr_from = 0 if train_mode == "anchored" else bar_span(is_chunks[-1])[0]
            else:
                prev = (is_chunks + oos_chunks)[folds + (ci - folds)]
                tr_from = 0 if train_mode == "anchored" else bar_span(prev)[0]
            plan.append((t0, t1, tr_from, False))

    # work budget
    total = 0.0
    for c in configs:
        total += len(plan) * _fit_cost(model, c, min(n, MAX_SAMPLES), len(features))
    if total > MAX_FIT_WORK:
        raise BacktestError("Too much model training for one run. Use fewer settings, fewer trees or iterations, "
                            "fewer folds, fewer features, or fewer bars.")

    def train_set(label_key, h, tr_from, t0):
        if mode == "filter":
            li, kn, yr = labels[None]
            m = (li >= tr_from) & (kn < t0)
            return li[m], yr[m]
        j, e, ok, s_last = labels[h]
        i_ = j - 1
        if label_key:                      # intraday: the label ends at the session's last close
            cross = e > s_last[j]
            px = np.where(cross, b.c[s_last[j]], np.where(ok, b.o[np.minimum(e, n - 1)], np.nan))
            known = np.where(cross, s_last[j], np.where(ok, e, n))
            same = b.session[np.minimum(j, n - 1)] == b.session[i_]
        else:
            px = np.where(ok, b.o[np.minimum(e, n - 1)], np.nan)
            known = np.where(ok, e, n)
            same = np.ones(len(j), bool)
        y = np.log(px / b.o[j]) * 1e4
        m = (i_ >= tr_from) & (known < t0) & finite[i_] & np.isfinite(y) & same
        return i_[m], y[m]

    is_last_bar = int(last[is_sess[-1]])
    fitted_from = n                    # the first bar any model could predict
    model_rows, per_combo, combos, ambiguous = [], [], [], []
    for cfg in configs:
        h = cfg.get("horizon_bars")
        # predictions depend on the label rule; for signal mode intraday changes the label, so group by it
        intraday_opts = sorted({e["intraday"] for e in exit_grid}) if mode == "signal" else [None]
        for intra in intraday_opts:
            score = np.full(n, np.nan)
            imp = np.zeros(len(features))
            fit_log = []
            for t0, t1, tr_from, in_s in plan:
                li, y = train_set(intra, h, tr_from, t0)
                if len(li) > MAX_SAMPLES:
                    li, y = li[-MAX_SAMPLES:], y[-MAX_SAMPLES:]
                tgt = y if model == "linear" else (y > 0).astype(float)
                rows = pred_i[(pred_i >= t0) & (pred_i <= t1)]
                if len(li) < 50 or (model != "linear" and len(np.unique(tgt)) < 2):
                    fit_log.append({"test_from": sessions[b.session[t0]].isoformat(), "train_samples": int(len(li)),
                                    "note": "too few training samples, no predictions"})
                    continue
                fm = _fit(model, cfg, X_all[li], tgt)
                fitted_from = min(fitted_from, int(t0))
                if len(rows):
                    score[rows] = fm.predict(X_all[rows])
                tot = fm.importance.sum()
                if tot > 0:
                    imp += fm.importance / tot
                fit_log.append({"test_from": sessions[b.session[t0]].isoformat(),
                                "test_to": sessions[b.session[t1]].isoformat(), "in_sample": in_s,
                                "train_samples": int(len(li)), "predictions": int(len(rows))})
            fitted = sum(1 for f in fit_log if "predictions" in f)
            diag = _diagnostics(score, train_set(intra, h, 0, n + 1), is_last_bar, model)
            model_rows.append({"model_settings": cfg, **({"intraday_label": intra} if mode == "signal" else {}),
                               "fits": fit_log, "feature_weight": {f: (float(w / fitted) if fitted else None)
                                                                   for f, w in zip(features, imp)},
                               "diagnostics": diag})
            for thr in thresholds:
                for e_p in exit_grid:
                    if mode == "signal" and e_p["intraday"] != intra:
                        continue
                    entry = np.zeros(n, dtype=np.int8)
                    if mode == "signal":
                        s = score[:-1]
                        ok = np.isfinite(s)
                        if model == "linear":
                            up, dn = ok & (s >= thr) & (s > 0), ok & (s <= -thr) & (s < 0)
                        else:
                            up, dn = ok & (s >= thr), ok & (s <= 1 - thr)
                        if e_p["intraday"]:
                            same = b.session[1:] == b.session[:-1]
                            up, dn = up & same, dn & same
                        if direction in ("long", "both"):
                            entry[1:][up] = 1
                        if direction in ("short", "both"):
                            entry[1:][dn] = -1
                        sig = (entry, np.zeros(n, dtype=np.int8), np.full(n, np.nan))
                        tr, amb = simulate_split("ml", e_p, b, ex, is_end, ({}, {}), sig=sig, hold_bars=h)
                        params = {"model": model, **cfg, "threshold": thr, "direction": direction, **e_p}
                    else:
                        s = np.r_[np.nan, score[:-1]]      # s[j] is the score at decision bar j - 1, for an entry at j
                        take = np.isfinite(s) & (s >= thr)
                        entry = np.where(take, t_entry, 0).astype(np.int8)
                        tr, amb = simulate_split(template, base_p, b, ex, is_end, ({}, {}), sig=(entry, t_exit_, t_stop))
                        params = {"model": model, **cfg, "threshold": thr, "template": template, **base_p}
                    combos.append(params)
                    per_combo.append(tr)
                    ambiguous.append(amb)

    out = {"combos": combos, "per_combo": per_combo, "ambiguous": ambiguous, "models": model_rows,
           "features": {f: FEATURE_DOCS[f] for f in features}}
    if mode == "filter":
        # Split at the cutoff like the filtered versions, so the two are compared like for like.
        # The filter cannot trade before its first fit, so the template without it starts there too.
        entry = np.where(np.arange(n) > fitted_from, t_entry, 0).astype(np.int8)     # decided on the bar before
        out["unfiltered_trades"] = simulate_split(template, base_p, b, ex, is_end, ({}, {}), sig=(entry, t_exit_, t_stop))[0]
    return out


def _diagnostics(score, labelled, is_last_bar: int, model: str) -> dict:
    """Out of fold prediction quality, in and out of sample: hit rate (sign or class agrees with the
    outcome) and information coefficient (rank correlation of score and outcome)."""
    li, y = labelled
    s = score[li]
    ok = np.isfinite(s)
    li, y, s = li[ok], y[ok], s[ok]
    out = {}
    is_mask = li <= is_last_bar
    centre = 0.0 if model == "linear" else 0.5
    for name, m in (("in_sample", is_mask), ("out_of_sample", ~is_mask)):
        if m.sum() < 10:
            out[name] = {"predictions": int(m.sum()), "hit_rate": None, "information_coefficient": None}
            continue
        ss, yy = s[m], y[m]
        hit = float(((ss > centre) == (yy > 0)).mean() * 100)
        rs = np.argsort(np.argsort(ss)).astype(float)
        ry = np.argsort(np.argsort(yy)).astype(float)
        ic = float(np.corrcoef(rs, ry)[0, 1]) if rs.std() > 0 and ry.std() > 0 else None
        out[name] = {"predictions": int(m.sum()), "hit_rate": hit, "information_coefficient": ic}
    return out
