# Simple ML models

Trading Labs can train three classic models on your stored bars and test them through the same gates as every strategy. No deep learning, no GPU, no extra cost: training runs inside the engine on Vercel, in plain numpy.

## The three models

| Model | What it learns | Settings |
| --- | --- | --- |
| linear | Ridge regression: predicts the next move in basis points as a weighted sum of the features | l2 (penalty that shrinks the weights, 0 means plain least squares) |
| logistic | Logistic regression fitted by gradient descent: the probability the next move is up (or that a trade wins) | l2, learning_rate, iterations |
| boosted_trees | Gradient boosted decision trees: many small if/then trees added together, can catch non linear patterns | trees, depth, learning_rate, min_leaf |

Signal mode also needs `horizon_bars`: how many bars ahead the model predicts, and how long each trade is held.

## Two ways to use a model

1. **Filter (start here).** Take one frozen template setting, for example an MA cross. The model learns from that template's own past trades which ones tended to win, and skips the entries it scores below your threshold. The result shows the template with and without the filter, side by side.
2. **Signal.** The model trades on its own: long when the predicted probability of up is at or above the threshold, short when it is at or below 1 minus the threshold (linear: predicted move beyond the threshold in bps). Each trade holds `horizon_bars` unless a stop, target or session end comes first.

## Features

All computed at the close of a bar from that bar and earlier ones only: `ret_1`, `ret_3`, `ret_6`, `ret_12`, `ret_24` (log returns), `vol_12`, `vol_48` (volatility), `range_1`, `range_12` (bar ranges), `dist_sma_20`, `dist_sma_50` (distance from averages), `rsi_14`, `close_location`, `bars_into_session`, `session_gap`, `session_return`. You pick which ones go in.

## How it stays honest

* **No look ahead.** Features use the past only, the trade fills at the next bar's open, and a test proves that changing future bars never changes earlier trades.
* **Purged walk forward.** The in sample window is cut into folds. Each fold is predicted by a model trained only on earlier data, using only samples whose outcome was already known before the fold starts. Every reported prediction comes from a model that never saw its answer.
* **Locked out of sample.** `oos_mode` frozen uses one model trained on in sample only. `refit` keeps retraining forward as you would live. Either way nothing is chosen by out of sample numbers, and each run is logged as an out of sample look.
* **Multiple testing.** Every model setting x threshold x exit is a combination. The deflated Sharpe counts all of them plus every earlier ML combination on the same series.
* **Same gates.** In and out of sample seven metrics, deflated Sharpe, PBO, and optional walk forward selection, cost stress, Monte Carlo and regimes.

Two prediction checks are shown per model setting: **hit rate** (share of calls on the right side) and **information coefficient** (rank correlation of prediction and outcome; 0 is no skill, 0.02 to 0.05 is already useful on intraday data, much higher usually means a bug or look ahead).

## How you run it

Ask the agent panel in plain words, for example:

> Train a logistic filter on my MA cross 10/50 on MNQ 5m. Features ret_1, ret_6, vol_12, rsi_14, bars_into_session. l2 0 and 0.1, learning rate 0.5, 300 iterations, thresholds 0.55 and 0.6, 5 anchored folds, in sample to 2024-12-31, oos frozen.

The agent asks for anything missing (execution costs, split date, settings) instead of guessing. The same tool is `train_ml_model` in the REST API and the MCP server.

## Limits per run

Up to 24 model settings, 300 combinations, 16 features and 400,000 training samples per fit. Bigger runs are refused with a message saying what to cut.
