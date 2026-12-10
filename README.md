# Seer trading bot

An AI trading bot for [Seer](https://seer.pm) prediction markets on Gnosis. Twice a day it researches the markets
you pick, writes down its own estimate, compares it with the market price, and proposes a trade only where it sees
an edge, sized against real quotes. Then it does one of two things, your choice:

- **Approve mode.** Every trade waits for you. You see it in plain words, answer yes or no, and confirm it in your
  own browser wallet (Rabby or MetaMask). Nothing moves without you.
- **Budget mode.** You put a small amount in a wallet made only for the bot, and it trades by itself, within limits
  you set per trade and per day.

It runs **on your Windows PC** (Task Scheduler, no window), or **in the cloud** with GitHub Actions, so your PC can
be off ([CLOUD.md](CLOUD.md)).

The research is done by Claude Code (or Codex). The method it follows is
[`skills/seer-trade-market/SKILL.md`](skills/seer-trade-market/SKILL.md): research the question, estimate every
outcome, reconcile with the market, size with quarter-Kelly against real fills, and "no trade" when there is no edge.

> **Real money.** Prediction markets are risky and Seer's pools are thin. Start in approve mode with small limits,
> and only ever give the bot what you are OK losing.

## Start on Windows

You need [Node.js](https://nodejs.org) 20 or newer, [git](https://git-scm.com), and an AI CLI: Claude Code
(`npm install -g @anthropic-ai/claude-code`, then run `claude` once to sign in) or Codex
(`npm install -g @openai/codex`, then `codex login`).

```powershell
git clone https://github.com/sunvalley1/seer-trading-bot
cd seer-trading-bot
npm install
npm run setup
```

`setup` asks six questions (mode, wallet, markets, limits, AI, schedule) and writes `.env`. No key ever goes in it.
In budget mode it also makes the bot wallet and prints its address.

Then try one research run. It sends nothing:

```powershell
npm run pass
npm run queue -- list
```

The report is in `.passes\<time>\report.md`, and the list shows the trades the bot would make. Then:

- **Approve mode:** `npm run approve`, or double-click **Approve Seer trades** on your desktop. A browser tab opens;
  connect your wallet there once. For each trade you see the market, the trade, the price then and now, and the
  bot's reason; answer `y`, `n`, or `q` to stop. A `y` goes to your wallet, where you confirm it.
- **Budget mode:** send the bot wallet a small sDAI budget and about 0.1 xDAI for gas, on Gnosis.
  `npm run wallet -- status` shows what it holds and spent; `npm run wallet -- withdraw --to <your address> --all`
  sends the sDAI back.

With the schedule on, the bot runs at 11:00 and 21:00 (`CYCLE_STARTS`). In budget mode it sends its trades itself;
in approve mode a Windows notification tells you when trades are waiting. Output goes to `.passes\scheduler.log`.
To stop it: `powershell -ExecutionPolicy Bypass -File scripts\schedule.ps1 -Unregister`.

### Or let an AI set it up

Open Claude Code (or Codex) in an empty folder and paste:

```text
Set up the Seer trading bot from https://github.com/sunvalley1/seer-trading-bot for me: clone it, run npm install,
then ask me for my mode (approve or budget), my wallet address if approve, the Seer market links to trade, and my
limits, and run `npm run setup -- --mode ... --wallet ... --markets "..." --bankroll ... --max-trade ... --ai claude
--schedule yes`. Then run `npm run pass` once and show me its report and `npm run queue -- list`. Never run
anything with --yes, npm run approve, or npm run wallet export/withdraw: those are mine.
```

## What each mode protects

|  | Approve mode | Budget mode |
|---|---|---|
| Who signs a trade | you, in your browser wallet | the bot wallet's own key |
| Where that key is | in your wallet, never on disk here | Windows: encrypted for your user, outside this folder. Cloud: a GitHub secret, given only to the job with no AI in it |
| What the AI can do | research and queue proposals | research and queue proposals |
| Limits | `MAX_TRADE` per trade; you see every trade | `MAX_TRADE` per trade and `MAX_DAILY` per 24 hours, enforced where the money leaves |
| What can be lost | what you approve | at most what is in the bot wallet |

In both modes the AI never sends anything: it ends its run by queuing proposals (`npm run queue -- add`). The
queue refuses markets outside your list and sizes above `MAX_TRADE`.

The budget key on Windows is protected by Windows itself (DPAPI): another user or another PC cannot read it, and it
is never in `.env`, this folder or the AI's environment. A program running as you could still decrypt it, which is
why the bot wallet should only ever hold a small budget.

## Commands

| Command | What it does |
|---|---|
| `npm run setup` | the six questions; writes `.env` |
| `npm run whoami` | the bot's mode, wallet, limits and markets (never a key) |
| `npm run pass` | one research run: report plus queued proposals; `--execute` then sends (budget) or notifies (approve) |
| `npm run queue -- list` | what is waiting, and what happened to the last ten |
| `npm run approve` | approve mode: yes or no to each waiting trade, then confirm in your wallet; `--dry-run` simulates |
| `npm run wallet -- new \| status \| withdraw \| export` | budget mode: the bot wallet |
| `npm run portfolio -- --account 0x..` | open positions, marked at what they could really exit at |
| `npm run market -- <link>` | one market: the question, prices, real depth, timetable |
| `npm run plan -- <link> --own <p,..> --weight <w> --bankroll <x>` | the sizing maths for your own estimate |
| `npm run trade -- <link> ... --expect-account 0x.. --dry-run` | quote and simulate one trade, sending nothing |
| `npm run unwind -- <link> --expect-account 0x.. --dry-run` | quote the exit from a position |
| `npm run verify-dex -- --chain 100` | re-check every router and pool address against the chain |

`<link>` is an app.seer.pm market link, a market address, or a Seer slug.

## How trades are sent safely

`npm run trade` (the only command that spends) refuses to run when the wallet is not the expected one, when it is on
the wrong network, when it already holds this market (unless the addition was sized as one), when the market has no
liquidity or is already resolved, or, in budget mode, when the trade would pass `MAX_TRADE` or `MAX_DAILY`. It
simulates every transaction in order before sending the first, and re-quotes at send time.

A queued trade is not sent if its market moved more than two points since the bot decided, or if it is older than
its limit (2.5 hours unattended, 12 hours in approve mode): the next run decides again at the new price.

## Routes

Every outcome trades in its own thin pool, so there is no single "price", only a fill for a given size. The bot
prices three ways to take a position and picks the cheapest: **direct** (buy the outcome), **split** (mint a
complete set and sell the outcomes you do not want), and **fade** (mint a set and sell only the outcome you think
is overpriced, a short).

## Files

`.env` your settings · `.passes/` every run's prompt, report and record · `.queue/` the waiting, done and spending
records · `.trade-logs/` the full output of every send. All of them stay on your PC (git-ignored); the cloud
workflow commits its reports and queue to your private copy on purpose.
