# Can the next 15 minutes be called?

> **Correction, 25 December 2026:** the "up" pass below does not hold. Its rival, the share at each time of day, is
> noisy enough for a model to beat it with no information. Against a rival that knows only the clock, Nifty's and Bank
> Nifty's up gains were within luck (33% and 23%). See `NEXT15_MARKETS.md`.

**Up or down: passed the rule, by very little. Range or directional: failed.** Rules and code:
`services/engine/engine/next15_study.py`, committed before the first run on real data.
Run: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51248902097

Asked at every 5 minute close from 09:30 to 15:00, on 821 NIFTY days up to 14 November 2024 (the held back days
were not read). The bar was how often each happened at that time of day. Brier score, lower is better.

| Question | Index | Base | Model | Chance of luck | Passed |
| --- | --- | --- | --- | --- | --- |
| Up | NIFTY | 0.25019 | 0.24955 | 0.03% | yes |
| Up | BANKNIFTY | 0.25038 | 0.24985 | 0.07% | yes |
| Up | SENSEX (152 days) | 0.25064 | 0.24959 | 2.1% | yes |
| Directional | NIFTY | 0.24818 | 0.24792 | 9.5% | no |
| Directional | BANKNIFTY | 0.24451 | 0.24398 | 0.02% | yes, but NIFTY decides |
| Directional | SENSEX | 0.24735 | 0.24600 | 0.8% | yes, but NIFTY decides |

## How small the up lean is

NIFTY was higher 15 minutes later 52% of the time.

| The tenth of times it leaned | Said up | Was up | Started 5 minutes later |
| --- | --- | --- | --- |
| most up | 57% | 56% | 55% |
| most down | 48% | 50% | 48% |

So it rarely says anything far from a coin flip, and its "down" is barely below one.

## Checks and limits

- A spot index lags its stocks, which can look like a forecast. Started 5 minutes later, up still passed (NIFTY chance
  of luck 0.003%), though BANKNIFTY alone would no longer be beyond luck (8%).
- The NIFTY gain was smaller in the second half of the days than the first.
- One model and one list of inputs, two questions. The same days have been used by earlier studies here.
- Spot prices only. No futures, costs or option prices, and no trade was tested.
- Nothing from 18 November 2024 on has been tested.

## Round 2: how far it can move, and what a desk would add

Rules and code: `services/engine/engine/desk15_study.py`, committed before the first run on real data, with one
change made after that run stopped (an index with no scored day is left out; NIFTY never is). Run:
https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51252567742

**Size of the next 15 minutes: passed clearly.** The model reads the recent bars, the day so far, the 09:15
forecast, India VIX and the time of day. Its rivals were the usual size at that time, leaned towards recent
movement or towards today's. QLIKE, lower is better.

| Index | Days | Recent rule | Today rule | Model | Ended inside 1 SD | Inside 2 SD |
| --- | --- | --- | --- | --- | --- | --- |
| NIFTY | 921 | 0.2353 | 0.2353 | 0.1938 | 73% | 95% |
| BANKNIFTY | 920 | 0.2438 | 0.2417 | 0.2005 | 74% | 95% |
| SENSEX | 252 | 0.2988 | 0.2941 | 0.2519 | 76% | 95% |

**Desk inputs: nothing proven.** Signed futures volume, futures volume, basis, open interest, the other index's
lead and VIX changes, from front month futures. The bar was a chance of luck below 1%.

| Added to price alone | NIFTY chance of luck | BANKNIFTY |
| --- | --- | --- |
| Size | 5.9%, and worse in the second half | 7.2% |
| Up or down | 20% | 35% |
| Up or down, 5 minutes later | worse than price alone | worse than price alone |

Range against directional still failed (NIFTY, desk inputs over the bar: 25%). SENSEX futures start too late for
any desk fit.

Limits:

- The two rivals each lean on one number. A simple rule combining several was not tried, so the gain is not
  proof that the regression's form matters.
- Order book flow, dealer gamma from option open interest and the index's own shares were not tested: the first is
  not stored, option history is too short, and shares need membership history.
- The size is where the price ends 15 minutes later, not the high or low touched on the way.
- Nothing from 18 November 2024 on has been tested.

## On the site

Markets, Next day, Nifty, "Next 15 minutes" (`services/engine/engine/next15.py`): the price only up or down
chance from round 1, and the size from round 2, each with how it did on the days before the held back date.
Those days alone are fitted and counted. Range against directional is not shown. It reads ICICI's bars and has not
been run with a live login.
