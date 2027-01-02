# Heston check

How close a fitted Heston model comes to stored Nifty option prices it was not fitted to. It is a pricing check, not
a strategy test. Code: `services/engine/engine/heston_check.py`. Run it from Actions with the "Heston check"
workflow. The rules (days, times, quotes, fit and score) are at the top of the code file.

## What the site's calibrator does (run 53336149424, 986 readings, 22 Jun 2023 to 13 Nov 2024)

Scored on strikes left out of the fit. "Vol" is implied volatility in points. The history has no bid or ask.

| Fit | Median miss, points | 95th percentile | Median miss, vol | Beyond 10 points | Beyond 2 vol |
|---|---|---|---|---|---|
| Two nearest expiries together | 2.13 | 13.57 | 0.50 | 8.3% | 10.6% |
| Each expiry alone (as the live page) | 1.44 | 6.04 | 0.34 | 1.0% | 2.1% |

- Fitting two expiries together fails on expiry day: the expiring options miss by 10.6 vol points at the median, and
  967 of 986 fits hit the mean reversion speed limit.
- Each expiry alone left 77 readings unfitted (too few quotes), mostly on expiry day, so its expiry day figures
  cover fewer quotes.
- Not tested: whether the calendar clock (nights and weekends counted like trading time) causes the two expiry
  failure.

## A calibrator supplied at run time

The `HESTON_PKG` repository secret can hold a calibrator that is not in the repository (base64 of a tar.gz with
`heston_from_scratch.py` and `heston_numpy.py`). It is run on the same quotes and prints summary numbers only.
