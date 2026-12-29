/**
 * What was won in a market that is over, seen from the scheduled run: the bot collects it where it signs itself, and tells the person where
 * only they can. On a copy of the code with an endpoint that is made up; stand-ins say what there is to collect, and note what is started
 * and what a person hears.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { codeCopy } from "./code-copy.js";
import { fakeAis } from "./fake-ai.js";
import { addr, fakeRpc } from "./fake-rpc.js";

const SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701", [OPUS, FABLE, RAIN, SNOW, WIND] = [addr(0xa1), addr(0xa2), addr(0xb1), addr(0xb2), addr(0xb4)];
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } });
const copy = codeCopy(), ai = fakeAis(path.join(copy.root, "ai"), { claude: { version: "999.0.0" }, work: "report" });
const env = { ...ai.env, ...rpc.env, PATH: ai.env.PATH.split(path.delimiter).filter((p) => !/PowerShell/i.test(p)).join(path.delimiter) };
test.after(async () => {
  await rpc.close();
  copy.remove();
});
const [CALLS, HEARD, WON, LATE] = ["queue-calls.txt", "heard.txt", "won.json", "late.json"].map((f) => path.join(copy.root, f));
copy.write("src/notify.ts", `import { appendFileSync } from "node:fs";\nexport const notify = (title: string, message: string): void => appendFileSync(${JSON.stringify(HEARD)}, title + ": " + message + "\\n");\n`);
// what is there to collect; the queue's own collecting takes it away, but not from a wallet that cannot pay for it. SEEN_LATE: an endpoint shows it once more
copy.write("src/redeem-sweep.ts", `import { existsSync, readFileSync, rmSync } from "node:fs";\nexport const toCollect = async (_: unknown, chain: number, wallet: string) => { const late = existsSync(${JSON.stringify(LATE)}), file = late ? ${JSON.stringify(LATE)} : ${JSON.stringify(WON)}, all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}; if (late) rmSync(file); return { found: all[wallet] ?? [], worthless: [], missed: all.missed ?? [] }; };\n`);
copy.write("src/queue.ts", `import { appendFileSync, copyFileSync, writeFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(CALLS)}, (process.env.SEER_AGENT ?? "nobody") + " " + process.argv.slice(2).join(" ") + "\\n");\nif (process.env.SEEN_LATE) copyFileSync(${JSON.stringify(WON)}, ${JSON.stringify(LATE)});\nif (!process.env.CANNOT_PAY) { writeFileSync(${JSON.stringify(WON)}, "{}"); }\n`);
const botkey = readFileSync(path.join(copy.root, "src", "botkey.ts"), "utf8"), canSign = /export function canSignFor\([^)]*\): boolean \{/;
assert.match(botkey, canSign);
copy.write("src/botkey.ts", botkey.replace(canSign, "$& if (process) return true;"));
/** As npm run setup does it: what a person changes there is no news for them (changed.ts). */
function settings(...own: string[]): void {
  copy.write(".env", ["AGENTS=opus,fable", "BANKROLL_MAX=20", "MAX_TRADE=5", "MAX_DAILY=10", "CYCLE_STARTS=00:00", ...own].join("\n") + "\n");
  rmSync(path.join(copy.root, ".passes", "seen.json"), { force: true });
}
const entry = (address: string, name: string) => ({ ref: address, chain: 100, address, kind: "market", site: "app", name, active: true, addedAt: "2026-12-01T00:00:00.000Z" });
const won = (market: string, more: object = {}) => ({ market, name: "Will it rain?", expected: "9.1000", ...more });

/** What `npm run status` says of it. */
const told = async () => (await copy.start("status", [], env)).out.split(/\r?\n/).filter((l) => l.startsWith("WON"));

/** One run, as Windows starts it, with what it says, what a person hears and what it starts. `fresh`: the first one of a new round. */
async function cycle(what: object, { fresh = true, more = {} as Record<string, string> } = {}) {
  if (fresh) for (const id of ["", "agents/opus/", "agents/fable/"]) rmSync(path.join(copy.root, id, ".passes"), { recursive: true, force: true });
  if (fresh) copy.write("won.json", JSON.stringify(what));
  for (const f of [CALLS, HEARD]) rmSync(f, { force: true });
  const r = await copy.start("cycle", ["--execute", "--scheduled"], { ...env, ...more }), lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n") : []);
  assert.equal(r.status, 0, r.out + r.err);
  return { said: r.out.split(/\r?\n/).filter((l) => l.startsWith("CYCLE")).map((l) => l.replace(/^CYCLE\s+\S+\s+/, "")), heard: lines(HEARD), started: lines(CALLS), all: r.out + r.err };
}

