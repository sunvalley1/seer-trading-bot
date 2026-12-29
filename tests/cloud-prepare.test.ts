/**
 * What the first job of a run on GitHub tells a person who has something to do before the bot can go on. Only this job runs here,
 * on the stand-in for GitHub (fake-github.ts); the whole runs are in tests/cloud.test.ts and tests/cloud-asking.test.ts.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { generatePrivateKey } from "viem/accounts";
import { accountsOf, newWords } from "../src/cloud-wallets.js";
import { NOTHING_SETTLED } from "./code-copy.js";
import { fakeGitHub, type Start } from "./fake-github.js";
import { addr, fakeRpc } from "./fake-rpc.js";
import { inParts } from "./parts.js";

const test = inParts(2);
const [RAIN, YOURS] = [addr(0xb1), addr(0xc1)];
const LINK = "https://app.seer.pm/markets/100/rain", SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701";
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } });
rpc.pools(false);
rpc.market(100, RAIN, { marketName: "Will it rain?" });
const gh = await fakeGitHub({ claude: { version: "999.0.0" }, codex: { version: "999.0.0" } }, rpc.env, (root) => {
  writeFileSync(path.join(root, "src", "redeem-sweep.ts"), NOTHING_SETTLED);
  // the second half is about a copy that has its market already
  if (process.env.PART === "2") writeFileSync(path.join(root, "markets.json"), JSON.stringify({ markets: [{ ref: LINK, chain: 100, address: RAIN, kind: "market", site: "app", name: "Will it rain?", active: true, addedAt: new Date().toISOString() }] }));
});
gh.links.means(LINK, [{ chainId: 100, address: RAIN, kind: "market", site: "app", name: "Will it rain?", link: LINK } as never]);
test.after(async () => {
  await gh.close();
  await rpc.close();
});

const CLAUDE = { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-a-made-up-token" };
const vars = { BOT_MODE: "approve", LIQUIDITY_WALLET: YOURS };
/** Somebody presses the button. The steps that look after the wallets and the ChatGPT sign-in are left out, unless `just` is given as undefined. */
const press = async (start: Partial<Start> = {}) => {
  const r = await gh.run({ event: "workflow_dispatch", secrets: CLAUDE, vars, just: "The markets, and who can trade now", ...start });
  return { ...r, said: r.flags.map((f) => f.kind + ": " + f.text), goes: r.jobs.finish.result !== "skipped" };
};
const commits = () => gh.commits().length;

