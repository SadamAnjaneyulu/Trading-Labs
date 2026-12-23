# Can the next 15 minutes be called?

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

It is not on the site.