test("where a person says yes to every trade, they hear that something was won, once a round, and nothing is sent", { timeout: 600_000 }, async () => {
  settings("BOT_MODE=approve", "LIQUIDITY_WALLET=" + OPUS);
  rpc.market(100, RAIN, { marketName: "Will it rain?", payoutReported: true });
  copy.write("markets.json", JSON.stringify({ markets: [entry(RAIN, "Will it rain?")] }));
  const r = await cycle({ [OPUS]: [won(RAIN), won(SNOW), won(addr(0xb3), { speck: true })] });
  assert.equal(r.said[0], 'MARKETS  "Will it rain?" (Gnosis) has settled: no more trades there. What was won in it comes into your wallet with: npm run approve');
  assert.equal(r.heard.length, 1, r.all);
  assert.match(r.heard[0], /What you have won in 2 settled markets on Gnosis can be collected: npm run approve, or 'Approve Seer trades' on your desktop\./, "a speck is not worth a word");
  assert.deepEqual(r.started, []);
  const again = await cycle({}, { fresh: false });
  assert.deepEqual([again.said, again.heard, again.started], [[], [], []], again.all);
  assert.deepEqual(await told(), ["WON      What you have won in 2 settled markets on Gnosis can be collected: npm run approve, or 'Approve Seer trades' on your desktop."], "said once, although two agents share the wallet");
  rpc.wallet(100, OPUS, { coin: "1", tokens: { [SDAI]: "20" } });
  const shown = (await copy.start("status", [], env)).out.replaceAll("\r", "");
  assert.deepEqual([shown.split("Gnosis: 20 sDAI").length - 1, /^Fable {4}0x\w{40} \(yours, the same as above\)$/m.test(shown)], [1, true], "it is one sum of money, however many agents ask for it: " + shown);
  // the next round, and nobody has collected it; then it is done
  assert.match((await cycle({ [OPUS]: [won(RAIN)] })).heard.join(), /What you have won in 1 settled market on Gnosis can be collected/);
  assert.deepEqual((await cycle({ [OPUS]: [won(RAIN, { speck: true })] })).heard, []);
  copy.write("markets.json", JSON.stringify({ markets: [entry(RAIN, "Will it rain?")] }));
  const removed = await copy.start("markets", ["remove", "1"], env), list = await copy.start("markets", [], env);
  assert.match(removed.out, /What you hold in it stays yours: the agents may still offer to sell it, and what wins you collect with npm run approve\./, removed.out + removed.err);
  assert.match(list.out, /No new trades in these\. What you hold in them stays yours, and what wins you collect with npm run approve:/, list.out + list.err);
  // nobody could say it: the next run of the same round asks again
  assert.deepEqual((await cycle({ missed: [{ what: "it", why: "no answer", later: true }] })).heard, []);
  copy.write("won.json", JSON.stringify({ [OPUS]: [won(RAIN)] }));
  assert.equal((await cycle({}, { fresh: false })).heard.length, 1);
});

