/** What was won in markets that are over, on GitHub: the person hears of it where only they can collect it, and an agent collects it with the little it has for fees. Everything is made up as in tests/cloud.test.ts. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { accountsOf, newWords } from "../src/cloud-wallets.js";
import { fakeGitHub, type Run } from "./fake-github.js";
import { addr, fakeRpc } from "./fake-rpc.js";
import { inParts } from "./parts.js";

const test = inParts(2);
const [SDAI, SUSDS] = ["0xaf204776c7245bF4147c2612BF6e5972Ee483701", "0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0"] as const;
const [RAIN, SNOW, WIND, YOURS] = [addr(0xb1), addr(0xb2), addr(0xb4), addr(0xc1)];
const names: Record<string, string> = { [RAIN]: "Will it rain?", [SNOW]: "Will it snow?", [WIND]: "Will it be windy?" };
const entry = (chain: number, address: string, name: string) => ({ ref: address, chain, address, kind: "market", site: "app", name, active: true, addedAt: "2026-12-01T08:00:00.000Z" });
const all = (r: Run) => r.log + "\n" + r.page;

/** A copy with a market on Gnosis and one on Optimism. What there is to collect, by chain and wallet, stands in a file beside it. Only WIND pays when somebody asks for it. */
async function onGitHub() {
  const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" }, 10: { address: SUSDS, symbol: "sUSDS" } });
  rpc.market(100, RAIN, { marketName: "Will it rain?" });
  rpc.market(10, SNOW, { marketName: "Will it snow?", payoutReported: true, payoutNumerators: [0n, 1n, 0n] });
  rpc.prices(100, RAIN, [0.4, 0.57]);
  let file = "";
  const gh = await fakeGitHub({ claude: { version: "999.0.0" }, codex: { version: "999.0.0" }, work: { opus: "trade", fable: "report" }, queue: [[RAIN, "--chain", "100", "--outcome", "0", "--route", "direct", "--size", "2", "--own", "0=0.9,1=0.08", "--bankroll", "20", "--weight", "1", "--note", "it looks like rain"]] }, rpc.env, (root) => {
    file = path.join(root, "..", "won.json");
    writeFileSync(path.join(root, "src", "redeem-sweep.ts"), `import { readFileSync } from "node:fs";\nexport const toCollect = async (_: unknown, chain: number, wallet: string) => ({ found: JSON.parse(readFileSync(${JSON.stringify(file)}, "utf8"))[chain + wallet.toLowerCase()] ?? [], worthless: [], missed: [] });\n`);
    writeFileSync(path.join(root, "src", "redeem.ts"), `import { readFileSync, writeFileSync } from "node:fs";\nconst [market, of] = [process.argv[2], (name: string) => process.argv[process.argv.indexOf(name) + 1]], file = ${JSON.stringify(file)}, all = JSON.parse(readFileSync(file, "utf8")), at = of("--chain") + of("--expect-account").toLowerCase();\nif (market !== "${WIND}") throw new Error("it does not pay");\nall[at] = all[at].filter((w: { market: string }) => w.market !== market);\nwriteFileSync(file, JSON.stringify(all));\n`);
    writeFileSync(path.join(root, "markets.json"), JSON.stringify({ markets: [entry(100, RAIN, "Will it rain?"), entry(10, SNOW, "Will it snow?")] }, null, 2) + "\n");
  });
  test.after(async () => {
    await gh.close();
    await rpc.close();
  });
  return { gh, rpc, won: (what: Record<string, string[]>) => writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(what).map(([k, l]) => [k.toLowerCase(), l.map((market) => ({ market, name: names[market], expected: "9.1000 sDAI" }))])))) };
}

