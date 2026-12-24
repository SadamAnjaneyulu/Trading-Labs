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
