# The bot in the cloud (GitHub Actions)

The bot runs on GitHub's computers twice a day, so your PC can be off. Each run has two jobs:

1. **research**: Claude reads your markets, forms its own estimate and queues the trades it would make. **This job
   has no wallet key**, so whatever the AI reads or runs, it cannot send anything.
2. **finish**: no AI here. In **budget mode** it sends the queued trades from the bot wallet, within your limits.
   In **approve mode** it opens an issue listing them (GitHub emails you), and you approve them from your computer.

Reports, the queue and the spending record are committed back to your copy of the repository after every run.

**Cost.** GitHub Actions: a private repository on GitHub Free includes 2,000 minutes a month, and a run takes about
10 to 30 minutes for a few markets, so twice a day fits. Claude: your Claude Pro or Max plan through a token, or an
Anthropic API key billed per use.

## 1. Make your own copy

On the repository's GitHub page: **Use this template → Create a new repository**, and choose **Private** (it will
hold your trading record).

## 2. Settings

In your copy: **Settings → Secrets and variables → Actions → Variables → New repository variable**.

| Variable | Example | What it is |
|---|---|---|
| `BOT_MODE` | `approve` | `approve` or `budget` |
| `LIQUIDITY_WALLET` | `0x1234…` | approve: your own wallet's address. budget: the bot wallet's (step 3) |
| `PASS_MARKET_LIST` | `0xabc…,0xdef…` | the markets: addresses or app.seer.pm links, comma-separated |
| `BANKROLL_MAX` | `20` | the most a run may plan with, in sDAI |
| `MAX_TRADE` | `5` | the most one trade may spend |
| `MAX_DAILY` | `10` | budget mode: the most all trades may spend in 24 hours |

Optional: `RPC_URL` (your own Gnosis endpoint), `PASS_TIMEOUT_MIN` (default 40), `PASS_COMMAND` (another AI CLI).

## 3. Secrets

Same page, **Secrets → New repository secret**:

| Secret | How to get it |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | on your computer run `claude setup-token` and paste what it prints (uses your Claude plan) |
| or `ANTHROPIC_API_KEY` | an API key from console.anthropic.com, if you prefer to pay per use |
| `BOT_PRIVATE_KEY` | **budget mode only.** The key of a fresh wallet made just for the bot: run `npm run wallet -- new --for-cloud` in a copy of this repository on your computer (it shows a new address and key once), or add a new account in your browser wallet and export its key. **Never your main wallet's key.** Keep a copy in your password manager: it is how you take the money back. |

Budget mode: put that wallet's address in `LIQUIDITY_WALLET`, then send it a small sDAI budget and about 0.1 xDAI
for gas, on Gnosis.

## 4. Turn it on

**Actions** tab → enable workflows if asked → **Seer bot** → **Run workflow**. The first run shows whether the
settings work; its report lands in `.passes/<time>/report.md` in your repository. (Until `LIQUIDITY_WALLET` and
`PASS_MARKET_LIST` are set, the workflow does nothing on its schedule.) After that it runs by itself at
08:17 and 20:17 UTC (edit the `cron` line in `.github/workflows/seer-bot.yml` to change that).

## Approving trades (approve mode)

When trades wait, an issue named **Seer bot: trades waiting for your approval** lists each one: the market, the
trade, the price, and the bot's reason, with a link to its full report. You approve on your computer, with your
browser wallet. Once:

```powershell
git clone https://github.com/<you>/<your-copy>
cd <your-copy>
npm install
npm run setup -- --mode approve --wallet 0xYOURS --markets "<the same markets>" --schedule no
```

Then whenever an issue says trades are waiting:

```powershell
npm run approve
```

It pulls the bot's latest decisions, asks you yes or no for each, sends the yes ones to your wallet for you to
confirm, and pushes your answers back so the cloud bot knows them. A trade whose market moved more than two points,
or that waited more than 12 hours, is not offered: the next run decides again at the new price.

## Stopping and taking the money back

- Stop: **Actions → Seer bot → ⋯ → Disable workflow**.
- Budget mode: import the bot wallet's key (the copy you kept) into your browser wallet and send the sDAI back, or
  in a local copy with `PRIVATE_KEY` set for one command: `npm run wallet -- withdraw --to <your address> --all`.
  Open positions: `npm run portfolio -- --account <bot wallet>` shows them; they pay out into the wallet when their
  market resolves, or can be exited with `npm run unwind`.

## Why two jobs

The AI reads web pages while it researches, and a web page can contain instructions written to trick an AI. So the
job where the AI works never holds the wallet key, and the job that holds the key runs no AI: it only sends what
the queue holds, and `npm run trade` refuses anything over `MAX_TRADE` or `MAX_DAILY`.
