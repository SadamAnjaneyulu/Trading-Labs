# Do option writers' positions predict Nifty and Bank Nifty to expiry?

**No. 0 of 28 tries passed.** Rules and code: `services/engine/engine/writer_footprint.py`, committed before any run.

Run: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51834665081

The first run (51833511700) is void. It read the expiry price from the expiring options' settle prices, which in
NSE's files are not intrinsic values (a check against the futures, run 51834141628, found them 2% to 3% off). It
was caught because the index ended above its forward in only 30% of cycles. The expiry price now comes from the
options' last trades by put call parity, which matched the same expiry's future within 1 basis point. No rule was
changed; the same 28 tries ran again.

## Data

NSE daily index F&O files, cycles from entry (close of the first session after the previous expiry) to expiry.
Nothing on or after 18 Nov 2024 was read. Sensex options are on BSE and not stored. Daily files only: nothing intraday.

| Series | Usable cycles | First expiry | Last expiry |
|---|---:|---|---|
| NIFTY weekly | 299 | 2019-02-21 | 2024-11-14 |
| NIFTY monthly | 105 | 2016-01-28 | 2024-10-31 |
| BANKNIFTY weekly | 440 | 2016-06-02 | 2024-11-13 |
| BANKNIFTY monthly | 105 | 2016-01-28 | 2024-10-30 |

## 1. Direction to expiry

A line fitted on earlier cycles only (at least 60) calls up or down; the trade holds the future to expiry, 0.053% a
round trip. Return is the sum of trade returns. Always long is the same trade, always up.

| Series | Predictor | Total trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades per day | Always long | Holm chance |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NIFTY weekly | skew | 239 | 47.3% | 0.92 | -0.23 | -14.3% | 32.4% | 0.200 | 57.9% | 1.00 |
| NIFTY weekly | pcr | 239 | 51.5% | 1.39 | 0.88 | 55.0% | 18.1% | 0.200 | 57.9% | 0.34 |
| NIFTY weekly | dpcr | 239 | 47.7% | 0.82 | -0.55 | -34.8% | 72.8% | 0.200 | 57.9% | 1.00 |
| NIFTY weekly | all three | 239 | 48.1% | 1.03 | 0.09 | 5.8% | 40.0% | 0.200 | 57.9% | 1.00 |
| NIFTY monthly | skew | 45 | 62.2% | 1.14 | 0.18 | 9.1% | 14.7% | 0.045 | 22.9% | 1.00 |
| NIFTY monthly | pcr | 45 | 51.1% | 1.38 | 0.44 | 21.9% | 12.6% | 0.045 | 22.9% | 1.00 |
| NIFTY monthly | dpcr | 45 | 55.6% | 0.85 | -0.23 | -11.5% | 18.8% | 0.045 | 22.9% | 1.00 |
| NIFTY monthly | all three | 45 | 64.4% | 1.26 | 0.32 | 15.9% | 17.0% | 0.045 | 22.9% | 1.00 |
| BANKNIFTY weekly | skew | 380 | 46.6% | 0.81 | -0.51 | -77.0% | 99.9% | 0.199 | 16.5% | 1.00 |
| BANKNIFTY weekly | pcr | 380 | 47.9% | 0.85 | -0.37 | -57.0% | 89.7% | 0.199 | 16.5% | 1.00 |
| BANKNIFTY weekly | dpcr | 380 | 51.6% | 1.07 | 0.15 | 23.5% | 44.8% | 0.199 | 16.5% | 1.00 |
| BANKNIFTY weekly | all three | 380 | 51.8% | 1.00 | 0.01 | 1.4% | 83.9% | 0.199 | 16.5% | 1.00 |
| BANKNIFTY monthly | skew | 45 | 48.9% | 0.84 | -0.23 | -15.2% | 44.4% | 0.045 | 18.8% | 1.00 |
| BANKNIFTY monthly | pcr | 45 | 46.7% | 0.58 | -0.74 | -48.6% | 60.5% | 0.045 | 18.8% | 1.00 |
| BANKNIFTY monthly | dpcr | 45 | 60.0% | 1.30 | 0.35 | 23.4% | 41.2% | 0.045 | 18.8% | 1.00 |
| BANKNIFTY monthly | all three | 45 | 62.2% | 1.39 | 0.44 | 29.4% | 38.9% | 0.045 | 18.8% | 1.00 |

## 2. Where expiry settles

**Walls hold.** Share of expiries between the biggest call OI strike above the forward and the biggest put OI strike
below it, against what the options priced, compared with mirror strikes at the same distances.

| Series | Inside the walls | Options priced | Excess over mirror strikes | Holm chance |
|---|---:|---:|---:|---:|
| NIFTY weekly | 69.9% | 63.8% | 2.9 points | 1.00 |
| NIFTY monthly | 59.0% | 52.4% | 5.9 points | 1.00 |
| BANKNIFTY weekly | 59.5% | 56.2% | -3.7 points | 1.00 |
| BANKNIFTY monthly | 41.0% | 43.1% | -1.0 points | 1.00 |

**Pull to max pain.** The future held to expiry toward the max pain strike.

| Series | Total trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades per day | Always long | Holm chance |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NIFTY weekly | 299 | 43.5% | 0.82 | -0.47 | -46.0% | 57.9% | 0.199 | 28.8% | 1.00 |
| NIFTY monthly | 105 | 51.4% | 1.14 | 0.17 | 26.3% | 31.7% | 0.046 | 54.8% | 1.00 |
| BANKNIFTY weekly | 440 | 44.5% | 0.73 | -0.74 | -125.5% | 138.4% | 0.199 | 42.0% | 1.00 |
| BANKNIFTY monthly | 105 | 51.4% | 1.25 | 0.26 | 58.8% | 54.2% | 0.046 | 55.6% | 1.00 |

## 3. Which side breaks

Among expiries that settled beyond a wall: does the walls' OI say which side, beyond plain distance?

| Series | Breaks | Scored | Nearer wall broke | Log loss gain over distance only | Holm chance |
|---|---:|---:|---:|---:|---:|
| NIFTY weekly | 90 | 50 | 74.0% | -0.0169 | 1.00 |
| NIFTY monthly | 43 | 3 | 66.7% | 0.0643 | 1.00 |
| BANKNIFTY weekly | 178 | 138 | 72.5% | -0.0042 | 1.00 |
| BANKNIFTY monthly | 62 | 22 | 77.3% | -0.0036 | 1.00 |

## What it means

- **Direction:** nothing beat chance after 28 tries. The best raw result, Nifty weekly put call OI ratio (1 in 83
  before correction), made 55% against 58% for always long, so it fails anyway.
- **Walls:** expiry does land between the walls more often than options price (Nifty weekly 70% against 64%), but
  mirror strikes at the same distance do the same. That gap is options overpricing the move, not the walls holding.
- **Max pain:** no pull. It lost money on Bank Nifty weekly.
- **Breaks:** the nearer wall breaks about three times in four, which plain distance explains. Wall OI adds nothing.
- Earlier tries on these files: 4 (nse_ml_study.py, next day direction from participant OI and walls), all failed.

## Limits

- Daily files only: positions are read once a day, at the close. Intraday OI changes are not seen.
- Monthly series have 45 scored cycles for direction, too few to find a small edge.
- Prices are closes, so a thinly traded strike's price can be stale.
- The 15 minute size model could not be rebuilt for 2016 to 2019, so moves are measured with point in time HAR.
