# Seer trading bot

Four AI agents trade for you on [Seer](https://seer.pm), where people bet on how things will turn out. You give the bot the link of
a market, and each agent trades there from a wallet of its own, with a little of your money and within limits that you set.

**This is real money, and you can lose it.** Send only what you can afford to lose. Read [what can go wrong](#what-can-go-wrong)
before you send any.

Twice a day each agent reads about your market and works out how likely each outcome is. It buys only where the price is clearly
wrong. Often it finds nothing worth buying, and says so. Opus and Fable belong to Claude, Astra and Sol to ChatGPT. Each round works
with the newest version of them.

## What you need

- **The link of a Seer market.** Open its page in your browser and copy the address.
- **A PC with Windows 10 or 11** that is on when the agents work. If you have no such PC, or want to turn it off,
  [let the bot run in the cloud](CLOUD.md).
- **A paid Claude plan** for Opus and Fable, **or a paid ChatGPT plan** for Astra and Sol. With both, all four work.
- **About $21 for each agent**, so about $84 for all four, and more on Ethereum, where the fees are higher. You can
  [begin with one](#change-the-limits-the-agents-or-the-times).

## Start it

There are two ways. Both end with the same bot.

### Let Claude Code or Codex do it

Open Claude Code or Codex on your PC and paste this into it. Put the link of your market in the place of `<link>`.
You have neither? Then take the other way: its steps install them.

```text
Set up the Seer trading bot on this Windows PC for me, and start it.

1. If the command node or git is missing, install it:
   winget install OpenJS.NodeJS.24
   winget install Git.Git
2. In my user folder, run: git clone https://github.com/sunvalley1/seer-trading-bot
   If the folder is there already, run npm stop and then git pull in it instead.
3. In the folder seer-trading-bot, run: npm install
4. In the same folder, run: npm start -- --market "<link>"
5. If it says that an agent is off, do what that line says. Ask me first whether I have the
   plan for it. Where a program wants a sign-in, I do it myself in the browser.
6. Tell me what it printed: the address of each wallet, what to send to it and on which
   network, which agents are off, and how to stop the bot.

Run these commands outside a sandbox: the bot keeps its keys and its schedule in my own
Windows account. Ask me where you need my permission for that.
Trade only this market, and do not suggest another one. If the link does not work, ask me
for the right one.
These are for me alone, so never run them: npm run approve, npm run wallet with anything
after it, and any command with --yes.
Never ask me for a key or for secret words.
```

It may ask for your permission on the way. When it is done, go on with [send the money](#send-the-money).

### Or type it yourself

1. Open the Command Prompt: press the Windows key, type `cmd`, and press Enter. Paste the next lines into it, one after the other.
   PowerShell looks much the same, but on many PCs it refuses some of them.
2. Install Node.js, which runs the bot. If it asks whether you agree, type `y`. If Windows asks for your permission, click Yes.
   ```
   winget install OpenJS.NodeJS.24
   ```
3. Install Git, which fetches the bot. If your PC does not know `winget`, get both programs from
   [nodejs.org](https://nodejs.org) and [git-scm.com](https://git-scm.com) instead.
   ```
   winget install Git.Git
   ```
4. Close the window and open a new one, as in step 1. Only a new one knows the two programs. If a line with `npm notice` offers you a
   newer npm later, you do not need it.
5. With a Claude plan, install Claude Code. The Claude app alone is not enough.
   ```
   npm install -g @anthropic-ai/claude-code@latest
   ```
6. Sign in to it. Your browser opens for that.
   ```
   claude auth login
   ```
7. With a ChatGPT plan, install Codex.
   ```
   npm install -g @openai/codex@latest
   ```
8. Sign in to it. Your browser opens again.
   ```
   codex login
   ```
9. Fetch the bot.
   ```
   git clone https://github.com/sunvalley1/seer-trading-bot
   ```
10. Go into its folder.
    ```
    cd seer-trading-bot
    ```
11. Fetch the parts it is made of. This can take a few minutes. If it ends with `npm error`, look whether the Internet works, and
    type it again.
    ```
    npm install
    ```
12. Start it. It asks for one thing, the link of your market.
    ```
    npm start
    ```

You then see something like this, with your market and your wallets in it. It can take a minute or two:

```text
Looking up the link. One that stands for many markets can take half a minute ...
  ok   "The question of your market"   Gnosis, yes/no

Agents   Opus, Fable (Claude Code) and Astra, Sol (Codex)
         making 4 wallets, a moment ...
Wallets  each agent has its own, made just now; the keys are encrypted on this PC
         Opus    0x...
         Fable   0x...
         Astra   0x...
         Sol     0x...
         If this PC breaks, the keys are gone. To keep a copy: npm run wallet -- export
Limits   each agent: $5 a trade, $10 a day with network fees, and it plans with at most $20     (change: npm run setup)
Running  every day at 11:00 and 21:00, while this PC is on and you are signed in to Windows
Money    looking at the wallets on Gnosis, a moment ...

To start trading, send each wallet 21 xDAI on Gnosis (20 to trade with and 1 for fees).
Send only what you can afford to lose. Trading starts by itself within half an hour after the money arrives.
Stop: npm stop      See what they do: npm run status
```

If an agent is off, the line says why and what to type. After that, type `npm start` again. With only one of the two plans, two
agents stay off, and that is fine.

## Send the money

A wallet is an account for money on a blockchain network. Its address begins with `0x`. The bot has shown you the address of each
agent's wallet, and what to send there. That depends on the network of your market:

| Your market is on | Send to each agent's wallet | For all four together |
|---|---|---|
| Gnosis | 21 xDAI (20 to trade with and 1 for fees) | 84 xDAI |
| Optimism | 20 USDC, and 0.001 ETH for fees | 80 USDC and 0.004 ETH |
| Base | 20 USDC, and 0.001 ETH for fees | 80 USDC and 0.004 ETH |
| Ethereum | 20 DAI, and 0.01 ETH for fees | 80 DAI and 0.04 ETH |

One xDAI, USDC or DAI is worth about a dollar. The fees go to the network, which takes a little for every transaction. On Ethereum
they can be higher than here. If the bot names other amounts than this table, the bot is right.

On your exchange, do this for each wallet and each coin:

1. Choose to withdraw the coin.
2. Choose the network that the bot has named. The same coin on another network is of no use to the bot.
3. Paste the address of the wallet, and compare its first and last characters with those in the window of the bot.

Not every exchange sends xDAI on Gnosis. [Seer's guide](https://docs.seer.pm/getting-started/deposit-tokens/on-gnosis/deposit-xdai)
shows other ways to get it.

Is the money in the wrong place? If it is on another of these four networks, it is not lost: `npm run wallet` finds it, and
`npm run wallet -- withdraw` sends it back to you. If the wallet needs a little money there for the fee, that command says so.

**Trading starts by itself within half an hour after the money arrives.** You do not have to type anything. One agent works at a
time, and each needs about 10 to 30 minutes. After that the agents work every day at 11:00 and 21:00. The PC has to be on, and you have
to be signed in to Windows; the screen may be locked. If the PC sleeps, Windows usually wakes it. If it was off, the agents catch up when it
is on again.

## Look, change and stop

Open the Command Prompt, type `cd seer-trading-bot` to go into the folder of the bot, and then:

| What you want | What you type |
|---|---|
| See what the agents do, what they have, and what they still need | `npm run status` |
| Add a market | `npm start`, and paste its link |
| See your markets | `npm run markets` |
| End new trades in the first market of that list | `npm run markets -- remove 1` |
| Change the limits, the agents or the times | `npm run setup` |
| See what is in the wallets | `npm run wallet` |
| Get your money back | `npm run wallet -- withdraw` |
| Keep a copy of the keys | `npm run wallet -- export` |
| Stop the bot | `npm stop` |
| Start it again | `npm start`, and press Enter |
| Get the newest version of the bot | `npm stop`, then `git pull`, then `npm install`, then `npm start` |

### See what the agents did

`npm run status` names a report for each agent. It is a text file that says in plain words what the agent found out, what it bought or
did not buy, and why. To read it, type `notepad`, a space, and what stands behind `its report:`.

The money in a wallet can show up as sDAI or sUSDS. That is a savings dollar: Seer's markets are made of it. The bot makes it out of
the coin that you sent, and changes it back when you take your money out.

When something needs you, Windows shows a notification, for example when Claude or ChatGPT wants you to sign in again. `npm run status`
says what to do then.

### Change the limits, the agents or the times

`npm run setup` asks one question after the other, and Enter keeps what is there. The first question is who says yes to a trade:
`budget` is what you have now, and `approve` is explained [below](#say-yes-to-every-trade-yourself). You can also name only what you
want to change:

```
npm run setup -- --agents opus
npm run setup -- --times 09:00,18:00
npm run setup -- --bankroll 50 --max-trade 10 --max-daily 30
```

With the first of these lines only Opus works. What the other agents hold stays in their wallets, and nobody looks after it any more.
`npm run wallet` shows it. The last line lets each agent plan with $50. Then send it more money, too.

At first each agent spends at most $5 on one trade and at most $10 in 24 hours, network fees included. It plans with at most $20, and
puts at most a fifth of that into one market. An agent never waits for a limit when it sells or collects what it has won.
In many trades the bot puts in more than the trade costs in the end, and gets most of it back a moment later. All of it counts for these
limits, so what `npm run status` shows as spent can be much more than the trades have cost.

### Take a market away

After `npm run markets -- remove 1` the agents buy nothing more in it. What they hold there stays theirs, and what wins is collected
when the market is settled, which means that its answer is final. While they trade another market on the same network, they may also
sell it before that. If you want to sell it now, see [get your money back](#get-your-money-back).

### Get your money back

1. Type `npm stop`, so that nothing is traded while you do this.
2. Type `npm run wallet -- withdraw`. It shows what would go back to you, and what is still in a market.
3. Is something still in a market? That money comes back when the market is settled, or when you sell. To sell now, press Enter without
   an address. Copy the line that the bot has shown for that market, paste it, and press Enter. After that, do step 2 again. If it still
   names the market, nobody buys the rest just now, and that waits until the market is settled. Keep to this order, because selling needs
   a little of the fee money.
4. When it asks where the money should go, give the address of your own wallet, from an app such as Rabby or MetaMask. The address of an
   exchange is right only if the exchange takes that coin on that network. What it does not take is lost.
5. Type `SEND`. The money comes back as the coin that you sent.

### Stop

After `npm stop` no new trade begins, and the bot no longer runs by itself. The wallets and what the agents hold stay as they are.
What wins while the bot is stopped is collected when you start it again. To have it before that, type
`npm run queue -- redeem --yes --agent opus`, with the name of the agent, or `npm run approve` if you say yes to every trade yourself.

The bot also stops itself when its limits, its list of markets or its own program have changed while an agent was at work, and you did not
change them with an `npm` command. Then the agent may have done it, and nothing that it decided is sent. `npm run status` says what has
changed and how to go on. When the agent was cut off, by `npm stop` or because the power went off, the bot finds this out before it goes
on. A small program of its own that an agent leaves beside the bot's is no such change.

If the power goes off or a window is closed in the middle of a trade, you do not have to do anything. The next run finds out what went
through, and `npm run status` tells you. If only a part of a trade went through, it also shows the line that turns what the agent holds in
that market back into money.

## Say yes to every trade yourself

The agents then only propose. Nothing is sent before you have said yes to it, and the money comes from your own wallet.

1. You need a wallet in your browser, such as Rabby or MetaMask. Start the bot like this:
   ```
   npm start -- --mode approve
   ```
   It asks for the link of your market and for the address of that wallet. If the bot runs already, type `npm run setup` instead and
   choose `approve`.
2. Have in that wallet what the bot names: a savings dollar, because Seer's markets are made of it, and a little for fees. On Gnosis
   that is for example 16 sDAI and 1 xDAI. On Ethereum it is sDAI, too, and on Optimism and Base sUSDS. In this mode the bot does not
   make it for you. [Seer's guide](https://docs.seer.pm/getting-started/deposit-tokens/on-gnosis/deposit-wxdai-or-sdai) shows how to
   get it.
3. When a trade waits for you, Windows tells you. Double-click **Approve Seer trades** on your desktop, or type `npm run approve`. A
   page opens in your browser: connect your wallet there, and leave the page open.
4. The window of the bot then shows the market, the trade, the price then and now, and the reason. Type `y` for yes, `n` for no, or
   `q` to stop.
5. After a yes your wallet asks you to confirm, often more than once for one trade: first a permission, then the trade.

What you have won is not collected by itself. The bot tells you, and `npm run approve` collects it, also while the bot is stopped.

In this mode one agent works, unless you name more: `npm run setup -- --agents opus,sol`. A trade is no longer offered when it is
older than 12 hours, or when its price has moved by more than 2 points out of 100. The agent then decides again in its next round.

## Let it run in the cloud

The bot can also work on GitHub's computers, twice a day, while your PC is off. You need a free GitHub account, and a computer once to
set it up. [CLOUD.md](CLOUD.md) shows every step. Use one or the other for a market, not both: they do not know of each other.

## What it can trade

Every kind of market that Seer has, on Gnosis, Optimism, Base and Ethereum. Paste the address of its page:

| The page is on | The bot trades |
|---|---|
| app.seer.pm | that market. The answer can be yes or no, a winner, several winners, a number, or several numbers. The market can also depend on another one. If nobody trades in it, but in markets that depend on it, the bot takes those |
| futarchy.seer.pm, futarchy.fi | that proposal. People bet there on what something will be worth if the proposal is accepted, and if it is not |
| risk.seer.pm | the market of that page, and the one that takes its place later |
| deep.seer.pm | all markets of that contest, also those that are added later. If the bot says that it does not know the contest yet, open its markets on app.seer.pm and paste their links |
| opportunity.seer.pm | all parts of that question |
| foresight.kleros.io | all markets of that session |
| seer-lab.netlify.app | the same, if the session uses real money |

A link can stand for many markets. The bot then says how many it has found, and trades all of them within the same limits.

## What it does not trade, and why

- **A market in which nobody buys or sells.** Most markets on Seer have no money in them, so there is nobody to trade with. The bot
  then says `No new trades in it now` and why, and asks for no money yet. Give it another market, or look at `npm run status` later: it
  says when this one can be traded.
- **A market that is over**, or that can never pay anything any more because what it depends on did not happen.
- **A market whose answer is doubtful**: it is in dispute, an answer was given too early, Seer's community has turned the market down,
  or it can be answered only in more than three years. If you say yes to every trade yourself, you can decide this for each market.
- **A market with a mistake in it**, such as two outcomes with the same name or a range that makes no sense.
- **A market that Seer did not make.** Anybody can build one that looks like it. The same holds for test markets and play money.
- **A market in Circles money**, because that has no price in dollars. If you say yes to every trade yourself, the bot proposes trades
  there, too.
- **A proposal in USDT on Ethereum**, because Seer's own program for proposals does not work with that coin.
- **Pages with a list of markets.** Open one of them and paste its link.
- **Other sites and other networks.**

## What can go wrong

By trading you can lose what is in the agents' wallets and in their markets, and no more than that. If you say yes to every trade
yourself, you can lose what you say yes to. This is how it can happen:

- **The agents are wrong.** An outcome that does not happen pays nothing. Nobody can promise you that these agents earn money.
- **You want out early.** There is little money in most of these markets, so selling before the end can cost a good part of the price.
- **It takes long, or ends differently.** The money is in the market until its answer is final, which can take months. People give that
  answer by the exact words of the question, and it can surprise you. If a question has no clear answer, it can end as invalid.
- **You lose the keys.** Each wallet has a key, and only the key moves its money. The keys are encrypted for your Windows account on
  this PC. If the PC breaks or somebody resets your Windows password, they are gone. Type `npm run wallet -- export`, then `SHOW`, and
  keep a copy where only you can read it.
- **A web page tricks an agent.** On your PC the agents can run commands without asking you. They are told to use only those of this
  bot, and they are never given a key. But they read the web, and a page can try to talk them into something else. Windows does not
  keep them away from your files, or from the keys of the agents' wallets. So keep only a little in those wallets, and do not use a PC
  with secrets on it. If the settings, the list of markets or the program of the bot were changed, and not by one of its own commands,
  `npm start` or Windows tells you, and if an agent was at work just then, the bot has [stopped itself](#stop). If the bot goes on, and
  the change was not yours, type `npm stop`. After a `git pull` it was yours. In the cloud the agents work apart from the keys.
- **The bot has a mistake.** It is new. Its trades were tried on copies of the four networks, with money that is not real. Begin with
  little.
- **Something else fails**: Seer, a network, or a coin that should be worth a dollar.
- **Your AI plan gets used up.** The agents work twice a day, so less of the plan is left for you. If your account has usage credits, the
  agents can go on with those when the plan is used up, and that costs money.

Not every country allows trading like this. Find out whether yours does before you begin.

Nobody who helps you needs a key or the secret words of a wallet. Never type them into a chat, a form or an e-mail.

## For programmers

TypeScript on Node.js 20 or newer (tried with 24), without a build step. [`src/agents.ts`](src/agents.ts) says how each agent is
started, [`PASS.md`](PASS.md) what it is told, and [`skills/seer-trade-market/SKILL.md`](skills/seer-trade-market/SKILL.md) how it
trades. An assistant that works in this folder begins with [`AGENTS.md`](AGENTS.md).

**A round.** The Windows task runs `npm run cycle`. For each agent and each network it starts one AI (`npm run pass`), which researches,
calls the commands below, and ends by putting its trades into a queue. It never sends anything. A second program without an AI
(`npm run queue -- execute`) checks each trade again and sends it from the agent's wallet. In approve mode `npm run approve` takes its
place.

| Command | What it does |
|---|---|
| `npm run market -- <link>` | one market: the question, its state, the prices, and what can be bought or sold for how much |
| `npm run group -- <link> [--numbers <file> --bankroll <x>]` | a contest, a question in several parts or a session: all its markets in one table; with your numbers, the few trades of all of them that are worth it together |
| `npm run scan -- "<words>" [--all]` | the markets about something that can be traded |
| `npm run odds -- "<words>"` | what other prediction sites say about it |
| `npm run plan -- <link> --chain <id>` | what numbers this market needs from you. With them, `--weight` and `--bankroll`: the trades that are worth it, and their size |
| `npm run fleet -- <file>` | the same for several markets about one event |
| `npm run trade -- <link> --chain <id> --outcome <n> --route <direct, split or fade> --size <x> --expect-account <address> --dry-run` | one trade, quoted and simulated. With `--yes` in place of `--dry-run` it is sent |
| `npm run unwind -- <link> --chain <id> --expect-account <address> --dry-run` | the best way out of a market, simulated in the same way |
| `npm run redeem -- <link> --chain <id> --expect-account <address> --dry-run` | collects what a settled market pays |
| `npm run portfolio -- [--agent <name>] [--chain <id>]` | what is held, at the price it would really bring |
| `npm run queue -- list` | what waits, and what became of the last trades |
| `npm run queue -- check` | what became of a trade whose end nobody saw |
| `npm run unstick -- --chain <id> --expect-account <address> --dry-run` | a transaction that the network does not take |
| `npm run whoami` | the mode, the wallet, the limits and the markets, never a key |
| `npm run verify-dex -- --chain <id>` | compares every contract address that is used with the chain |

`<link>` can also be the address of a market or its name on Seer. `<id>` is 100 for Gnosis, 10 for Optimism, 8453 for Base, 1 for
Ethereum. `--agent opus` makes a command work for that agent.

**Before a trade is sent** the bot checks the wallet, the network, the state of the market and the limits, asks for the price once more,
and simulates every step. It sends nothing if the network would refuse a step, or if the trade is not worth it at the new price. For
that it needs the numbers behind the trade, and `npm run plan` prints every trade with them; without them it looks only at the price,
the fees and the limits. A trade that had to wait, for your yes, for a later round or in the cloud, is not sent either if a price has
moved by more than 2 points out of 100 since it was decided. The limits are counted where the money leaves, so they hold for every
command. `npm run trade` ends with exit code 3 when the trade was refused and nothing was sent, and with 7 when it did not get to its
end.

**While it is sent** the network fee can rise. The bot then offers at most four times what it offered first, or a few cents where that is
more. If that is still too little after a quarter of an hour, the trade stops, and `npm run status` shows what is done and what is not.

**Where things are.** `.env` has your settings ([`.env.example`](.env.example) explains each), `markets.json` your markets. Each agent has
a folder in `agents/` with its wallet's address, its reports and its queue. The keys are outside, in `%USERPROFILE%\.seer-bot`. None of
this is in git; only the workflow in the cloud saves its records in your private copy.

**Tests.** `npm run typecheck` and `npm test` need no network and no money. `npm test` needs Node.js 22 or newer and takes about an hour.
Let it run in the background, and in a second clone: in the folder of a bot that is set up some tests read its `.env` and
`markets.json`, and fail. This is quicker, with Node.js 22.15 or newer: `node --import ./tests/fast.mjs --test tests/*.test.ts`.
`npm run test:live` reads the four networks, and plays whole trades on a copy of a network (`tests/live/chain`) with money that is not
real. All of it takes many hours, so name the file that you need: `node node_modules/tsx/dist/cli.mjs --test tests/live/exchange.live.ts`.