test("where the person signs, what they have won stands in the issue with the trades, and in one of its own when no trade waits, once", { timeout: 1_800_000 }, async () => {
  const { gh, rpc, won } = await onGitHub();
  rpc.wallet(100, YOURS, { coin: "1", tokens: { [SDAI]: "15" } });
  won({ ["10" + YOURS]: [SNOW] });
  const run = () => gh.run({ event: "schedule", secrets: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-a-made-up-token" }, vars: { BOT_MODE: "approve", LIQUIDITY_WALLET: YOURS } });
  const issues = () => gh.issues.map((i) => [i.state, i.title]);

  const r = await run();
  assert.equal(r.conclusion, "success", all(r));
  assert.match(r.page, /Will it snow\?" \(Optimism\) has settled with "No": no more trades there\. What was won in it comes into your wallet with: npm run approve/);
  assert.deepEqual(issues(), [["open", "Seer bot: 1 trade waits for your yes"]], all(r));
  assert.match(gh.issues[0].body, /^You have also won something in markets that are over, and `npm run approve` offers you to collect it, too:\n\n- `Will it snow\?` on Optimism: about `9\.1000 sDAI`$/m);
  assert.doesNotMatch(r.page, /\*\*Opus\*\*\n(\n|$)/, "nothing is said of an agent that was not at work");

  rpc.market(100, RAIN, { marketName: "Will it rain?", payoutReported: true });
  const alone = await run();
  assert.equal(alone.conclusion, "success", all(alone));
  assert.deepEqual(issues(), [["closed", "Seer bot: 1 trade waits for your yes"], ["open", "Seer bot: you have won something"]], all(alone));
  assert.match(gh.issues[1].body, new RegExp("^You have won something in markets that are over:\\n\\n- `Will it snow\\?` on Optimism: about `9\\.1000 sDAI`\\n\\nIt is not in your wallet `" + YOURS + "` yet\\.\\n\\n\\*\\*To collect it:\\*\\* on your computer, in .+, type `npm run approve`\\."));
  assert.match(alone.page, /### You have won something\n\n\[See it here\]\(\S+\/issues\/2\)\. To collect it, type `npm run approve`/);
  assert.deepEqual(gh.issues[1].assignees, ["somebody"]);

  const again = await run();
  assert.deepEqual([again.conclusion, issues().length, gh.issues[1].state], ["success", 2, "open"], "told once is enough: " + all(again));
  assert.match(again.page, /### You have won something\n\n\[See it here\]\(\S+\/issues\/2\)/);
  assert.match(again.page, /What you still hold in one stays yours, and what wins you collect with `npm run approve`\. To give the bot another market/);

  // they have not closed the first one, and hear of what they have won since all the same
  won({ ["10" + YOURS]: [SNOW, WIND] });
  const more = await run();
  assert.deepEqual([more.conclusion, issues().slice(1)], ["success", [["closed", "Seer bot: you have won something"], ["open", "Seer bot: you have won something"]]], all(more));
  assert.match(gh.issues[2].body, /^You have won something in markets that are over:\n\n- `Will it snow\?` on Optimism: about `9\.1000 sDAI`\n- `Will it be windy\?` on Optimism: about `9\.1000 sDAI`\n\n/);
  won({ ["10" + YOURS]: [WIND] });
  const less = await run();
  assert.deepEqual([less.conclusion, issues().length, gh.issues[2].state], ["success", 3, "open"], "it has told of that already: " + all(less));

  won({});
  const over = await run();
  assert.deepEqual([over.conclusion, over.jobs.finish.result, issues().length], ["success", "skipped", 3], all(over));

  // the only sign-in is of no use any more, so no agent can decide: what was won is told all the same
  won({ ["10" + YOURS]: [WIND] });
  const asleep = await gh.run({ event: "schedule", secrets: { CODEX_AUTH_JSON: "not all of it" }, vars: { BOT_MODE: "approve", LIQUIDITY_WALLET: YOURS } });
  assert.deepEqual([asleep.conclusion, asleep.flags.map((f) => f.kind + ": " + f.text)], ["failure", ["notice: The bot has no market to trade now. To give it one, paste a Seer market link into the box.", "error: The secret CODEX_AUTH_JSON cannot be used."]], all(asleep));
  assert.match(asleep.page, /### You have won something\n\n\[See it here\]/);
});

test("an agent with too little for another trade still collects what it has won; what it cannot pay for is on the page, with what to send", { timeout: 1_800_000 }, async () => {
  names[WIND] = "Will it be windy on the whole of the northern coast, or at least on the greater part of it, before the first of May?";
  const { gh, rpc, won } = await onGitHub(), words = newWords(), [opus, fable] = accountsOf(words);
  rpc.market(100, RAIN, { marketName: "Will it rain?", payoutReported: true });
  rpc.wallet(100, opus.address, { coin: "0.04", nonce: 3 });
  rpc.wallet(100, fable.address, { nonce: 3 });
  rpc.wallet(10, opus.address, { coin: "0.001", nonce: 3 });
  won({ ["100" + opus.address]: [RAIN], ["10" + opus.address]: [WIND, SNOW], ["100" + fable.address]: [RAIN], ["10" + fable.address]: [SNOW] }); // on Optimism Fable has never sent anything
  const r = await gh.run({ event: "schedule", secrets: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-a-made-up-token", BOT_WALLETS: words }, vars: {} });
  assert.equal(r.conclusion, "success", all(r));
  assert.match(r.log, /REDEEM +chain 100: 1 resolved market\(s\) with something to collect/, "Opus tries, although it has too little for a trade");
  const lacks = (name: string, wallet: string) => new RegExp("`" + name + " has won something on Gnosis and cannot collect it, because its wallet has too little xDAI for the network's fee\\. Send 1 xDAI on Gnosis for fees to " + wallet + "\\.`");
  assert.match(r.page, lacks("Opus", opus.address), "it did not work: " + all(r));
  assert.match(r.page, /`Opus has won something on Optimism and has not collected it\. If that did not work, the log of this job says why\. The next run tries again\.`/, "the queue ends with 0 all the same: " + all(r));
  assert.match(r.page, /^- collected what it had won in 1 market\n {2}- `Will it be windy on the whole of the northern coast, [^`]*\w\.\.\.: about 9\.1000 sDAI`$/m, "where a long name was cut can be seen: " + all(r));
  assert.match(r.page, /### No market to trade\n\nThe bot makes no new trades: .* What the agents still hold in one stays theirs, and what wins is collected when it settles\. To give the bot another market, /);
  assert.match(r.page, /### Something was won and cannot be collected\n\n- `Fable /);
  assert.match(r.page, lacks("Fable", fable.address));
  assert.match(r.page, /Will it snow\?" \(Optimism\) has settled with "No": no more trades there\. What was won in it is collected by itself\.`/);
  assert.doesNotMatch(r.page, /Fable has won something on Optimism|npm run approve/, "here nobody asks");
});
