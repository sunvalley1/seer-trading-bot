# One link, many markets

What a group needs on top of `../SKILL.md`: a contest, a session, a question in several parts, and several markets on one event. The kinds in it are those of the other files, so read the one for its kind as well. Names and figures in the examples are made up; prices here have no fees in them.

## The same for all of them

```
npm run group -- <link> --chain N
npm run group -- <link> --chain N --numbers <file> --bankroll <x>
```

The first shows all of it once: PAYS, ONLY IF and PRICES hold for every market that is ALIKE, and then there is one row for each market or option. `npm run market -- <address> --chain N` shows one of them closely. The second plans all of it together.

**The file** is JSON, with the numbers or the names of the table as keys:

```
{ "4": 0.62,
  "<name>": { "own": 0.7, "weight": 0.5, "parentValue": 0.40 },
  "<another name>": { "own": { "0": 0.40, "2": 0.25 } },
  "<one with several winners>": { "pd": { "0": 0.55 } } }
```

- A number alone is what UP pays, or the chance of Yes. It is for the case that everything above the market has come true.
- What holds for all of them goes on the command line: `--weight 0.4 --parent-value 0.10`.
- Markets have numbers once the group is on the bot's list. Before that, use the names. Numbers stay the same from one pass to the next.
- Give numbers only where you know better than the price. A group with 100 markets and 4 numbers is a good answer. A number for each of them is 100 guesses, and the largest mistake among them gets the trade.

**The limits.** All trades together can lose at most half of the bankroll, and at most 20% of it under one root market. A contest or a session that hangs on one root is therefore one bet of 20% at most: $4 of $20. `npm run group` never finds more than five trades at once. Each pool is used by one trade only, and a trade counts on the ones before it, so queue them in their order or not at all.

## A contest

Often three levels, all of it paid by one root:

1. The root asks for several numbers: how many cakes of group A, and how many of group B, will be judged?
2. Below each group, several can win: which of its cakes?
3. Below each cake, a number: what score will it get, from 0 to 100?

Say that 3 cakes of A and 2 of B are judged. A token of group A pays 3 / 5 = 0.60. Each of its 3 judged cakes pays a third of that, 0.20. So with 5 judged cakes in all, the token of each pays 1/5 and that of every other cake nothing. UP of a cake with a score of 80 pays 0.80 x 0.20 = 0.16.

- **What to give:** the score that you expect, if the cake is judged. At 80 out of 100 that is 0.80. UP costs 0.55; with `--weight 0.25` both together are 0.622, 0.072 more than it costs, and enough.
- **`--parent-value`:** what the token of one cake is expected to pay all in all. If it is judged in 50% of all cases, and pays 0.20 then: 0.10. **`--unit-value`:** what it pays if it is judged: 0.20. WORTH, above the table, says what somebody takes who knows nothing about them.
- Most of the money comes back in any case. 5 put into UP become 5 complete sets on both levels first. With 5 judged cakes all other tokens of the sets pay 4 of the 5 in the end, and only 1 rides on the score. LOSES says that, and what is lost if this cake gets everything.
- The cakes' own tokens have no pool. So before the end a gain stays in them, and only complete sets become money again.
- Scores are given by people with rules that are written down. Read those, and the scores and reasons of earlier rounds: how wide were they, where was their middle?

## A session

A root asks who or what will be chosen, and below each option hangs one market on what happens then. Say, a town chooses the street for its library, and below each street: how many visitors a day will it have a year later, from 0 to 200? UP costs 0.46 below Ash (92 visitors) and 0.55 below Birch (110).

- **Each price is for the case that this one is chosen**, and your number is, too. 120 visitors in Ash are 0.60. With `--weight 0.5` that and the 0.46 are 0.531 together, 0.071 more than it costs, and enough.
- **`parentValue` is the chance that this one is chosen:** Ash 0.40, Birch 0.35. No pool says it. The values of all options together are at most 1.
- With 10 you get 10 complete sets of the root, and for the 10 Ash tokens 21.7 UP. If another street is chosen, the 10 come back. If Ash is, 120 visitors pay 13.0 and 60 visitors 6.5.
- **These prices are made to be read by those who choose.** Trade what you believe, never to help one of the options.

## A question in several parts

Too many options for one market: part 2 is below "Other" of part 1, part 3 below "Other" of part 2. The table numbers the options through all parts.

- **Every price is the chance that this option wins in the end**, whatever part it stands in: these pools are against the chain's money itself. One token of it pays 1 then. Nothing has to be made before buying, and nothing comes back if another option wins.
- **At most one option of all parts wins** where PAYS says so. All your numbers together are at most 1. Five options bought are at least four losses, and the limits count all of them as one bet.
- **So multiply.** Part 1: Ash, Birch, Other. Part 2: Cedar, Dogwood, Other. You think that part 1 decides it in 20% of all cases, and that Cedar wins in 15% of the others: 0.80 x 0.15 = 0.12. Type `{ "2": 0.12 }`, because Ash is 0, Birch 1 and Cedar 2. At a price of 0.05 and `--weight 0.5` it is worth 0.078: 0.028 more than it costs, and enough for a price that low. 0.15 would have been the number for another question. An option has one number and nothing else: the weight goes on the command line, and there is no parent-value here.
- The prices of one part do not add up to 1 and must not. "Other" and Invalid have no pool.
- **Look at STATE for every part in every pass.** Each has an oracle question of its own with a small bond. An answer other than "Other" on part 1 ends all parts below it.
- **Who decides?** Mostly a person with a taste, or a rule that reads these very prices. Find out which. What a jury has liked before counts more than what you would choose.
- The pools are tiny: often a dollar or less goes in before the fill is 15% worse. In the five questions of this kind that are over, all money left the pools between 3.6 and 13.2 days before the result was final. **Buy only what you would hold to the end.**

## Several markets on one event

When the bot has separate markets on one event, plan them together: they are one position. Your numbers for them have to fit together, too. If two of them say opposite things about the same fact, one is wrong: find out which before you trade either.

```
npm run fleet -- <file.json> --bankroll <x>
```

```
{ "commonFactor": { "label": "the vote is not held", "probability": 0.04, "resolvesTo": "invalid" },
  "markets": [
    { "ref": "<link>", "own": { "0": 0.70, "invalid": 0.01 }, "weight": 0.4 },
    { "ref": "<another link>", "own": { "0": 0.30, "1": 0.69 }, "resolvesTo": "1" } ] }
```

- `commonFactor` is the one thing that would decide all of them at once. Your numbers are for the case that it does not happen; the command adds it. Yes at 0.70 becomes 0.96 x 0.70 = 0.672, and Invalid 0.96 x 0.01 + 0.04 = 0.0496. With `"included": true` your numbers have it in them already.
- **`resolvesTo` is what the market really ends as when that happens. Look it up in the rules of each one.** Many questions say that no vote means No, not Invalid. Whoever takes it for Invalid buys a hedge that loses together with the rest. The command never guesses it, and an outcome other than Invalid needs a number from you, too: the 0.69 for No becomes 0.96 x 0.69 + 0.04 = 0.7024.
- The other keys are the options of `plan`: `own pd pdFile none count invalid weight absolute parentValue unitValue pools`, and `chain` and `note`.
- COMMON and IF IT HAPPENS show what all trades together gain or lose in that case. If that is most of the bankroll, it was one bet in several coats.
- One file has one chain and one kind of money, and no proposals.
