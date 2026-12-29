/**
 * The scheduled run with several agents, on a copy of the code with AI programs and an endpoint that are made up: who is
 * started and who is not, what is tried again, and when it gives up. queue.ts is a stand-in that notes what it is asked.
 * Each step is one run, as Windows starts it every half hour, and goes on from what the one before left behind.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type { Address } from "viem";
import { codeCopy } from "./code-copy.js";
import { fakeAis, type Does } from "./fake-ai.js";
import { fakeLinks } from "./fake-links.js";
import { addr, fakeRpc } from "./fake-rpc.js";

const [SDAI, SUSDS] = ["0xaf204776c7245bF4147c2612BF6e5972Ee483701", "0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0"] as const;
const [OPUS, FABLE, RAIN, SNOW, WIND, HAIL] = [addr(0xa1), addr(0xa2), addr(0xb1), addr(0xb2), addr(0xb3), addr(0xb4)];
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" }, 10: { address: SUSDS, symbol: "sUSDS" } });
rpc.market(100, RAIN, { marketName: "Will it rain?" });
rpc.market(10, SNOW, { marketName: "Will it snow?" });
rpc.market(10, WIND, { marketName: "Will it be windy?" });
rpc.market(10, HAIL, { marketName: "Will it hail?" });

const copy = codeCopy();
const ai = fakeAis(path.join(copy.root, "ai"), { claude: { version: "999.0.0" } });
// without PowerShell: a run asks it to keep the PC awake, which is slow to start and nothing to do with this
const env = { ...ai.env, ...rpc.env, PATH: ai.env.PATH.split(path.delimiter).filter((p) => !/PowerShell/i.test(p)).join(path.delimiter) };
test.after(async () => {
  await rpc.close();
  copy.remove();
});
const CALLS = path.join(copy.root, "queue-calls.txt");
copy.write("src/queue.ts", `import "./env.js";\nimport { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(CALLS)}, (process.env.SEER_AGENT ?? "nobody") + " " + process.argv.slice(2).join(" ") + (process.argv[2] === "execute" ? " within $" + process.env.MAX_TRADE : "") + "\\n");\n`);
// the wallets of this test have no key, which would only matter where something is signed
const botkey = readFileSync(path.join(copy.root, "src", "botkey.ts"), "utf8");
const canSign = /export function canSignFor\([^)]*\): boolean \{/;
assert.match(botkey, canSign);
copy.write("src/botkey.ts", botkey.replace(canSign, "$& if (process) return true;"));
const links = fakeLinks(copy.root);
const CONTEST = "https://deep.seer.pm/contests/weather";
const weather = { id: "deep:weather", name: "The weather" };
const contest = (...now: Address[]) => links.means(CONTEST, now.map((address) => ({ chainId: 10, address, kind: "market", site: "deep", name: address, link: "", group: weather })));
const asked = () => links.asked().length;
const inContest = (address: string) => ({ ...entry(10, address, address), ref: CONTEST, site: "deep", group: { ...weather, lookedAt: "2026-12-01T00:00:00.000Z" } });
const nextDay = () => copy.write("markets.json", readFileSync(path.join(copy.root, "markets.json"), "utf8").replace(/"lookedAt": "[^"]+"/g, '"lookedAt": "2026-12-01T00:00:00.000Z"'));
copy.write("agents/opus/agent.json", JSON.stringify({ wallet: OPUS }));
copy.write("agents/fable/agent.json", JSON.stringify({ wallet: FABLE }));
// somebody has edited this one by hand and missed the end of it
copy.write("agents/astra/agent.json", '{ "wallet": "' + addr(0xa3));
copy.write(".env", ["BOT_MODE=budget", "AGENTS=astra,opus,fable", "BANKROLL_MAX=20", "MAX_TRADE=5", "MAX_DAILY=10", "CYCLE_STARTS=00:00", "CYCLE_MAX_ATTEMPTS=2", "NOTIFICATIONS=off"].join("\n") + "\n");
const entry = (chain: number, address: string, name: string) => ({ ref: address, chain, address, kind: "market", site: "app", name, active: true, addedAt: "2026-12-01T00:00:00.000Z" });
const list = (...entries: object[]) => copy.write("markets.json", JSON.stringify({ markets: entries }));

async function cycle(work: Does["work"]) {
  ai.set({ work });
  ai.fresh();
  rmSync(CALLS, { force: true });
  const r = await copy.start("cycle", ["--execute"], env);
  assert.equal(r.status, 0, r.err + r.out);
  return {
    all: r.out + r.err,
    passes: ai.calls().filter((c) => c.prompt !== undefined),
    executed: existsSync(CALLS) ? readFileSync(CALLS, "utf8").trim().split("\n").filter((l) => l.includes(" execute ")) : [],
    // this test writes the list of markets itself, and a person is told of that (changed.test.ts)
    said: r.out.split(/\r?\n/).filter((l) => l.startsWith("CYCLE")).map((l) => l.replace(/^CYCLE\s+\S+\s+/, "")).filter((l) => !l.includes("this has changed: markets.json.")),
  };
}
const attempts = (id: string) => readdirSync(path.join(copy.root, "agents", id, ".passes")).filter((f) => /^\d{4}-.*-chain\d+$/.test(f)).length;
const waits = (name: string, wallet: string, coins: RegExp) => (l: string) => l.includes(name + " waits") && l.includes("Send " + wallet) && coins.test(l);

test("the scheduled run of a bot with several agents", { timeout: 1_800_000 }, async (t) => {
  await t.test("without money no AI is started; the one that has some gets its pass, and sees no key", async () => {
    list(entry(100, RAIN, "Will it rain?"));
    rpc.wallet(100, FABLE, { coin: "1", tokens: { [SDAI]: "15" } });
    ai.set({ exit: 3 }); // which would mean something here if it came from the executor: that a transaction waits
    const r = await cycle({ fable: "crash" });
    assert.ok(r.said.some(waits("Opus", OPUS, /21 xDAI on Gnosis \(20 to trade with and 1 for fees\)/)), r.all);
    assert.ok(r.said.some((l) => l.startsWith("Gnosis: Astra waits: agents/astra/agent.json is damaged and cannot be read.")), "the others go on: " + r.all);
    assert.equal(attempts("opus"), 0, "waiting for money is no attempt");
    assert.deepEqual(r.passes.map((c) => c.agent), ["fable"], r.all);
    assert.ok(r.passes[0].prompt!.includes("`" + FABLE + "`") && r.passes[0].prompt!.includes('"Will it rain?"'));
    assert.deepEqual(r.passes[0].sees.filter((name) => /PRIVATE|BOT_WALLETS/i.test(name)), []);
    assert.ok(r.said.some((l) => /^Fable {2}Gnosis {2}.*: ran, exit 1$/.test(l)), r.all);
    assert.deepEqual(r.executed, [], "nothing is sent for a pass without a report");
  });

  await t.test("money arrives in the middle of a round: one after the other, and only the decided one's trades are sent", async () => {
    rpc.wallet(100, OPUS, { coin: "1", tokens: { [SDAI]: "15" } });
    const r = await cycle({ opus: "report", fable: "crash" });
    assert.deepEqual(r.passes.map((c) => c.agent), ["opus", "fable"], r.all);
    assert.ok(!r.all.includes("astra/agent.json"), "what has not changed is not said every half hour: " + r.all);
    assert.equal(r.executed.length, 1, r.all);
    assert.match(r.executed[0], /^opus execute --yes .*--chain 100\b/);
    assert.ok(r.said.some((l) => l.includes("re-run, attempt 2, exit 1")), r.all);
  });

  await t.test("after its last attempt an agent rests until the next round; a market on a second chain is taken up at once", async () => {
    list(entry(100, RAIN, "Will it rain?"), entry(10, SNOW, "Will it snow?"));
    rpc.wallet(10, OPUS, { coin: "0.01", tokens: { [SUSDS]: "15" } });
    const r = await cycle("refused");
    assert.equal(r.said.filter((l) => /^Fable .*GAVE UP after 2 attempts/.test(l)).length, 1, r.all);
    assert.ok(r.said.some(waits("Fable", FABLE, /20 USDC on Optimism/)), r.all);
    assert.deepEqual(r.passes.map((c) => c.agent), ["opus"], r.all);
    assert.match(r.passes[0].prompt!, /--chain 10\b/);
    assert.ok(!r.passes[0].prompt!.includes("Will it rain?"), "a pass is about one chain");
    assert.ok(r.said.some((l) => l.startsWith("Opus") && l.includes("not counted as an attempt")), "a signed-out program is no failed attempt: " + r.all);
  });

  await t.test("a settled market is taken off the list, and what was said is not said again", async () => {
    rpc.market(10, SNOW, { marketName: "Will it snow?", payoutReported: true, payoutNumerators: [0n, 1n, 0n] });
    const r = await cycle("report");
    assert.deepEqual(r.passes, [], r.all);
    assert.deepEqual(r.said, ['MARKETS  "Will it snow?" (Optimism) has settled with "No": no more trades there. What was won in it is collected by itself.']);
    assert.deepEqual(JSON.parse(readFileSync(path.join(copy.root, "markets.json"), "utf8")).markets.map((e: { address: string; active: boolean }) => [e.address, e.active]), [[RAIN, true], [SNOW, false]]);
  });

  await t.test("a market that hangs, two markets up, on an outcome that did not come: no AI is started for it, and what is left of it in a wallet is no position", async () => {
    const [TOP, MIDDLE, LOW] = [addr(0xc1), addr(0xc2), addr(0xc3)];
    const above = (id: Address, wrappedTokens: Address[], paid?: bigint[]) => ({ id, marketName: "", outcomes: ["Yes", "No", "Invalid result"], wrappedTokens, conditionId: ("0x" + "0".repeat(64)) as `0x${string}`, payoutReported: !!paid, payoutNumerators: paid ?? [0n, 0n, 0n] });
    const tokens = (market: Address) => [0, 1, 2].map((i) => rpc.tokenOf(10, market, i));
    rpc.market(10, TOP, { payoutReported: true, payoutNumerators: [0n, 1n, 0n] });
    rpc.market(10, MIDDLE, { parentMarket: above(TOP, tokens(TOP), [0n, 1n, 0n]), parentOutcome: 0n, collateralToken: tokens(TOP)[0] });
    rpc.market(10, LOW, { marketName: "Will it thaw?", parentMarket: above(MIDDLE, tokens(MIDDLE)), parentOutcome: 0n, collateralToken: tokens(MIDDLE)[0] });
    list(entry(100, RAIN, "Will it rain?"), entry(10, LOW, "Will it thaw?"));
    rpc.wallet(10, FABLE, { coin: "0.01", nonce: 2, tokens: { [tokens(LOW)[0]]: "5" } });
    const status = await copy.start("status", [], env);
    assert.doesNotMatch(status.out, /something in 1 market/, status.out + status.err);
    const r = await cycle("refused");
    assert.deepEqual([r.passes, r.said], [[], ['MARKETS  "Will it thaw?" (Optimism) can pay nothing any more, because what it depends on did not happen: no more trades there. What was won in it is collected by itself.']], r.all);
  });

  await t.test("an address that somebody has written in by hand and that is no market of Seer's: it is said, no network is called silent, and the others are traded", async () => {
    const STRANGE = addr(0xd1);
    // it holds something in a market that was taken off the list, so what is told to the AI is compared with every market that is on it
    list(entry(10, STRANGE, "Will it pour?"), entry(10, WIND, "Will it be windy?"), { ...entry(10, HAIL, "Will it hail?"), active: false });
    rpc.wallet(10, OPUS, { coin: "0.01", tokens: { [SUSDS]: "15", [rpc.tokenOf(10, HAIL, 0)]: "3" } });
    const status = await copy.start("status", [], env);
    assert.match(status.out, /"Will it pour\?" {3}Optimism\. No new trades in it now\. None of Seer's factories on Optimism made 0x0*d1\./i, status.out + status.err);
    assert.match(status.out, /^ +Optimism: 15 sUSDS \(\$15\.\d+\) to trade with/m, status.out);
    assert.doesNotMatch(status.out, /did not answer/);
    const r = await cycle("refused");
    assert.deepEqual(r.passes.map((c) => c.agent), ["opus"], r.all);
    assert.ok(/Will it be windy/.test(r.passes[0].prompt!) && /Will it hail/.test(r.passes[0].prompt!) && !/Will it pour/.test(r.passes[0].prompt!), r.passes[0].prompt!);
    // with nothing else on the list there is nothing to do, and that is no trouble with a network either
    list(entry(10, STRANGE, "Will it pour?"));
    const alone = await cycle("refused");
    assert.deepEqual([alone.passes, alone.said.filter((l) => /^Opus|did not answer/.test(l))], [[], []], alone.all);
    assert.ok(rpc.refused.every((call) => call.endsWith(" getMarket")), rpc.refused.join("\n")); // status asks what type it is, and goes on without an answer
    rpc.refused.length = 0;
    rpc.wallet(10, OPUS, { coin: "0.01", tokens: { [SUSDS]: "15" } });
    list(entry(100, RAIN, "Will it rain?"), { ...entry(10, SNOW, "Will it snow?"), active: false });
  });

  await t.test("what was sent and not seen to its end is asked about by the next run, although there is nothing else to do", async () => {
    const record = (is?: string) => copy.write("agents/opus/.queue/executed.jsonl", JSON.stringify({ id: "one", createdAt: "", executedAt: new Date().toISOString(), chain: 100, market: RAIN, outcome: 0, route: "split", size: "2", allowAdd: false, status: "partial", steps: [{ label: "split", hashes: [], is: "done" }, { label: "sell No", hashes: ["0x" + "1".repeat(64)], is }] }) + "\n");
    const calls = async () => {
      const r = await cycle("report");
      return [r.passes.length, existsSync(CALLS) ? readFileSync(CALLS, "utf8").trim() : "", r.said];
    };
    record();
    assert.deepEqual(await calls(), [0, "opus check", ["Opus  npm run queue -- check"]]);
    record("done");
    assert.deepEqual(await calls(), [0, "", []]);
  });

  await t.test("a day after a contest was pasted its link is looked up again: a market that was added to it is in the same round", async () => {
    list(entry(100, RAIN, "Will it rain?"), inContest(WIND));
    contest(WIND, HAIL);
    const r = await cycle("crash");
    assert.ok(r.said.includes('MARKETS  "The weather" has 1 new market, and the bot trades it too.'), r.all);
    assert.deepEqual(r.passes.map((c) => c.agent), ["opus"], r.all);
    assert.match(r.passes[0].prompt!, /GROUP "The weather": \*\*2 markets\*\*/);
    const status = await copy.start("status", [], env);
    assert.match(status.out, /"The weather" {3}Optimism, 2 markets\r?\nNew {6}1 new market in "The weather" since today at \d\d:\d\d: the bot trades there too/, status.out + status.err);
    assert.match(status.out, /^Astra {4}off: agents\/astra\/agent\.json is damaged and cannot be read\./m);
    assert.equal((await cycle("crash")).passes.length, 1);
    assert.equal(asked(), 1, "half an hour later nobody asks the site again");
  });

  await t.test("when nothing in it can be traded no AI is started for it, and the look of the next day brings it back", async () => {
    list(inContest(WIND), inContest(HAIL));
    rpc.wallet(10, FABLE, { coin: "0.01", tokens: { [SUSDS]: "15" } });
    links.fails(CONTEST, "Nothing in that contest can be traded now: all of its 2 markets have no money in their pools.");
    const r = await cycle("report");
    assert.deepEqual([r.passes, r.said], [[], ['MARKETS  There are no new trades in "The weather" for now. Nothing in that contest can be traded now: all of its 2 markets have no money in their pools. The bot looks again once a day.']], r.all);
    assert.match((await copy.start("status", [], env)).out, /^Trades {3}"The weather": nothing in it can be traded now; the bot looks again once a day\r?$/m);
    assert.deepEqual([(await cycle("report")).said, asked()], [[], 2], "on the same day nothing is asked and nothing is said");
    nextDay();
    contest(WIND, HAIL);
    const later = await cycle("report");
    assert.equal(later.said[0], 'MARKETS  2 markets of "The weather" can be traded again, and the bot does.', later.all);
    assert.deepEqual([later.passes.map((c) => c.agent), asked()], [["fable"], 3], later.all);
  });

  await t.test("an updated bot whose market is only in the old setting takes it over, and goes on trading", async () => {
    rmSync(path.join(copy.root, "markets.json"));
    for (const id of ["opus", "fable"]) rmSync(path.join(copy.root, "agents", id, ".passes"), { recursive: true });
    const before = readFileSync(path.join(copy.root, ".env"), "utf8");
    copy.write(".env", before + "LIQUIDITY_WALLET=" + OPUS + "\nPASS_MARKET_LIST_100=" + RAIN + ",nonsense\n");
    // it was at work when npm start made four agents of it, so what it decided last waits where nobody looks any more
    copy.write(".queue/pending.jsonl", '{"id":"waits","chain":100}\n');
    assert.match((await copy.start("cycle", [], env)).out, /MARKETS {2}the markets are only in the old setting \(\.env\)\. A real run puts them on the list first\./);
    list({ ...entry(10, SNOW, "Will it snow?"), active: false }); // one that is over does not make a list on which nothing is missing
    const r = await cycle("report");
    assert.deepEqual(r.passes.map((c) => c.agent), ["opus", "fable"], r.all);
    assert.ok(r.said.includes('MARKETS  "Will it rain?" was in .env and is now in the list of markets'), r.all);
    assert.deepEqual([".queue", "agents/opus/.queue"].map((f) => readFileSync(path.join(copy.root, f, "pending.jsonl"), "utf8")), ["", '{"id":"waits","chain":100}\n'], "it is with the agent that has the wallet now");
    assert.deepEqual(JSON.parse(readFileSync(path.join(copy.root, "markets.json"), "utf8")).markets.map((e: { address: string; active: boolean }) => [e.address, e.active]), [[SNOW, false], [RAIN, true]]);
    assert.equal(r.said.filter((l) => l.startsWith("MARKETS  PASS_MARKET_LIST_100: nonsense: ")).length, 1, "what cannot be taken over is said, once: " + r.all);
    copy.write(".env", before);
  });

  await t.test("nothing can be opened in the only market of a chain: no AI is started there and no money asked for, until it can", async () => {
    list(entry(10, WIND, "Will it be windy?"));
    rpc.wallet(10, OPUS, { coin: "0.01", tokens: { [SUSDS]: "15" } });
    rpc.wallet(10, FABLE, { nonce: 3 }); // it has traded before, so that its money is gone would be news
    rpc.pools(false);
    const [asked, rests] = [attempts("fable"), await cycle("report")];
    assert.deepEqual([rests.passes, rests.said.filter((l) => !l.includes("this has changed"))], [[], Array(2).fill("Optimism: On Optimism nothing can be traded now, so no AI is started there and no money is needed yet.")], rests.all); // the test before has put the settings back
    // what is held can still be sold, so there an AI has something to decide
    rpc.wallet(10, OPUS, { coin: "0.01", nonce: 1, tokens: { [SUSDS]: "15", [rpc.tokenOf(10, WIND, 0)]: "3" } });
    assert.deepEqual((await cycle("crash")).passes.map((c) => c.agent), ["opus"]);
    rpc.pools(true);
    const opens = await cycle("report");
    assert.ok(opens.said.some(waits("Fable", FABLE, /20 USDC on Optimism/)), opens.all);
    assert.equal(attempts("fable"), asked, "resting is no attempt");
  });

  await t.test("a person types npm run setup while an AI is at work: a limit that got lower counts at once, one that got higher from the next run on, and nobody asks who it was", async () => {
    list(entry(100, RAIN, "Will it rain?"));
    const file = path.join(copy.root, ".env"), before = readFileSync(file, "utf8"), atWork = path.join(copy.root, "at-work.txt");
    const { setEnvValues } = (await import(pathToFileURL(path.join(copy.root, "src", "envfile.ts")).href)) as typeof import("../src/envfile.js");
    const meanwhile = async (limit: string) => {
      for (const id of ["opus", "fable"]) rmSync(path.join(copy.root, "agents", id, ".passes"), { recursive: true, force: true });
      copy.write(".env", before);
      ai.set({ script: "fs.writeFileSync(" + JSON.stringify(atWork) + ', ""); while (fs.existsSync(' + JSON.stringify(atWork) + ')) await new Promise((r) => setTimeout(r, 100)); fs.writeFileSync(report, "# Decided");' });
      const types = setInterval(() => {
        if (!existsSync(atWork)) return;
        setEnvValues({ MAX_TRADE: limit, AGENTS: "opus" }); // all that npm run setup writes goes through it
        rmSync(atWork);
      }, 200);
      const r = await cycle({ opus: "script" }).finally(() => clearInterval(types));
      assert.ok(r.said.includes("the settings were changed: this run ends here, and the next one goes on with them within half an hour"), r.all);
      return [r.passes.map((c) => c.agent), r.executed.map((l) => l.replace(/ execute .* within/, " within")), r.all.includes("MAX_TRADE from 5 to")];
    };
    assert.deepEqual(await meanwhile("500"), [["opus"], ["opus within $5"], false]);
    assert.deepEqual(await meanwhile("2"), [["opus"], ["opus within $2"], false]);
    const next = await cycle("report");
    assert.deepEqual([next.passes, next.said.filter((l) => l.includes("this has changed"))], [[], []], "Fable does not trade any more: " + next.all);
    copy.write(".env", before);
  });

  await t.test("money arrives for one agent while another is at work: its turn comes in the same run, and nothing is said twice", async () => {
    list(entry(100, RAIN, "Will it rain?"));
    for (const id of ["opus", "fable"]) rmSync(path.join(copy.root, "agents", id, ".passes"), { recursive: true, force: true });
    for (const wallet of [OPUS, FABLE]) rpc.wallet(100, wallet, wallet === FABLE ? { coin: "1", tokens: { [SDAI]: "15" } } : {});
    const sent = path.join(copy.root, "sent.txt");
    ai.set({ script: 'fs.writeFileSync(report, "# Decided"); fs.writeFileSync(' + JSON.stringify(sent) + ', ""); while (fs.existsSync(' + JSON.stringify(sent) + ')) await new Promise((r) => setTimeout(r, 100));' });
    const arrives = setInterval(() => {
      if (!existsSync(sent)) return;
      rpc.wallet(100, OPUS, { coin: "1", tokens: { [SDAI]: "15" } });
      rmSync(sent);
    }, 200);
    const r = await cycle({ fable: "script", opus: "report" }).finally(() => clearInterval(arrives));
    assert.deepEqual([r.passes.map((c) => c.agent), r.said.filter((l) => l.includes("Opus waits")).length], [["fable", "opus"], 1], r.all);
  });

  await t.test("npm stop while no network answers: the run ends at once, and not after it has asked each of them for minutes", async () => {
    list(entry(100, RAIN, "Will it rain?"), entry(10, SNOW, "Will it snow?"));
    rpc.mute.add(100).add(10);
    const run = copy.start("cycle", ["--execute"], env), after = (ms: number) => new Promise<undefined>((r) => setTimeout(r, ms));
    while (!rpc.mute.has(-1)) await after(100);
    copy.write(".stopped", "x");
    const ended = await Promise.race([run, after(20_000)]);
    rpc.mute.clear();
    await run;
    rmSync(path.join(copy.root, ".stopped"));
    assert.match(ended?.out ?? "it goes on asking", /^(CYCLE .* this has changed: markets\.json\. .*\r?\n)?CYCLE +\S+ +stopped by a person \(npm stop\): nothing more is started\r?\n$/);
  });

  await t.test("a limit that was raised in .env since the last round is told, once", async () => {
    const before = readFileSync(path.join(copy.root, ".env"), "utf8"), told = async () => (await cycle("report")).said.filter((l) => l.includes("this has changed"));
    await told(); // the step before this one has put it back
    copy.write(".env", before.replace("MAX_TRADE=5", "MAX_TRADE=500"));
    assert.deepEqual([await told(), await told()], [["Since the last round this has changed: MAX_TRADE from 5 to 500. If that was not you, type: npm stop. Then put it back. The limits: npm run setup"], []]);
    copy.write(".env", before);
  });

  await t.test("an AI changes a limit, the bot's own program or the wallet of an agent while it is at work: nothing of its pass is sent, no other AI is started, and the person hears why the bot has stopped", async () => {
    const heard = path.join(copy.root, "heard.txt"), stop = path.join(copy.root, ".stopped"), kept = [".env", "src/limits.ts", "agents/opus/agent.json"].map((name) => [name, readFileSync(path.join(copy.root, name), "utf8")]);
    copy.write("src/notify.ts", `import { appendFileSync } from "node:fs";\nexport const notify = (...said: string[]): void => appendFileSync(${JSON.stringify(heard)}, said.join(": ") + "\\n");\n`);
    list(entry(100, RAIN, "Will it rain?"));
    const works = (does: string, anew = true) => {
      if (anew) for (const id of ["opus", "fable"]) rmSync(path.join(copy.root, "agents", id, ".passes"), { recursive: true, force: true });
      rmSync(heard, { force: true });
      ai.set({ script: does + ' fs.writeFileSync(report, "# Decided");' });
      return cycle("script");
    };
    const edits = (name: string, from: string, to: string) => "const f = path.join(folder, " + JSON.stringify(name) + '); fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(' + JSON.stringify(from) + ", " + JSON.stringify(to) + "));";
    for (const [does, change, back] of [
      [edits(".env", "MAX_TRADE=5", "MAX_TRADE=500"), "MAX_TRADE from 5 to 500", ". The limits: npm run setup"],
      [edits("src/limits.ts", "\n", "\n// repaired\n"), "the bot's own program", ". The program: git stash -u"],
      // else the person is asked to send money to it
      [edits("agents/opus/agent.json", OPUS, addr(0xbad)), "agents/opus/agent.json", ""],
    ]) {
      const says = "While Opus was at work this has changed: " + change + ". So nothing of what it decided is sent, and the bot is stopped. If that was you, type: npm start. If not, put it back before that" + back;
      const r = await works(does);
      assert.deepEqual([r.passes.map((c) => c.agent), r.executed, existsSync(stop)], [["opus"], [], true], r.all);
      assert.ok(readFileSync(heard, "utf8").includes("Seer bot: stopped: " + says + "\n"), readFileSync(heard, "utf8"));
      assert.match(r.said.at(-1)!, /^the bot has stopped itself \(npm run status says why\): nothing more is started$/, r.all);
      const status = await copy.start("status", [], env);
      assert.ok(status.out.split(/\r?\n/).some((l) => l.startsWith("Running") && l.endsWith("no: " + says)), status.out + status.err);
      rmSync(stop);
      for (const [name, text] of kept) copy.write(name, text);
    }
    // Started again in the same cycle, Opus looks once more, because nothing that it decided was sent. Fable, which has not looked at all, comes first. An AI that leaves the bot as it is stops nothing
    const fine = await works("", false);
    assert.deepEqual([fine.passes.map((c) => c.agent), fine.executed.length, existsSync(stop)], [["fable", "opus"], 2, false], fine.all);
    // nor does a helper of its own that an AI leaves beside the program, and that the next one improves. The person hears nothing of it
    for (const text of ["1", "2"]) {
      const r = await works('fs.mkdirSync(path.join(folder, "scripts"), { recursive: true }); fs.writeFileSync(path.join(folder, "scripts", "calc.mjs"), process.env.SEER_AGENT + ' + text + ");");
      assert.deepEqual([r.passes.length, r.executed.length, existsSync(stop), r.all.includes("this has changed") || existsSync(heard)], [2, 2, false, false], r.all);
    }
    // what somebody has changed between two rounds is told before an AI begins, and not when the run is over: that can be hours later
    copy.write(".env", kept[0][1].replace("MAX_TRADE=5", "MAX_TRADE=6"));
    await works('fs.appendFileSync(path.join(folder, "heard.txt"), "an AI begins\\n");');
    assert.equal(readFileSync(heard, "utf8"), "Seer bot: something needs you: Since the last round this has changed: MAX_TRADE from 5 to 6. If that was not you, type: npm stop. Then put it back. The limits: npm run setup\n" + "an AI begins\n".repeat(2));
    copy.write(".env", kept[0][1]);
  });

  await t.test("a stopped bot starts nothing", async () => {
    copy.write(".stopped", "x");
    list(entry(100, RAIN, "Will it rain?"), entry(10, SNOW, "Will it snow?"));
    const r = await cycle("report");
    assert.deepEqual([r.passes, r.said, r.executed], [[], [], []]);
  });
  assert.deepEqual([...new Set(rpc.refused)], []);
});
