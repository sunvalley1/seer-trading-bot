# The bot on GitHub

The bot can work on GitHub's computers, so yours can be off. Twice a day its AI agents read about your markets and decide.
Then each one trades from a wallet of its own, within limits that you can change. You only paste the link of a market once.

**This is real money, and you can lose it.** Send only what you can afford to lose. The first page of the bot says
[what can go wrong](README.md#what-can-go-wrong) and [what it can trade](README.md#what-it-can-trade).

## What you need

- An account on [github.com](https://github.com). The free one is enough.
- A paid Claude plan, for the agents Opus and Fable. Or a paid ChatGPT plan, for Astra and Sol. With both, all four work.
- A computer to set it up: there you make the secret words of the agents' wallets, and sign in to the AI. After that it can stay off.
- The link of a Seer market. Open its page in your browser and copy the address.
- A little money for the agents' wallets, from about $21 for each agent. The bot tells you how much, and where to send it.

## Set it up

### 1. Make your own copy

1. Open [the page of the bot on GitHub](https://github.com/sunvalley1/seer-trading-bot).
2. Press **Use this template**, then **Create a new repository**.
3. Type a name into **Repository name**.
4. Choose **Private**, because your trades will be written down in it.
5. Press the green button at the end of the page, **Create repository**.

### The folder of your copy on your computer

A few commands are typed on your own computer, in a folder with the files of your copy. You need them in step 2, and later to get
your money back. To get that folder:

1. Install [Node.js](https://nodejs.org) and [Git](https://git-scm.com).
2. Open a terminal. On Windows: press the Windows key, type `cmd`, and press Enter.
3. Type these three lines. Your browser shows the names of your account and of your copy in the address of its page on GitHub: put them in
   the place of `<your account>` and `<your copy>`. The first time, Git asks you to sign in to GitHub.
   ```
   git clone https://github.com/<your account>/<your copy>
   cd <your copy>
   npm install
   ```

The last line can take a few minutes. If it ends with `npm error`, look whether the Internet works, and type it again. The next time only
the line with `cd` is needed.

### 2. Give it the secrets

A secret has a name and a value. GitHub gives it to the bot, and never shows it again, not even to you.

1. In your copy, open **Settings**. On the left, click **Secrets and variables**, then **Actions**.
2. Click **New repository secret**.
3. Copy the name into **Name**, paste the value into **Secret**, and click **Add secret**.

Do that for `BOT_WALLETS`, and for one or both of the others:

| Name | What it is | How to get the value |
|---|---|---|
| `BOT_WALLETS` | The 12 secret words of a **new** wallet. The wallets of all agents come from them. | Type `npm run wallet -- new --for-cloud` in [the folder of your copy](#the-folder-of-your-copy-on-your-computer). It makes a new wallet and shows its words once. Or make a new wallet in an app, such as Rabby or MetaMask. Paste the 12 words on one line, with a space between them. |
| `CLAUDE_CODE_OAUTH_TOKEN` | Your Claude plan | Install [Claude Code](https://code.claude.com/docs/en/quickstart) on your computer. Type `claude setup-token` in a terminal and sign in. It shows a long text, often on two lines: all of it is the value. It is good for one year. |
| `CODEX_AUTH_JSON` | Your ChatGPT plan | Type `npm run cloud -- chatgpt` in [the folder of your copy](#the-folder-of-your-copy-on-your-computer) and sign in. It copies a long text for you: that is the value. |

**Keep a copy of the 12 words** where only you can read it, for example in a password manager. With them you get your money back.

**Never use the words of a wallet that you have.** Whoever has the 12 words can take everything in that wallet, and here you give them
to the bot. A second account in a wallet app is no new wallet: it has the same words.

**Paste these values only into the field Secret.** Never into the box of **Run workflow**, an issue, a chat or an e-mail. Nobody who
helps you needs them.

### 3. Start it

1. In your copy, open **Actions**. On the left, click **Seer bot**.
2. On the right, click **Run workflow**. A small window opens.
3. Paste the link of your market into the box, and press the green button **Run workflow**.
4. After some seconds the run stands in the list. Click on it to see its page.

The page says what the bot has found, and what is still missing. The first time that is the money: under **Money is needed** it says how
much, on which network, and to which wallet. Send it from your exchange to each of these wallets. Compare the first and the last
characters of the address before you send.

**When the money has arrived you need to do nothing.** The bot looks again twice a day, at 08:17 and 20:17 UTC, and begins by itself.
GitHub can be some minutes late. If you do not want to wait, press **Run workflow** again and leave the box empty.

### 4. Let GitHub tell you when something is wrong

Open [your notification settings](https://github.com/settings/notifications). Under **System**, open the list next to **Actions**. Choose
**Email** and **Only notify for failed workflows** in it, and press **Save**. Then you get an e-mail when a run fails, and the page of
that run says what to do.

## Afterwards

- **What did it do?** Open **Actions > Seer bot** and click on the newest run. Its page shows for each agent what it did, why, and what
  it has now.
- **What are its bets worth now?** On your computer, go into [the folder of your copy](#the-folder-of-your-copy-on-your-computer) and type
  these two lines, with the name of the agent:
  ```
  git pull
  npm run portfolio -- --agent opus
  ```
  **ALL OF IT CLOSED NOW** is what its bets would bring now, in dollars, too. Its money stands on the page of the newest run, after
  **has now**. Add the two and take off what you sent it, and you see what it has won or lost so far. That is only final in markets
  that are over.
- **Do I have to do something?** When a run has failed, which is shown by a red cross. The page of that run says what to do. If it
  has only GitHub's own words, such as `Process completed with exit code 1`, GitHub or npm had a problem, and the next run tries
  again. When only money is missing, the run does not fail and no e-mail comes. So look at the newest page now and then: what to send
  stands there under **Money is needed**.
- **Another market:** press **Run workflow** again and paste its link.
- **No new trades in a market:** press **Run workflow** and type `remove 1` into the box, with the number that the market has on
  the page of the last run. What the agents hold in it stays theirs, and what it wins is still collected.
- **Stop the bot:** open **Actions > Seer bot**. On the right, press **...** and then **Disable workflow**. A run that is at work just
  then goes on to its end. To stop that one too, open it and press **Cancel workflow**: then no other trade is begun.
- **Start it again:** in the same place, press **Enable workflow**. Then press **Run workflow**, and leave the box empty.
- **Get a newer version of the bot:** on your computer, go into [the folder of your copy](#the-folder-of-your-copy-on-your-computer) and
  type these lines. Your markets, your secrets, your settings and what the agents have done stay as they are.
  ```
  git pull
  git fetch https://github.com/sunvalley1/seer-trading-bot HEAD
  git checkout FETCH_HEAD -- .
  git -c user.name=me -c user.email=me@localhost commit -m "The newest version of the bot"
  git push
  npm install
  ```
  If it says `nothing to commit`, your copy had the newest version already.

### Get your money back

1. Stop the bot, as above. Otherwise it goes on trading with what it still finds.
2. On your computer, go into [the folder of your copy](#the-folder-of-your-copy-on-your-computer) and type these two lines:
   ```
   git pull
   npm run wallet -- withdraw --from-words
   ```
3. It asks for the 12 words and shows what would go back to you. Give the address of your own wallet, and type `SEND`. The money comes
   back as the coin that you sent.

The command uses the words on your computer only, does not show them, and keeps them nowhere.

Money that is still in a market does not come back that way. The command names each such market, and leaves a little in the wallet for
fees. For that money there are two ways:

- **Wait until the market is over.** Start the bot again, and type `remove 1` into the box, once for each market. Then nothing new is
  bought, and what wins is collected. Take that money out in the same way later. For an agent that no longer works in your copy nothing
  is collected, so for its wallet take the other way.
- **Sell it yourself.** Import the 12 words into a wallet app, such as Rabby or MetaMask, and open the page of the market with it. The
  first account of the wallet is Opus, the second Fable, the third Astra, and the fourth Sol. If the app shows fewer accounts, add them
  there.

## Limits and other settings

These are optional. In your copy, open **Settings > Secrets and variables > Actions**, click the tab **Variables** and then **New
repository variable**. Fill in **Name** and **Value**, and click **Add variable**.

| Name | Without it | What it is |
|---|---|---|
| `MAX_TRADE` | 5 | the most dollars that one trade may cost |
| `MAX_DAILY` | 10 | the most dollars that one agent may spend in 24 hours, network fees included |
| `MIN_TRADE` | 0.50 | the least dollars that a new trade puts in |
| `BANKROLL_MAX` | 20 | the most dollars that one agent plans with |
| `AGENTS` | everyone with a sign-in | who works, for example `opus,astra`. Nobody looks after the wallet of one that you leave out |
| `PASS_TIMEOUT_MIN` | 25 | the most minutes that one agent may take for the markets of one network |
| `RPC_URL_100` | a public one | your own way into the Gnosis network, if you have one. The agents can read it, and it stands in the log of every run. So use one that cannot cost you money. The same for others: `RPC_URL_1` (Ethereum), `RPC_URL_10` (Optimism), `RPC_URL_8453` (Base) |

## What it costs

- **The trades.** With the limits above each agent spends at most $10 a day, network fees included, so all four at most $40. In many
  trades the bot puts in more than the trade costs in the end, and gets most of it back a moment later. All of it counts, so what the
  page of a run shows as spent can be much more than the trades have cost. No limit stops an agent from selling, or from collecting what
  it has won, so the fees for that can come on top. On Ethereum the fees are higher than on the other networks. Each copy on GitHub
  counts for itself: if you make a second one, give it 12 new words, or the same wallets can spend twice as much a day.
- **Your AI plan.** The agents use it twice a day, so less of it is left for you. When a plan has reached its limit, its agents skip
  that run. But if your account has usage credits, the agents can go on with those, and credits cost money. Claude and ChatGPT both show
  them under **Settings > Usage**.
- **Or an API key.** In place of a plan you can add a key as a secret: `ANTHROPIC_API_KEY` or `CODEX_API_KEY`. Then every run costs
  money, also one without a trade, and that can be more than the trades. Set a limit for the key first, where you get it.
- **GitHub.** A private copy has about 2,000 free minutes a month. A run takes as long as the slowest agent, a few minutes more, and a
  minute or two for each trade: on one network the agents send one after the other. With `PASS_TIMEOUT_MIN` at 25 the minutes should
  last for the whole month, if your markets are all on one network. With four agents and markets on several networks a run can take two
  or three times as long. When the minutes are used up, the bot rests until the next month. But if your GitHub account has a way to pay,
  GitHub goes on and charges about $0.006 a minute. If you do not want that, open [Billing](https://github.com/settings/billing) in your
  account, then **Budgets and alerts** and **New budget**. Choose **Product-level budget** and **Actions**, type an amount, tick **Stop
  usage when budget limit is reached**, and press **Create budget**.

## If you want to say yes to every trade

The agents then decide, and you send each trade from your own wallet. If you have sent money to theirs before, [take it
out](#get-your-money-back) first, because then nobody looks after it any more. Add two variables instead of the secret `BOT_WALLETS`:

| Name | Value |
|---|---|
| `BOT_MODE` | `approve` |
| `LIQUIDITY_WALLET` | the address of your wallet |

Have in that wallet what the page of the run names: a savings dollar, because Seer's markets are made of it, and a little for fees. In
this mode the bot does not make it for you. [Seer's guide](https://docs.seer.pm/getting-started/deposit-tokens/on-gnosis/deposit-wxdai-or-sdai)
shows how to get it.

When trades wait for you, GitHub writes to you, with the list. To answer, type `npm run approve` in
[the folder of your copy](#the-folder-of-your-copy-on-your-computer). A page opens in your browser: connect your wallet there, and
leave the page open. The command then asks you about each trade. After a yes your wallet asks you to confirm, often more than once for
one trade.

What you have won is not collected by itself. The bot tells you, and `npm run approve` collects it, also while the bot is stopped.

## Who can do what

A run has three parts, and an AI works only in the second one.

1. The first looks after the list of markets and the addresses of the wallets, and renews your ChatGPT sign-in before it runs out.
2. In the second the agents read the web and decide. A web page can try to turn an AI against you. So this part has no key of a
   wallet, and it cannot change anything in your copy. It hands over the trades that it wants and its reports, and nothing else.
   The one secret that an AI has there is the sign-in that it works with.
3. The third takes only trades that are in order: in a market that you gave the bot, within your limits, from the wallet of the
   agent that wants them, and at a price that has hardly moved since. It sends them and writes everything down.

So what can a bad day cost?

- **Money.** New trades stay within your limits, network fees included. Selling and collecting have no limit: the fees for them can
  come on top, and an agent can sell what it holds at a bad price. It is never more than what is in the agents' wallets and in their
  markets. So keep no more there than you could lose.
- **Your AI plan.** A bad web page can make an AI give away its sign-in. Then somebody else can use your plan, with Claude for up to
  a year. If a plan is used up and you do not know why, stop the bot, and ask Claude's or ChatGPT's support to end that sign-in.

What a report says is written by an AI. Never send money, and never type your secret words or a key, because a report tells you to.
Where to send money is on the page of the run itself: under **Money is needed**, or under **Something was won and cannot be collected**
if only the fee for that is missing.