test("a wallet with too little for another trade still collects what it has won; what it could not collect, and what it cannot pay for, is what a person hears of", { timeout: 600_000 }, async () => {
  settings("BOT_MODE=budget");
  for (const [id, wallet] of [["opus", OPUS], ["fable", FABLE]]) copy.write("agents/" + id + "/agent.json", JSON.stringify({ wallet }));
  copy.write("markets.json", JSON.stringify({ markets: [{ ...entry(RAIN, "Will it rain?"), active: false }] }));
  rpc.wallet(100, OPUS, { coin: "0.04", nonce: 7 });
  rpc.wallet(100, FABLE, { coin: "0.04" });
  const r = await cycle({ [OPUS]: [won(RAIN)] });
  assert.deepEqual([r.started, r.heard], [["opus redeem --yes --chain 100"], []], "Fable has never sent anything, so it holds nothing: " + r.all);
  assert.deepEqual(await told(), []);
  const poor = await cycle({ [OPUS]: [won(RAIN)] }, { more: { CANNOT_PAY: "1" } }), lacks = "Opus has won something on Gnosis and cannot collect it, because its wallet has too little xDAI for the network's fee. Send 1 xDAI on Gnosis for fees to " + OPUS + ".";
  assert.ok(poor.heard.join().includes(lacks), poor.all);
  assert.deepEqual(await told(), ["WON      " + lacks]);
  rpc.wallet(100, OPUS, { nonce: 7 });
  const none = await cycle({ [OPUS]: [won(RAIN)] }, { more: { CANNOT_PAY: "1" } });
  assert.deepEqual([none.started, none.heard.length], [[], 1], "without any there is nothing to try: " + none.all);
  // the queue ends with 0 all the same
  rpc.wallet(100, OPUS, { coin: "1", nonce: 7 });
  const failed = await cycle({ [OPUS]: [won(RAIN)] }, { more: { CANNOT_PAY: "1" } });
  const open = /^Seer bot: something needs you: Opus has won something on Gnosis and has not collected it\. To do that, or to see why it does not work: npm run queue -- redeem --yes --chain 100 --agent opus$/;
  assert.match(failed.heard.join(), open, failed.all);
  assert.deepEqual(await told(), [], "it is collected by itself");
  const late = await cycle({ [OPUS]: [won(RAIN)] }, { more: { SEEN_LATE: "1" } });
  assert.deepEqual([late.started.length, late.heard], [1, []], "collected, and an endpoint still shows it: " + late.all);
  // the same where another market is still traded: there the pass collects
  rpc.market(100, WIND, { marketName: "Will it be windy?" });
  copy.write("markets.json", JSON.stringify({ markets: [{ ...entry(RAIN, "Will it rain?"), active: false }, entry(WIND, "Will it be windy?")] }));
  rpc.wallet(100, OPUS, { coin: "1", nonce: 7, tokens: { [SDAI]: "15" } });
  const passed = await cycle({ [OPUS]: [won(RAIN)] }, { more: { CANNOT_PAY: "1" } });
  assert.deepEqual(passed.started.map((l) => l.replace(/ --queued-since.*$/, "")), ["opus check", "opus execute --yes --chain 100"], passed.all);
  assert.equal(passed.heard.filter((l) => open.test(l.replace(/\d+ things need you/, "something needs you").replace(/ {2}.*$/, ""))).length, 1, passed.heard.join("\n") + passed.all);
  assert.deepEqual((await cycle({}, { fresh: false, more: { CANNOT_PAY: "1" } })).heard, [], "once a round");
  copy.write("markets.json", JSON.stringify({ markets: [RAIN, WIND].map((a) => ({ ...entry(a, "Will it?"), active: false })) }));
  assert.deepEqual((await cycle({}, { fresh: false })).started, ["opus redeem --yes --chain 100"], "no pass goes there any more, and what is left is collected in the same round");
});

test("whoever goes from one mode to the other in the middle of a round does not wait for the next one to get what was won", { timeout: 600_000 }, async () => {
  const YOURS = addr(0xc1), approve = () => settings("BOT_MODE=approve", "LIQUIDITY_WALLET=" + YOURS), budget = () => settings("BOT_MODE=budget");
  for (const [id, wallet] of [["opus", OPUS], ["fable", FABLE]]) copy.write("agents/" + id + "/agent.json", JSON.stringify({ wallet }));
  copy.write("markets.json", JSON.stringify({ markets: [{ ...entry(RAIN, "Will it rain?"), active: false }] }));
  rpc.wallet(100, OPUS, { coin: "1", nonce: 7 });
  approve();
  const asked = await cycle({ [OPUS]: [won(RAIN)] });
  assert.deepEqual([asked.started, asked.heard], [[], []], "the person has won nothing in the wallet of their own: " + asked.all);
  budget();
  const back = await cycle({}, { fresh: false });
  assert.deepEqual([back.started, back.heard], [["opus redeem --yes --chain 100"], []], back.all);
  assert.deepEqual((await cycle({}, { fresh: false })).started, [], "once a round");
  // the other way round
  assert.deepEqual((await cycle({})).heard, []);
  copy.write("won.json", JSON.stringify({ [YOURS]: [won(SNOW)] }));
  approve();
  assert.match((await cycle({}, { fresh: false })).heard.join(), /What you have won in 1 settled market on Gnosis can be collected: npm run approve/);
  assert.deepEqual((await cycle({}, { fresh: false })).heard, [], "said once a round");
});

