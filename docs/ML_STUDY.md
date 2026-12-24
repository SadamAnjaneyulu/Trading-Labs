# Next day model

Can a model that reads 15 numbers at 15:15 say anything about Nifty's next session? Code: `services/engine/engine/ml_study.py`.

## Rules, fixed before any result

- **Questions, asked at 15:15:** is Nifty higher or lower at 15:15 next session; is the next session's high less low wider or narrower than at the money IV implies (`sqrt(8/pi) * IV / sqrt(252)`).
- **15 numbers:** move since yesterday's 15:15; today's range; 5 session move; 5 session volatility; 7 day ATM IV; its change since 9:20; skew against its last 60 sessions; skew change since 9:20; call and put open interest change since 9:20 as a share of the 9:20 figure (nearest expiry after today); distance to the largest call position above and largest put position below; front futures premium; open interest change since 9:20 of the front two futures together; that change signed by today's move.
- **Models:** a ridge line (penalty 10) and boosted trees (50 trees, depth 2, rate 0.05, 20 rows a leaf). No tuning.
- **Learning:** first 150 usable sessions, predict the next 20, learn again on everything before. The session before each block is left out of training.
- **Pass, direction:** the calls, held 15:15 to 15:15 with 13 points charged each, make money and more than always buying at the same cost.
- **Pass, size:** smaller squared error than a ridge line that knows only ATM IV, today's range and 5 session volatility.
- **Luck (shown, not part of the pass mark):** how often calls shuffled in blocks of 10 days do as well.
- **Dropped days:** counted. The first 60 sessions only build the skew history and are counted apart. If more than 20% of the rest drop, no model runs.
- **Days:** 22 June 2023 to 13 November 2024. The code refuses later days.

A pass here is not proof. Proof is one run, models frozen, on 14 November 2024 to 9 July 2025, which needs the user's approval. April 2026 onward stays sealed.

## Result, learning step (24 December 2026)

346 sessions; 60 built the skew history; 14 of 285 (4.9%) dropped; 271 usable. Forecasts on 121 sessions, 10 May to 12 November 2024. Nifty rose on 55% of them.

**Direction: neither model passed.** One call a day, 13 points charged, returns on the index price with no leverage.

| Calls | Trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades a session | Points | Luck |
|---|---|---|---|---|---|---|---|---|---|
| Ridge line | 121 | 48.8% | 0.93 | -0.36 | -2.7% | 12.1% | 0.95 | -883 | 41% |
| Trees | 121 | 44.6% | 0.83 | -0.96 | -7.3% | 12.9% | 0.95 | -1,962 | 73% |
| Always buy | 121 | 50.4% | 0.97 | -0.15 | -1.2% | 12.3% | 0.95 | -502 | |

**Size: both passed the pass mark, by too little to use.**

| Model | Error against the plain model | Wider or narrower right | Luck |
|---|---|---|---|
| Ridge line | 0.99 (1% smaller) | 76.0% | 1.3% |
| Trees | 0.98 (2% smaller) | 75.2% | 5.6% |
| Plain model | 1.00 | 75.2% | |

The next session was narrower than implied on 75.2% of days, so always saying "narrower" is right as often as these models. Do not read that share as a selling edge: ATM IV also prices the overnight move, and the 9:15 to 15:30 high less low does not contain it, so the comparison leans towards "narrower".

Luck figures are for one try each; allowing for four tries the trees' size figure is not under 5%. The days from 14 November 2024 were not read.
