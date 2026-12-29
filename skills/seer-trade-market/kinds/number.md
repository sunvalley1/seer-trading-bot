# A number in a range, and several numbers

What these two kinds need on top of `../SKILL.md`. Names and figures in the examples are made up; prices here have no fees in them.

## A number in a range

PAYS says `a number from <low> to <high>`. UP is outcome 1 and pays (answer - low) / (high - low). DOWN is outcome 0 and pays the rest. At or below the low end DOWN pays 1, at or above the high end UP pays 1. If the answer is Invalid, only Invalid pays.

So a price is no chance. It is the part of the range that UP or DOWN is expected to pay, and `npm run market` says below the table which number the prices stand for.

**Give the part that you expect: `--own "1=0.588"`.** One of the two is enough, because they ask the same thing. Go through what can happen, take what UP pays in each case, and average that. For a range from 0 to 200:

| The answer | Your chance | UP pays |
|---|---|---|
| 40 | 20% | 0.20 |
| 120 | 60% | 0.60 |
| 240, beyond the end | 20% | 1, not 1.20 |

0.2 x 0.20 + 0.6 x 0.60 + 0.2 x 1 = 0.60. The average of the answers is 128, and 128 / 200 = 0.64 would be wrong: an answer beyond an end pays no more than the end. Then take Invalid off. At 2% that leaves 0.98 x 0.60 = 0.588.

UP costs 0.46 and DOWN 0.53. With `--own "1=0.588" --weight 0.5` your number and the price are 0.524 together. That is 0.064 more than UP costs, and enough.

- **Type the part, never the answer.** 120 out of 0 to 200 is 0.60. From 50 to 200 it would be (120 - 50) / 150 = 0.467.
- **Say what the edge is in the answer's own units.** Five cents on a range from 0 to 200 are 10. If your research cannot tell 110 from 120, it is no edge.
- **Go by the numbers of the outcomes.** Now and then a market calls them by other names, or by these names the wrong way round. Outcome 0 pays more when the answer is low, whatever it is called. STATE says it when the names are swapped.
- **A question of yes or no can be asked as a number from 0 to 100**, often with [%] behind it. If it can only end at one of the two ends, the part that UP is expected to pay is simply the chance of yes.
- A position here seldom wins or loses all of it. It pays a part, and the part moves with every new figure.

## Several numbers

PAYS says `several numbers`. Every outcome gets a number, and its token pays that number divided by the sum of all of them. Only when all are 0 or the answer is Invalid does Invalid pay.

So a price is an expected share of the total. Shares are not chances: many outcomes pay something at the end. In the settled markets of this kind on Optimism a median of 39 outcomes did, and the largest share was 0.20 at the median.

**Give the share that you expect: `--own "0=0.375"`.** Average the share over the cases, not the numbers. Ash gets 100 or 300, one as likely as the other, and all others together get 300. Its share is then 100 / 400 = 0.25 or 300 / 600 = 0.50, so 0.375 on average. With the average number, 200 / 500 = 0.40, it would be wrong.

Ash costs 0.24. With `--weight 0.5` your 0.375 and that price are 0.303 together. That is 0.063 more than it costs, and enough.

Your shares add up to at most 1. Give them only for outcomes on which you know something; what you leave out has no view. `--own "0=0.375,rest=0.02"` gives 0.02 to each of the others.

A market that hangs on an outcome of such a market is paid only that outcome's share of its own result: `conditional.md`.
