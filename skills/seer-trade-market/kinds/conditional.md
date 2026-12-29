# Markets that hang on other markets

What a market with ONLY IF needs on top of `../SKILL.md`, at any depth. If it is a number, several numbers or has several winners, read the file for that kind as well. Names and figures in the examples are made up; prices here have no fees in them.

## What a token pays

ONLY IF names every condition, the nearest market first, up to the root. If one of them does not come true, every token of this market pays nothing, Invalid too. If all come true, it pays its result as usual, in tokens of the outcome above, and those are worth:

| The market above has | One token of the outcome above pays, when it is right |
|---|---|
| one winner | 1 |
| k winners | 1/k |
| a number, or several numbers | its part or its share, never all or nothing |

So a UP that pays 0.80 under an outcome which itself pays 0.20 brings 0.16 of the root's money.

## Which pools: look at this before you type a number

PRICES says it above each table. A market can have both kinds.

| "These pools are against ..." | A price is | You give |
|---|---|---|
| "**"X" tokens of the market above**" | what the outcome pays **given** that all above comes true | your number for that case: `--own "0=0.70"` |
| "**sDAI itself**" (or the chain's other money) | that, **times** what one X token is worth: the chance of the whole path | the same number for that case, with the worth of X beside it: `--own "0=0.70" --parent-value 0.20`. Or both multiplied: `--own "0=0.14" --absolute` |

`--parent-value` is what one token of the outcome above is expected to pay all in all. Under markets with one winner that is the chance that everything above comes true. Given with a market that has both kinds of pools, it lets the bot look at both; without it only the first kind is used. `plan` asks for it when no pool above says it. All prices of pools against the root's money together are about what the pools think of it. Where every outcome has such a pool, `plan` says so when yours is another number. It is never more than `--unit-value` (below).

## An example with two conditions

- Root: which town gets the fair? Northport, in 40% of all cases.
- Below it: which builder gets the hall, if Northport gets the fair? Alder, in 50% of those cases.
- The market: is the hall ready by June, if Alder builds it? Yes 0.55, No 0.44, against Alder tokens.

One Alder token is worth 0.40 x 0.50 = 0.20. So a Yes that costs 0.55 Alder tokens is worth 0.11 of the root's money, and a pool against that money shows 0.11 and not 0.55. Both prices say the same.

You think: if Alder builds it, it is ready in 70% of all cases. Always with `--weight 0.5`:

| Pools against | You type | With the price | More than it costs |
|---|---|---|---|
| Alder tokens, 0.55 | `--own "0=0.70"` | 0.628 | 0.078: enough |
| the root's money, 0.11 | `--own "0=0.70" --parent-value 0.20`, or `--own "0=0.14" --absolute` | 0.124 | 0.014: too little |
| the root's money, 0.11 | `--own "0=0.70" --absolute` | 0.349 | 0.239, **and all of it is wrong** |
| Alder tokens, 0.55 | `--own "0=0.14"` | 0.308 | the bet on No looks good by 0.242, **and that is wrong, too** |

The last two are the most expensive mistakes on Seer, and nothing stops them. `plan` prints a NOTE when it looks like one of them, and trades by your number all the same: 0.14 could be your honest answer to that question. So stop at such a NOTE, say to yourself in one sentence what your number is the chance of, compare it with the sentence above the table, and read the line NUMBERS of `plan`: it says for what yours were taken.

## Your number is for the world in which the condition came true

Do not start from the chance in general and leave it at that. That Northport gets the fair and Alder the hall tells you something about the world: who is in charge then, how much money there is, how much time is left. Estimate inside that world, and then estimate the conditions on their own, for `--parent-value`.

Invalid counts inside that world, too: the 1 to 3% are for the case that the condition came true.

## Where the money goes

A market of the first kind is paid with tokens of the outcome above, and they come out of complete sets. 5 sDAI on Yes in the example:

1. 5 sDAI make 5 complete sets of the root: 5 tokens of Northport and 5 of every other town.
2. The 5 Northport make 5 complete sets of the market below: 5 Alder and 5 of every other builder.
3. The 5 Alder buy 9.09 Yes at 0.55.

| What happens | What it pays |
|---|---|
| another town, or another builder | Yes pays nothing. The other tokens pay the 5 back |
| both come true, the hall is ready | 9.09, so 4.09 are won |
| both come true, it is not ready | nothing: 5 are lost |

- **MONEY says that all 5 leave the wallet**, and MAX_TRADE and MAX_DAILY count all of it. LOSES says what a wrong Yes costs, and that only if both conditions come true; the limit of 20% counts that.
- **The other tokens are not rubbish and not a bet.** Never sell them to tidy up. They pay when their market is settled, and the bot collects that by itself (in approve mode `npm run approve` does). Only when you leave a bet below that went badly are they most of what is left of your money: `npm run queue -- add-unwind` then takes the market above, too, after the lower one.
- **It takes longer.** The money comes back when the markets above are final, one after the other.
- **A pool against the root's money** is paid directly. Then nothing comes back when a condition fails, and all of the 5 are lost. In return they buy 45 Yes at 0.11.
- **A trade under another outcome of the same market above**, another builder here, can use the tokens that this one leaves, and then takes no new money. MONEY says what is used. Such a trade may put in less than $0.50, and its gain has to be ten times its gas. A token above that is a bet of its own is not touched.
- Everything under one root market shares one limit of 20% of the bankroll, however many markets it is.

## The rest

- **`--unit-value <x>`** is only for markets below a number, several numbers or several winners: what one token of the outcome above pays once everything above has come true, such as 0.20 where 5 outcomes win. Below a number the bot takes the pools' price for it. Where nobody says it, one counts as a whole, every stake becomes far too small, and `plan` says so in NOTE. "A contest" in `groups.md` works both numbers out for a market three levels deep.
- `--pools parent` or `--pools root` chooses one kind where there are both. The QUEUE line has it already.
- **Where several outcomes can win, or as a number**, the same holds: `--pd` or `--own` for the case that the condition came true, and `--parent-value` where the pools are against the root's money. `--absolute` is refused for `--pd`.
- **Dead branches look alive.** When a condition has failed, the pools below it keep their prices and often their money. NEW and STATE say it, and nobody can open a position there. Never argue with that line because the price looks good.
- When somebody has answered the market above and the answer is not final, an unattended bot stays out, unless the answer is the one that this market needs.
- **The way out** goes all the way up: `npm run unwind` sells or merges here, then merges what that gives with the rest of the sets above, until it is the root's money again. The sets above stay as they are where the wallet holds another position that hangs on them, or where the gas is more than they bring; the command says so. `--join` puts them together in any case, `--no-join` never. `npm run redeem` does the same after the end.