test("what a person is told when the first job cannot go on", { timeout: 3_600_000 }, async (t) => {
  await t.test("another branch: nothing is done there, because the record is on the main one", async () => {
    gh.is({ default_branch: "trunk" });
    const r = await press({ market: LINK });
    gh.is({});
    assert.deepEqual([r.conclusion, r.said, commits()], ["failure", ["error: Choose the branch trunk when you press Run workflow."], 1], r.log);
    assert.match(r.page, /This was run on the branch `main`\. The bot keeps its record on `trunk`/);
  });

  await t.test("the secret of a wallet in the box: it is not read, and the person learns that it is no secret any more", async () => {
    for (const secret of [generatePrivateKey(), newWords()]) {
      const r = await press({ market: secret });
      assert.deepEqual([r.conclusion, r.said, commits()], ["failure", ["error: What was pasted into the box looks like the secret of a wallet."], 1], r.log);
      assert.match(r.page, /move everything out of that wallet now\.\n\nDo not give that wallet to the bot either\. Make a new one, and put its 12 words into the secret `BOT_WALLETS`: \[the secrets are here\]\(\S+\/settings\/secrets\/actions\)\. Then press \[Run workflow\]/);
      assert.ok(!(r.log + r.page).includes(secret));
    }
  });

  await t.test("the sign-in of the AI, still in the clipboard from the step before: nobody is asked for a market that is called so", async () => {
    const r = await press({ market: CLAUDE.CLAUDE_CODE_OAUTH_TOKEN });
    assert.deepEqual([r.conclusion, r.said, commits()], ["failure", ["error: What was pasted into the box looks like the sign-in of an AI."], 1], r.log);
    assert.match(r.page, /A sign-in goes into a secret: \[the secrets are here\]\(https:\/\/github\.com\/somebody\/seer-bot\/settings\/secrets\/actions\)\. Then press \[Run workflow\]/);
    assert.ok(!r.page.includes(CLAUDE.CLAUDE_CODE_OAUTH_TOKEN));
  });

  await t.test("something else than a link: that is said, with what is still missing", async () => {
    const r = await press({ market: " , ,\n::error::x" });
    assert.equal(r.conclusion, "failure");
    assert.match(r.page, /### This could not be done\n\n- /);
    assert.match(r.page, /1\. \*\*A market\.\*\* Paste a Seer market link into the box/);
    const bare = await press({ market: "remove" });
    assert.match(bare.page, /### This could not be done\n\n- To take a market off the list, put its number behind the word, for example `remove 1`\. Each market has its number in the list on this page\.\n/, "it is no market that is called so");
    // the sentences of src/market-ref.ts for whoever names the wrong network, or none: a command knows --chain, and the box does not
    for (const [says, page] of [
      ["There is no market at " + RAIN + " on Optimism. There is one on Gnosis: if you mean that one, paste its link or use --chain 100 for Gnosis.", "There is one on Gnosis: if you mean that one, paste its link."],
      ["Seer has a market called \"rain\" on Gnosis and Base. Paste the link of the one you mean, or add --chain 100 for Gnosis or --chain 8453 for Base.", "Paste the link of the one you mean."],
      ["Could not read Base just now, and the same address can be a different market there. Paste the market's link, or add --chain with its chain, or try again in a few minutes.", "Paste the market's link, or try again in a few minutes."],
    ]) {
      gh.links.fails(RAIN, says);
      const other = await press({ market: RAIN });
      assert.ok(other.page.includes(page + "`\n") && !other.page.includes("--chain"), other.page);
    }
    assert.ok(!r.said.some((l) => l.endsWith(": x")), r.said.join("\n"));
  });

  await t.test("a wallet, a limit or an agent that cannot be read: where it is changed, and the market is kept", async () => {
    const r = await press({ market: LINK, vars: { BOT_MODE: "approve", LIQUIDITY_WALLET: "0x123", MAX_TRADE: "five", AGENTS: "opus, astrra" }, just: undefined });
    assert.deepEqual([r.conclusion, r.said], ["failure", ["error: 3 things are missing before the bot can start. This page says how to get them."]], r.page);
    assert.match(r.page, /1\. \*\*The agents\.\*\* There is no agent called "astrra"\. Use one of: opus, fable, astra, sol\. It is in the variable `AGENTS`: \[change it here\]/);
    assert.match(r.page, /2\. \*\*Your wallet\.\*\* .* It is in the variable `LIQUIDITY_WALLET`: \[change it here\]\(https:\/\/github\.com\/somebody\/seer-bot\/settings\/variables\/actions\)/);
    assert.match(r.page, /3\. \*\*The limits\.\*\* `MAX_TRADE` has to be a number of dollars above 0: \[change it here\]/);
    assert.match(r.page, /leave the box empty/);
    assert.equal(JSON.parse(gh.read("markets.json")!).markets.length, 1);
    const none = await press({ vars: { BOT_MODE: "approve" } });
    assert.match(none.page, /1\. \*\*Your wallet\.\*\* .* Put the address of that wallet into the variable `LIQUIDITY_WALLET`: \[add it here\]\(\S+\/settings\/variables\/actions\/new\)/);
  });

  await t.test("the AI is signed in and there are no wallets yet: they are what is missing, and nothing is said about a PC", async () => {
    const r = await press({ market: LINK, vars: {}, just: undefined });
    assert.deepEqual([r.conclusion, r.said, r.goes], ["failure", ["error: One thing is missing before the bot can start. This page says how to get it."], false], r.page);
    assert.match(r.page, /### The bot cannot start yet\n\n1\. \*\*The wallets of the agents\.\*\* They come from the 12 secret words of a new wallet\./);
    assert.ok(!/this PC|npm install|npm start/.test(r.page), r.page);
    // whoever has only used GitHub's pages has no folder yet
    assert.ok(r.page.includes("[the folder of your copy](https://github.com/somebody/seer-bot/blob/main/CLOUD.md#the-folder-of-your-copy-on-your-computer)"), r.page);
    assert.match(gh.read("CLOUD.md")!, /^### The folder of your copy on your computer\r?$/m, "where that link leads");
  });

  await t.test("GitHub does not take the list of markets: nothing goes on without a record", async () => {
    const before = commits();
    gh.refuses("GH006: Protected branch update failed for refs/heads/main.", "markets and wallets");
    const r = await press();
    gh.refuses();
    assert.deepEqual([r.conclusion, r.said, r.goes, commits()], ["failure", ["error: GitHub did not let the bot save its record in this copy."], false, before], r.log);
    assert.match(r.page, /GitHub said: `GH006: Protected branch update failed for refs\/heads\/main\.`/);
  });

  await t.test("secrets among the variables, where nothing is hidden: which, and where they belong", async () => {
    const words = newWords(), wrong = { BOT_WALLETS: words, CLAUDE_CODE_OAUTH_TOKEN: CLAUDE.CLAUDE_CODE_OAUTH_TOKEN };
    const r = await press({ secrets: {}, vars: wrong, just: undefined });
    assert.deepEqual([r.conclusion, r.said, r.goes], ["failure", ["error: BOT_WALLETS and CLAUDE_CODE_OAUTH_TOKEN stand among the variables, where nothing is hidden. This page says what to do.", "error: 2 things are missing before the bot can start. This page says how to get them."], false], r.page);
    assert.match(r.page, /^### A secret stands in the wrong place\n\n`BOT_WALLETS` and `CLAUDE_CODE_OAUTH_TOKEN` stand among the variables of this copy, .* Delete them there: \[the variables are here\]\(\S+\/settings\/variables\/actions\)\. Then add them to the secrets: \[add them here\]\(\S+\/settings\/secrets\/actions\/new\)\.$/m);
    assert.ok(!(r.log + r.page).includes(words) && !(r.log + r.page).includes(wrong.CLAUDE_CODE_OAUTH_TOKEN), "their names are enough");
    const one = await press({ vars: { ...vars, CODEX_API_KEY: "sk-proj-made-up" } });
    assert.match(one.page, /\n`CODEX_API_KEY` stands among the variables of this copy, and nothing is hidden there\. Delete it there/);
  });
});

test("what a person is told when it goes on, or when something of it is no longer as it was", { timeout: 3_600_000 }, async (t) => {
  await t.test("nobody trades in the market now: the page says so, and asks nobody for money that would lie idle", async () => {
    const r = await press();
    assert.deepEqual([r.conclusion, r.said, r.goes], ["success", [], false], r.log);
    assert.match(r.page, /^1\. `Will it rain\?`, Gnosis.* `No new trades in it now\. Nobody has made a pool for this market, so nothing can be traded there\.`$/m);
    assert.match(r.page, /### Waiting\n\n- .*On Gnosis nothing can be traded now, so no AI is started there and no money is needed yet\. The bot looks again at every run\./);
    assert.doesNotMatch(r.page, /Money is needed|\| Send \|/);
  });

  await t.test("a copy that everybody can read: it works, and says so; and what the wallet lacks", async () => {
    gh.is({ private: false });
    rpc.pools(true);
    const r = await press();
    rpc.pools(false);
    gh.is({});
    assert.equal(r.conclusion, "success", r.log);
    assert.match(r.said[0], /^warning: Everybody can read this copy/);
    assert.match(r.page, new RegExp("^\\| Your wallet \\| .*sDAI on Gnosis.* \\| `" + YOURS + "` \\|$", "m"));
    assert.equal(r.page.match(/^\| Your wallet/gm)!.length, 1, "it is one wallet, however many agents there are");
    assert.ok(r.page.includes("From now on this runs by itself, twice a day. [What it costs](https://github.com/somebody/seer-bot/blob/main/CLOUD.md#what-it-costs)"), r.page);
    assert.match(gh.read("CLOUD.md")!, /^## What it costs\r?$/m, "where that link leads");
    // GitHub leaves a fork as public as what it was made from, so nobody finds that under Settings
    gh.is({ private: false, fork: true });
    const fork = await press();
    gh.is({});
    assert.deepEqual([fork.conclusion, fork.said[0]], ["success", "warning: Everybody can read this copy, and with it what your agents hold and trade. It is a fork, and a fork cannot be made private. This page says what to do."], fork.log);
    assert.match(fork.page, /^### Everybody can read this copy\n\nIt is a fork, and GitHub does not let anybody make a fork private\. Make a copy with \*\*Use this template\*\* instead: \[this is how\]\(https:\/\/github\.com\/somebody\/seer-bot\/blob\/main\/CLOUD\.md#1-make-your-own-copy\)\. .* delete this one/m);
    assert.doesNotMatch(fork.said.join() + fork.page, /Danger Zone/);
    assert.match(gh.read("CLOUD.md")!, /^### 1\. Make your own copy\r?$/m, "where that link leads");
  });

  await t.test("the sign-in of the AIs is gone: what waits from the run before can be answered all the same, because the copy goes on saying whose it is", async () => {
    const before = gh.read("cloud.json");
    assert.deepEqual(JSON.parse(before ?? "{}"), { wallet: YOURS, maxTrade: "5" });
    const r = await press({ secrets: {} });
    assert.deepEqual([r.conclusion, gh.read("cloud.json")], ["failure", before], r.log);
  });

  await t.test("the words of another wallet: each agent has a new one, and the page names the old one, which may have money in it", async () => {
    const [first, second] = [newWords(), newWords()];
    const own = (words: string) => press({ secrets: { ...CLAUDE, BOT_WALLETS: words }, vars: {}, just: undefined });
    assert.ok(!/New wallets/.test((await own(first)).page));
    const r = await own(second);
    assert.equal(r.conclusion, "success", r.log);
    for (const [i, id] of ["opus", "fable"].entries()) {
      assert.ok(r.page.includes("has a new wallet: `" + accountsOf(second)[i].address + "`. What is in its old one, `" + accountsOf(first)[i].address + "`, can only be moved with the words or the key it came from."), r.page);
      assert.deepEqual(JSON.parse(gh.read("agents/" + id + "/agent.json")!), { wallet: accountsOf(second)[i].address });
    }
    // the secret is gone: whoever is told to make a new wallet leaves the money of the agents behind
    const gone = await press({ vars: {}, just: undefined });
    assert.deepEqual([gone.conclusion, gone.said, gone.goes], ["failure", ["error: One thing is missing before the bot can start. This page says how to get it."], false], gone.page);
    assert.match(gone.page, /1\. \*\*The wallets of the agents\.\*\* The agents have wallets, but the secret that these come from is not there any more\. Put the same 12 words, all on one line, into the secret `BOT_WALLETS`: \[add it here\]\(\S+\/settings\/secrets\/actions\/new\)\. With other words they would begin with new and empty wallets, and what is in the old ones can only be moved with the old words\.\n\nIs it among /);
    assert.doesNotMatch(gone.page, /new --for-cloud/);
  });

  await t.test("wallets that nobody looks after any more: the page names them as long as something is in there, and once what the person holds themselves", async () => {
    const words = newWords(), [opus, fable, astra] = accountsOf(words).map((a) => a.address), run = (own: Record<string, string>, more = {}) => press({ secrets: { ...CLAUDE, BOT_WALLETS: words, ...more }, vars: own, just: undefined });
    const wayOut = "[This is how you take it out](https://github.com/somebody/seer-bot/blob/main/CLOUD.md#get-your-money-back).";
    assert.doesNotMatch((await run({}, { CODEX_API_KEY: "sk-proj-made-up" })).page, /Nobody looks after|What you hold yourself/);
    rpc.wallet(100, fable, { coin: "1", nonce: 3, tokens: { [SDAI]: "12", [rpc.tokenOf(100, RAIN, 0)]: "5" } });
    rpc.wallet(100, astra, { coin: "1", nonce: 1, tokens: { [SDAI]: "6" } });
    const out = await run({ AGENTS: "opus,astra" });
    assert.equal(out.conclusion, "success", out.log);
    assert.match(out.page, new RegExp("^### Nobody looks after these wallets\\n\\n- \\*\\*Fable\\*\\*, `" + fable + "`: `Gnosis: 12 sDAI \\(\\$\\S+\\) to trade with, 1 xDAI for fees and something in 1 market`\\. The variable `AGENTS` leaves it out\\.\\n- \\*\\*Astra\\*\\*, `" + astra + "`: `Gnosis: 6 sDAI \\(\\$\\S+\\) to trade with and 1 xDAI for fees`\\. There is no sign-in for ChatGPT any more\\.$", "m"));
    assert.ok(out.page.includes("\n\nNothing is sold there, and what wins is not collected. " + wayOut), out.page);
    assert.match(gh.read("CLOUD.md")!, /^### Get your money back\r?$/m, "where that link leads");
    rpc.wallet(100, astra, {});
    // the coin that the bot asks for, and nothing traded yet: it is money, too, although nobody changes it any more
    rpc.wallet(100, opus, { coin: "21" });
    const asks = await run(vars);
    rpc.wallet(100, opus, {});
    assert.match(asks.page, new RegExp("^### Nobody looks after these wallets\\n\\n- \\*\\*Opus\\*\\*, `" + opus + "`: `Gnosis: 20 xDAI \\(\\$20\\.00\\) to trade with and 1 xDAI for fees`\\.\\n- \\*\\*Fable\\*\\*, .*`\\.$", "m"));
    assert.ok(asks.page.includes("\n\nYou send the trades from your own wallet now, so nothing is sold there, and what wins is not collected. " + wayOut), asks.page);
    // and back: what they have bought meanwhile is in their own wallet
    rpc.wallet(100, YOURS, { coin: "1", nonce: 2, tokens: { [SDAI]: "3", [rpc.tokenOf(100, RAIN, 1)]: "4" } });
    const lacking = await press({ vars: {}, just: undefined }), back = await run({}), after = await run({});
    assert.deepEqual([lacking.conclusion, back.conclusion, after.conclusion], ["failure", "success", "success"]);
    assert.ok(back.page.includes("### What you hold yourself\n\nUp to now you have sent the trades, so what they brought is in your own wallet `" + YOURS + "`: `Gnosis: something in 1 market`. It stays yours, and the bot does not look after it any more. "), back.page);
    assert.doesNotMatch(back.page, /Nobody looks after/);
    assert.doesNotMatch(after.page, /Nobody looks after|What you hold yourself/, "once is enough");
    rpc.wallet(100, YOURS, {});
  });

  await t.test("a run that is started again: the number in its box may be that of another market by now, so none is taken off", async () => {
    const market = () => JSON.parse(gh.read("markets.json")!).markets.map((m: { address: string; active: boolean }) => [m.address, m.active]);
    const r = await press({ market: "remove 1", attempt: 2 });
    assert.deepEqual([r.conclusion, r.said.at(-1), market()], ["failure", "error: What was typed into the box could not be done, or not all of it. This page says why.", [[RAIN, true]]], r.log);
    assert.match(r.page, /### This could not be done\n\n- This run was started again, .* `remove 1`/);
  });

  await t.test("the last market goes off the list: the run is green, and says how to give the bot another", async () => {
    const r = await press({ market: "remove 1" });
    assert.deepEqual([r.conclusion, r.said, r.goes], ["success", ["notice: The bot has no market to trade now. To give it one, paste a Seer market link into the box."], false], r.log);
    assert.match(r.page, /### No new trades in\n\n- `Will it rain\?` on Gnosis/);
    assert.match(r.page, /### No market to trade\n\nThe bot makes no new trades: each of its markets is over, or was taken off its list\. What you still hold in one stays yours, and what wins you collect with `npm run approve`\. To give the bot another market, /);
    const clock = await gh.run({ event: "schedule", secrets: CLAUDE, vars, just: "The markets, and who can trade now" });
    assert.equal(clock.conclusion, "success");
  });
});
