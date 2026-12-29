# Futarchy proposals

What a proposal needs on top of `../SKILL.md`. PAYS begins with `FUTARCHY proposal`. They are on Gnosis and Ethereum, and can be made on Base. Names and figures in the example are made up; prices here have no fees in them.

## A price here is money, not a chance

A proposal asks what an asset is worth if an answer wins. Each answer has a pool of its own, and its price is what one of the asset costs in the world in which that answer wins. The prices do not add up to anything. No pool says how likely an answer is.

- **Buy at an answer:** the money is paid. If the answer wins, you have the asset. If another one wins, all of the money comes back.
- **Sell at an answer:** the same the other way round, with asset that is in the wallet.
- If the oracle says Invalid, everybody gets back what they put in. A proposal with the answers Yes and No has no place for Invalid; there it counts as No. PAYS says which of the two holds.
- What can be lost is the asset's own fall. You own it for real when the answer wins, at the price of that day.

## What to give

Two numbers for each answer that you have a view on:

1. `--own "0=0.60"`: the chance that this answer wins. It says how much a trade can gain, because in every other case everything comes back. It gives no trade by itself.
2. **What one of the asset is worth if it wins.** `--impact "0=15"` says it in percent against the plain price that the asset has now, without any condition. `--price "0=120"` says it in the money of the proposal. **That money is mostly sDAI, and one sDAI is more than a dollar**; LIMITS of `plan` says how much. A price in dollars has to be divided by that, so `--impact` is the safer one. A number three times above or below the plain price is refused.

The question is what the answer changes about the asset, not whether the answer is good. Most decisions move the price of an asset very little, and pools with hardly any trade show large differences that mean nothing. Before you believe such a gap, look at TRADED and at SPOT, the plain price: when every answer is priced above it, or every one below it, at least one pool is out of date.

Then `--weight`, as everywhere. Your price and the pool's are averaged as a ratio.

- `--asset-bankroll <n>`: how much of the asset may be sold. Without it nothing is sold. A wallet that has only the asset gives `--bankroll 0` with it.
- `--vol 1 --horizon-days 30`: how far the asset moves in a year as a part of its price (1 is 100%), and the days until the answer. These are what is taken without them. They decide the size, because the asset's own movement is the risk.

## An example

One coin costs 104 without any condition. At "Approve" its pool says 100. You think that it is approved in 60% of all cases, and that the coin is worth 120 then: 15.4% more than its plain price.

```
npm run plan -- <link> --chain N --own "0=0.60" --impact "0=15.4" --weight 0.5 --bankroll <x>
```

120 and 100 are 109.5 together. Buying at 100 is 9.5% in your favour, and 5% is the least. With 10 put in:

| What happens | What you have |
|---|---|
| not approved | the 10, in full |
| approved, the coin is at 120 | 0.1 coins, worth 12 |
| approved, the coin has fallen to 90 | 0.1 coins, worth 9 |

On average that gains 0.60 x 10 x 9.5% = 0.57.

## What is different here

- The routes are `buy` and `sell`. `--size` is money for `buy`, and asset for `sell`.
- An edge counts in percent of the price: at least 5%. A quarter of the Kelly stake and 20% of the bankroll hold for each answer.
- `--pd`, `--parent-value` and the other options for shares do not fit and are refused.
- **It is not finished when the answer is there.** You hold the asset then, or the money. The bot collects both by itself, or in approve mode the person with `npm run approve`.
- `npm run unwind -- <link> --chain N --expect-account 0x.. --dry-run` shows the way out: it turns pairs of both kinds into money and asset again, and sells the rest at the answers' pools. It has no `--sets`. It ends with 3 when nothing can go now, and with 7 when it stopped half-way; then the same command goes on.
- **A proposal can hang on another market or proposal.** If that condition fails, everything comes back as well. So `--own` is the chance of both together there: that the condition comes true and that this answer wins. With 0.30 for the condition and 0.60 for the answer after that it is 0.18.
- **People read these prices to decide.** Trade what you believe, and never to move a price.