test("a market settles while the bot is stopped: what was won is collected when it is started again, also in a round that has looked before", { timeout: 600_000 }, async () => {
  settings("BOT_MODE=budget");
  for (const [id, wallet] of [["opus", OPUS], ["fable", FABLE]]) copy.write("agents/" + id + "/agent.json", JSON.stringify({ wallet }));
  rpc.market(100, WIND, { marketName: "Will it be windy?" });
  copy.write("markets.json", JSON.stringify({ markets: [{ ...entry(RAIN, "Will it rain?"), active: false }, entry(WIND, "Will it be windy?")] }));
  const stopAndStart = async () => {
    for (const what of ["stop", "start"]) {
      const r = await copy.start(what, [], env);
      assert.equal(existsSync(path.join(copy.root, ".stopped")), what === "stop", r.out + r.err);
      copy.write("won.json", JSON.stringify({ [OPUS]: [won(RAIN)] }));
    }
  };
  // too little to trade with: the round itself has looked
  rpc.wallet(100, OPUS, { coin: "1", nonce: 7 });
  assert.deepEqual((await cycle({})).started, ["opus redeem --yes --chain 100"]);
  await stopAndStart();
  const again = await cycle({}, { fresh: false });
  assert.deepEqual([again.started, again.heard], [["opus redeem --yes --chain 100"], []], again.all);
  assert.deepEqual((await cycle({}, { fresh: false })).started, [], "once a round, as before");
  // enough of it: the pass of this round has looked
  rpc.wallet(100, OPUS, { coin: "1", nonce: 7, tokens: { [SDAI]: "15" } });
  assert.deepEqual((await cycle({})).started.map((l) => l.replace(/ --queued-since.*$/, "")), ["opus check", "opus execute --yes --chain 100"]);
  await stopAndStart();
  const later = await cycle({}, { fresh: false });
  assert.deepEqual([later.started, later.heard], [["opus redeem --yes --chain 100"], []], later.all);
  assert.deepEqual((await cycle({}, { fresh: false })).started, [], "once a round, as before");
});

test("whoever leaves an agent out, or wants to be asked about every trade from now on, hears that nobody looks after its own wallet any more", { timeout: 600_000 }, async () => {
  settings("BOT_MODE=budget");
  for (const [id, wallet] of [["opus", OPUS], ["fable", FABLE]]) copy.write("agents/" + id + "/agent.json", JSON.stringify({ wallet }));
  const setup = async (...args: string[]) => (await copy.start("setup", args, env)).out.split(/\r?\n/).filter((l) => /own wallet/.test(l));
  assert.deepEqual(await setup("--max-trade", "4"), []);
  assert.deepEqual(await setup("--agents", "opus"), ["Fable does not trade from its own wallet any more. What is in there stays, and nobody sells it or collects what it wins. To take it out: npm run wallet"]);
  assert.deepEqual(await setup("--agents", "opus"), [], "said once");
  assert.deepEqual(await setup("--agents", "opus,fable,sol"), []);
  assert.deepEqual(await setup("--mode", "approve", "--wallet", addr(0xc1)), ["Opus and Fable do not trade from their own wallets any more. What is in there stays, and nobody sells it or collects what it wins. To take it out: npm run wallet"], "Sol has no wallet yet");
  // and back again: what the person has bought meanwhile is in their own wallet, and from now on nobody asks them about that
  assert.deepEqual(await setup("--max-trade", "3"), []);
  assert.deepEqual(await setup("--mode", "budget"), ["The bot does not trade from your own wallet any more. What you hold there in markets stays yours, and nobody sells it or collects what it wins. To collect what it has won: npm run setup -- --mode approve, and then npm run approve"]);
  assert.deepEqual(await setup("--mode", "budget"), [], "said once");
  // the way back that is named wherever approve mode is in the way (agent-wallets.ts) needs no address: theirs is still there
  assert.deepEqual(await setup("--mode", "approve"), ["Opus and Fable do not trade from their own wallets any more. What is in there stays, and nobody sells it or collects what it wins. To take it out: npm run wallet"]);
  const now = readFileSync(path.join(copy.root, ".env"), "utf8");
  assert.deepEqual(["BOT_MODE", "LIQUIDITY_WALLET"].map((name) => new RegExp("^" + name + "=(.*?)\r?$", "m").exec(now)?.[1]), ["approve", addr(0xc1)], now);
});
