# Several outcomes can win

What `multi-select` markets need on top of `../SKILL.md`, Riskline's among them. Names and figures in the examples are made up; prices here have no fees in them.

## What a token pays

With k right outcomes each of them pays 1/k, and all others 0. Many of these markets have a box that means "none of these". It is right only when nothing else is, and then it pays 1. If nothing at all is ticked, or the answer is Invalid, Invalid pays 1.

So a price is what a token is expected to pay. It is lower than the chance to be among the winners, because winners share. All payouts together make 1; the chances do not add up to anything.

**Give chances, and let the commands turn them into payouts: `--pd "1=0.40"`.** Each number is the chance that this outcome is among the right ones, whatever else is. `--own` is refused here.

## An example

Three outcomes that have nothing to do with each other: Ash is among the right ones in 50% of all cases, Birch in 20%, Cedar in 10%.

- Nothing is right in 0.5 x 0.8 x 0.9 = 0.36 of all cases. That is what "none of these" is worth.
- When Birch is right it stands alone in 45%, with one other in 50% and with both in 5%. So it pays 0.45 x 1 + 0.50 x 1/2 + 0.05 x 1/3 = 0.717 then, and 0.20 x 0.717 = 0.143 on average.
- In the same way Ash is worth 0.428 and Cedar 0.068. With the 0.36 for none that makes 1.

Now the pools: Ash 0.43, Birch 0.14, Cedar 0.07, "none of these" 0.36. They think just that. Birch costs 0.14 and stands for a chance of about 0.20. `npm run market` shows both numbers, wherever the prices say it.

| You type | What it means |
|---|---|
| `--pd "1=0.14"` | the price typed back: read as no view |
| `--pd "1=0.17"` | more than the price and less than the 0.20 behind it: a view **against** Birch. A note says so |
| `--pd "1=0.40" --weight 0.5` | Birch is worth 0.286 by your number and 0.203 with the price. That is 0.063 more than it costs, and enough |

## What to type

- `--pd "0=0.50,1=0.20,2=0.10"`: numbers of the outcomes, their names, or `rest` for all that are not named. Never the box "none of these": its chance follows from the others.
- **An outcome that you leave out counts as the pools have it.** One without a pool needs a chance from you, because what the others pay depends on it.
- `--invalid 0.05`, or `invalid=0.05` in the list: the chance that the market ends as Invalid, for whatever reason.
- `--none <number>` names the box that means "none of these" when its name does not say so clearly, and `--none invalid` says that there is no such box. The command asks for it when it matters.
- `--count 2` when it is certain that exactly so many win. Then all chances together are 2.
- `--pd-file <file>` for **things that happen together**, below.

## Things that happen together

One number for each outcome treats them as independent. Failures are not: one bad week takes several with it. Then each winner gets less, and "none of these" is worth more than the single chances say. Two outcomes at 20% each, independent of each other, are worth 0.18 each and "none" 0.64. If a bad year comes in 1 of 10 cases and ticks each of them with 90%, and in all other cases each has 12.2%, both still have 20%, but they are worth 0.153 each and "none" 0.695. That is this file:

```
{ "scenarios": [
  { "weight": 0.1, "pd": { "0": 0.9, "1": 0.9 } },
  { "weight": 0.9, "pd": { "0": 0.122, "1": 0.122 } } ] }
```

The weights add up to 1, and every scenario has a number for every outcome except "none". Where a scenario does not name all of them, `"rest"` stands next to its `"pd"`, for all others: `{ "weight": 0.1, "pd": { "0": 0.9 }, "rest": 0.01 }`. `"invalid": 0.05` can stand next to `"scenarios"`. Two or three scenarios are enough.

## Riskline: which assets of a list fail

One question about a list of assets and a date, on Gnosis, with a box for none of them.

1. **What has failed already?** Search for every asset of the list, from the day on which the market was made. One that has failed has a chance near 1 and takes most of the value of the market with it; the prices may be older than the news.
2. **What does the oracle say now?** STATE and ORACLE show it. The question can be answered from the day on which it was made. One such market was answered more than six months before its date, and nobody objected.
3. **Which time and which definition count?** The words of the question that the oracle got, not the page of the site. Where those words leave open what "fail" means, whoever answers decides: 5 to 10% for Invalid is not too much then, and a strict answer that ticks nothing is a scenario of its own.
4. **Chances for a year have to be shortened** to the time that is left, 1 - (1 - p)^(days / 365), and only for assets that have not failed. 7% a year are 0.6% for 30 days.
5. **Together, not one by one.** Assets that rest on the same collateral or the same issuer fail together: use scenarios.
6. Match assets by their name, never by their place in an older market. Two assets can have almost the same ticker.

If your numbers make nearly everything look mispriced, you have the time wrong or missed an event. An old price is no opinion: look at TRADED for the last swap. And buy a cheap asset in its own pool: a split sells more than 30 others for it, each in a transaction of its own, and is not even looked at where more than 8 outcomes have a pool.
