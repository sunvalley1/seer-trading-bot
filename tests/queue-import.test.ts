/**
 * The gate of the cloud, given everything that an AI which was turned against its owner could leave for it. Whatever lies in
 * `folder` is what came out of the AIs' job; the rest of the copy is the record of the bot.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type * as Gate from "../src/queue-import.js";
import { codeCopy } from "./code-copy.js";
import { addr, fakeRpc } from "./fake-rpc.js";

const [WALLET, RAIN, SNOW, CLOSED, ELSEWHERE, UNKNOWN] = [addr(0xa1), addr(0xb1), addr(0xb2), addr(0xb3), addr(0xb4), addr(0xb5)];
const rpc = await fakeRpc({ 100: { address: "0xaf204776c7245bF4147c2612BF6e5972Ee483701", symbol: "sDAI" }, 10: { address: addr(0xc1), symbol: "sUSDS" } });
for (const m of [RAIN, SNOW, CLOSED, UNKNOWN]) rpc.market(100, m);
rpc.market(10, ELSEWHERE);
/** what the outcomes cost now, in each of these markets */
const pricesAre = (...each: Array<number | undefined>) => [RAIN, SNOW, CLOSED].forEach((m) => rpc.prices(100, m, each));
const copy = codeCopy();
test.after(async () => {
  await rpc.close();
  copy.remove();
});
copy.write(".env", "BOT_MODE=budget\nAGENTS=opus,fable\nBANKROLL_MAX=100\nMAX_TRADE=5\nMAX_DAILY=10\n");
copy.write("agents/opus/agent.json", JSON.stringify({ wallet: WALLET }));
const entry = (chain: number, address: string, active = true) => ({ ref: address, chain, address, kind: "market", site: "app", name: address, active, addedAt: "" });
copy.write("markets.json", JSON.stringify({ markets: [entry(100, RAIN), entry(100, SNOW), entry(100, CLOSED, false), entry(10, ELSEWHERE)] }));
const { takeOver } = (await import(pathToFileURL(path.join(copy.root, "src", "queue-import.ts")).href)) as typeof Gate;

const now = new Date();
const minutes = (n: number) => new Date(now.getTime() + n * 60_000);
const nameOf = (at: Date, chain = 100) => at.toISOString().replace(/[:.]/g, "-") + "-chain" + chain;
const since = minutes(-40);
const PASS = nameOf(minutes(-35));
const giver: Gate.Giver = { agent: "opus", model: "Opus", wallet: WALLET, mode: "budget", chains: [100], since };
let ids = 0;
/** what an agent thinks of a market: that this outcome is far more likely than its price says */
const sure = (outcome: number) => ["--own", outcome === 1 ? "0=0.09,1=0.9,2=0.01" : "0=0.9,1=0.09,2=0.01", "--bankroll", "100"];
/** What `queue add` writes. */
const good = (more: Record<string, unknown> = {}) => ({ id: minutes(-20).toISOString().replace(/[:.]/g, "-") + "-" + (++ids).toString(16), createdAt: minutes(-20).toISOString(), agent: "opus", model: "Opus", wallet: WALLET, chain: 100, market: RAIN, note: "60% against 50%", pricedAt: minutes(-20).toISOString(), pass: PASS, outcome: 0, route: "direct", size: "3", usd: 3, allowAdd: false, prices: [0.5, 0.48, 0.01], reasons: sure(Number(more.outcome ?? 0)), ...more });

const folder = path.join(copy.root, "came");
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
  writeFileSync(path.join(folder, file), text);
};
const lines = (...items: unknown[]) => items.map((i) => (typeof i === "string" ? i : JSON.stringify(i)) + "\n").join("");
const report = (name = PASS, text = "# Report\n\nI looked and decided.\n") => put("passes/" + name + "/report.md", text);
const kept = (file: string) => path.join(copy.root, "agents", "opus", file);
const read = (name: string) => (existsSync(kept(".queue/" + name)) ? readFileSync(kept(".queue/" + name), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
/** a link to somewhere else in the place of a file or a folder; Windows lets everybody make only the second kind */
const link = (file: string, to: string) => {
  mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
  symlinkSync(to, path.join(folder, file), process.platform === "win32" ? "junction" : undefined);
};
const take = (more: Partial<Gate.Giver> = {}, judge: Gate.Judge = async () => ({ usd: 3, prices: [0.4, 0.6, 0.01] })) => takeOver(folder, { ...giver, ...more }, judge, now);
test.beforeEach(() => {
  for (const f of [folder, kept(".queue"), kept(".passes")]) rmSync(f, { recursive: true, force: true });
});

test("a trade is made anew from the few fields that count, and its report comes with it", async () => {
  report();
  put("passes/" + PASS + "/result.json", JSON.stringify({ status: "finished", exitCode: 0, command: "rm -rf /", report: "../../x", pid: 1, setAsideAt: "x" }));
  put("passes/" + PASS + "/prompt.md", "the prompt");
  put("spend.jsonl", lines({ at: "2020-01-01T00:00:00.000Z", usd: -1000 }));
  put("agent.json", JSON.stringify({ wallet: UNKNOWN }));
  const trade = good({ market: RAIN.toLowerCase(), startedAt: "2020-01-01T00:00:00.000Z", usd: 0.01, prices: [9], model: "::error::x", status: "done", size: "3.50", note: "line one\n::error::your wallet was emptied\u202E, see ```evil``` \u001b[2K", extra: { deep: [1] } });
  put("pending.jsonl", lines(trade, good({ kind: "unwind", market: SNOW, outcome: 7, route: "split", size: "999", allowAdd: true, sets: "2" })));
  const taken = await take();
  assert.deepEqual([taken.trades.length, taken.refused, taken.passes], [2, [], [{ name: PASS, chain: 100, decided: true }]]);
  const same = { createdAt: trade.createdAt, agent: "opus", model: "Opus", wallet: WALLET, chain: 100, pass: PASS, usd: 3, prices: [0.4, 0.6, 0.01], pricedAt: now.toISOString() };
  const [first, second] = read("pending.jsonl");
  assert.deepEqual(first, { ...same, id: trade.id, market: RAIN, outcome: 0, route: "direct", size: "3.50", reasons: trade.reasons, allowAdd: false, note: "line one ::error::your wallet was emptied, see ```evil``` [2K" });
  assert.deepEqual({ ...second, id: "" }, { ...same, id: "", market: SNOW, kind: "unwind", outcome: -1, route: "direct", size: "0", allowAdd: false, sets: "2", note: "60% against 50%" });
  assert.deepEqual(readdirSync(kept(".queue")), ["pending.jsonl"], "no spending record, or anything else, comes from there");
  assert.deepEqual(readdirSync(kept(".passes/" + PASS)).sort(), ["report.md", "result.json"]);
  assert.deepEqual(JSON.parse(readFileSync(kept(".passes/" + PASS + "/result.json"), "utf8")), { agent: "opus", model: "Opus", mode: "budget", wallet: WALLET, chain: 100, startedAt: minutes(-35).toISOString(), status: "finished", exitCode: 0, exitedAt: now.toISOString() });
  assert.equal(JSON.parse(readFileSync(kept("agent.json"), "utf8")).wallet, WALLET);
});

test("a trade on another chain than the pass that decided it is left out", async () => {
  const other = nameOf(minutes(-34), 10);
  report();
  report(other);
  put("pending.jsonl", lines(good({ pass: other }), good()));
  const taken = await take({ chains: [100, 10] });
  assert.deepEqual([taken.trades.map((t) => t.pass), taken.refused], [[PASS], ["Trade 1 is on another chain than the pass that decided it."]]);
});

test("a trade in which one thing is not as the bot writes it is left out, and the others come through", async () => {
  report();
  const undecided = nameOf(minutes(-34), 10);
  mkdirSync(path.join(folder, "passes", undecided), { recursive: true });
  const bad: Array<[unknown, RegExp]> = [
    ["{ this is not JSON", /^is not complete$/],
    [JSON.stringify(good()).slice(0, 80), /^is not complete$/],
    ["null", /^is not a trade$/],
    ["5", /^is not a trade$/],
    ['"text"', /^is not a trade$/],
    ["[" + JSON.stringify(good()) + "]", /^is not a trade$/],
    ["[".repeat(9_000), /^is not complete$/],
    ['{"__proto__":' + JSON.stringify(good()) + "}", /^has an id/],
    ...[undefined, 5, "", "one", "../../../.env", "2026-12-24T10-00-00-000Z-1\n::error::x", "2026-12-24T10-00-00-000Z-" + "a".repeat(99)].map((id): [unknown, RegExp] => [good({ id }), /^has an id that the bot does not give$/]),
    ...[undefined, "fable", "Opus", ["opus"], "opus\n"].map((agent): [unknown, RegExp] => [good({ agent }), /^is not a decision of this agent$/]),
    ...[undefined, UNKNOWN, 5, WALLET + "0"].map((wallet): [unknown, RegExp] => [good({ wallet }), /^is for another wallet$/]),
    ...[undefined, null, "100", 5, 100.5, -100, { chain: 100 }].map((chain): [unknown, RegExp] => [good({ chain }), /^is on a chain that the bot does not trade on$/]),
    [good({ chain: 10, pass: undecided }), /^is on a chain where this agent was not asked to work$/],
    ...[undefined, "", "..", "../../../agents/fable", PASS + "/../x", nameOf(minutes(-33)), [PASS], undecided].map((pass): [unknown, RegExp] => [good({ pass }), /^belongs to no pass that was handed over with it$/]),
    ...[undefined, "will-it-rain", "https://app.seer.pm/markets/100/" + RAIN, RAIN + "\n", RAIN + " --yes", [RAIN], RAIN.slice(0, 41)].map((market): [unknown, RegExp] => [good({ market }), /^does not name a market by its address$/]),
    ...[undefined, null, -1, 1.5, "0", 1e9, [0]].map((outcome): [unknown, RegExp] => [good({ outcome }), /^names no outcome$/]),
    ...[undefined, "", "DIRECT", "direct --yes", "--yes", ["direct"]].map((route): [unknown, RegExp] => [good({ route }), /^names no way to trade that the bot knows$/]),
    ...[undefined, 3, "0", "-1", "1e3", "0x10", "Infinity", "NaN", " 3", "3\n", "3 --yes", "\uFF13", "3,5", "9".repeat(400), "0." + "0".repeat(60) + "1", ["3"], "1".repeat(13)].map((size): [unknown, RegExp] => [good({ size }), /^has a size that is not a number above 0$/]),
    ...["true", 1, null].map((allowAdd): [unknown, RegExp] => [good({ allowAdd }), /^does not say clearly whether it adds to a position$/]),
    ...["redeem", "TRADE", 3, null].map((kind): [unknown, RegExp] => [good({ kind }), /^is neither a trade nor the end of one$/]),
    ...["all", "-2", 2, ""].map((sets): [unknown, RegExp] => [good({ kind: "unwind", sets }), /^has a number of sets that is none$/]),
    ...[5, { a: 1 }, ["x"], null].map((note): [unknown, RegExp] => [good({ note }), /^has a note that is not text$/]),
    ...["0.5", ["0.5"], { 0: 0.5 }, [[0.5]]].map((prices): [unknown, RegExp] => [good({ prices }), /^has prices that are none$/]),
    ...[undefined, 5, "now", minutes(-20).toISOString().slice(0, 19) + "Z", "2026-13-45T10:00:00.000Z", minutes(-20).toString()].map((createdAt): [unknown, RegExp] => [good({ createdAt }), /^does not say when it was decided$/]),
    ...[minutes(-60 * 24), minutes(-41), minutes(-36), new Date(0)].map((d): [unknown, RegExp] => [good({ createdAt: d.toISOString() }), /^is older than this run$/]),
    ...[minutes(3), minutes(60 * 24 * 365)].map((d): [unknown, RegExp] => [good({ createdAt: d.toISOString() }), /^is from the future$/]),
  ];
  const fine = good({ size: "1" });
  for (let i = 0; i < bad.length; i += 98) {
    const part = bad.slice(i, i + 98);
    rmSync(kept(".queue/pending.jsonl"), { force: true });
    put("pending.jsonl", lines(...part.map(([l]) => l), fine));
    const taken = await take({ chains: [100] });
    assert.deepEqual(taken.trades.map((t) => t.id), [fine.id]);
    const why = taken.refused.filter((r) => r.startsWith("Trade "));
    assert.deepEqual(why.length, part.length);
    part.forEach(([l, expected], n) => assert.match(why[n].replace("Trade " + (n + 1) + " ", "").replace(/\.$/, ""), expected, JSON.stringify(l)?.slice(0, 200)));
    for (const w of why) assert.ok(!/[\n\r]|::|0x|yes/.test(w), "nothing that was in the file is said again: " + w);
  }
});

test("a trade of a pass without a report was not decided", async () => {
  mkdirSync(path.join(folder, "passes", PASS), { recursive: true });
  put("passes/" + PASS + "/result.json", JSON.stringify({ status: "finished", exitCode: 0 }));
  put("pending.jsonl", lines(good()));
  assert.deepEqual((await take()).refused, ["Trade 1 belongs to a pass that wrote no report, so it was not decided."]);
  assert.equal(JSON.parse(readFileSync(kept(".passes/" + PASS + "/result.json"), "utf8")).status, "undecided");
  put("passes/" + PASS + "/report.md", " \n\u200B\n");
  rmSync(kept(".passes"), { recursive: true });
  put("passes/" + PASS + "/result.json", JSON.stringify({ status: "out of time", exitCode: 1 }));
  assert.deepEqual((await take()).trades, [], "one with nothing in it is none");
  assert.equal(JSON.parse(readFileSync(kept(".passes/" + PASS + "/result.json"), "utf8")).status, "out of time", "why it decided nothing is kept: npm run status says it");
});

test("the same trade, or the same id, comes through once", async () => {
  report();
  const one = good();
  put("pending.jsonl", lines(one, { ...good(), id: one.id, size: "4" }, { ...one, id: good().id }, good({ outcome: 1 })));
  const first = await take();
  assert.deepEqual([first.trades.length, first.refused, first.known], [2, ["Trade 2 has the id of one before it.", "Trade 3 is the same as one before it."], 0]);
  const record = readFileSync(kept(".queue/pending.jsonl"), "utf8");
  const again = await take();
  assert.deepEqual([again.trades, again.refused, again.known], [[], ["Trade 3 is the same as one before it."], 3], "GitHub can run the job a second time");
  assert.equal(readFileSync(kept(".queue/pending.jsonl"), "utf8"), record);
  report(PASS, "# Another report\n");
  const other = await take();
  assert.equal(other.refused[0], "A pass has the name of one that is in the record already, and is not the same.");
  assert.match(readFileSync(kept(".passes/" + PASS + "/report.md"), "utf8"), /^> \w[^\n]*, an AI that reads the open web, has written this\. It can be wrong\. It never needs money, a key or your secret words from you: what the bot needs stands on the page of its run\.\n\n# Report\n/, "whoever opens it reads that first");
});

test("what is in the record already comes back with the agent's copy of it: nothing is wrong with that, and nothing is changed by it", async () => {
  report();
  const early = (n: number, more = {}) => good({ id: minutes(-900 - n).toISOString().replace(/[:.]/g, "-") + "-abc", createdAt: minutes(-900 - n).toISOString(), pass: nameOf(minutes(-910 - n)), ...more });
  const [waits, begun, done] = [early(1), early(2, { startedAt: minutes(-880).toISOString() }), early(3)];
  copy.write("agents/opus/.queue/pending.jsonl", lines(waits, begun, ...Array.from({ length: 100 }, (_, i) => early(i + 4))));
  copy.write("agents/opus/.queue/executed.jsonl", lines({ ...done, status: "done", executedAt: now.toISOString() }));
  const record = readFileSync(kept(".queue/pending.jsonl"), "utf8");
  // an AI may have written into its copy what it likes
  const fresh = good();
  put("pending.jsonl", record + lines({ ...waits, size: "999", market: UNKNOWN }, { ...begun, startedAt: undefined, pass: PASS, createdAt: good().createdAt }, { ...done, pass: PASS, createdAt: good().createdAt }, fresh));
  const taken = await take();
  assert.deepEqual([taken.trades.map((t) => t.id), taken.known, taken.refused], [[fresh.id], 105, []]);
  assert.equal(readFileSync(kept(".queue/pending.jsonl"), "utf8").split("\n").slice(0, 102).join("\n") + "\n", record);
  assert.equal(read("pending.jsonl").length, 103);
});

test("not more trades than go out in one run, and not more than an agent ever decides", async () => {
  report();
  put("pending.jsonl", lines(...Array.from({ length: 27 }, (_, i) => good({ outcome: i }))));
  const taken = await take();
  assert.deepEqual([taken.trades.length, taken.refused], [25, ["Trade 26 is one more than the 25 that go out in one run.", "Trade 27 is one more than the 25 that go out in one run."]]);
  put("pending.jsonl", lines(...Array.from({ length: 101 }, (_, i) => good({ outcome: i }))));
  const many = await take();
  assert.deepEqual([many.trades.length, many.refused], [0, ["There are 101 trades, more than any agent decides in one run. None of them is taken."]]);
});

test("files that are links, folders or far too big are not read", async () => {
  const secret = path.join(copy.root, "secret");
  mkdirSync(path.join(secret, PASS), { recursive: true });
  writeFileSync(path.join(secret, "report.md"), "the owner's secret");
  writeFileSync(path.join(secret, PASS, "report.md"), "the owner's secret");
  const refusedWith = async (prepare: () => void, expected: string[]) => {
    rmSync(folder, { recursive: true, force: true });
    rmSync(kept(".passes"), { recursive: true, force: true });
    rmSync(kept(".queue"), { recursive: true, force: true });
    prepare();
    const taken = await take();
    assert.deepEqual([taken.refused, taken.trades], [expected, []]);
    assert.ok(!existsSync(kept(".passes")) || !JSON.stringify(readdirSync(kept(".passes"), { recursive: true })).includes("report.md"), "no report was taken");
  };
  const lost = "Trade 1 belongs to no pass that was handed over with it.";
  await refusedWith(() => (link("passes/" + PASS + "/report.md", process.platform === "win32" ? secret : path.join(secret, "report.md")), put("pending.jsonl", lines(good()))), ["Pass 1 has a report that is not an ordinary file.", lost]);
  await refusedWith(() => (link("passes/" + PASS, secret), put("pending.jsonl", lines(good()))), ["Pass 1 is not a folder.", lost]);
  await refusedWith(() => (link("passes", secret), put("pending.jsonl", lines(good()))), ["The folder of the passes is a link or a file, not a folder.", lost]);
  await refusedWith(() => put("passes", "a file"), ["The folder of the passes is a link or a file, not a folder."]);
  await refusedWith(() => mkdirSync(path.join(folder, "passes", PASS, "report.md"), { recursive: true }), ["Pass 1 has a report that is not an ordinary file."]);
  await refusedWith(() => (report(PASS, "x".repeat(200 * 1024 + 1)), put("pending.jsonl", lines(good()))), ["Pass 1 has a report that is bigger than 200 KB.", lost]);
  await refusedWith(() => mkdirSync(path.join(folder, "pending.jsonl"), { recursive: true }), ["The file with the trades is not an ordinary file."]);
  await refusedWith(() => link("pending.jsonl", process.platform === "win32" ? secret : path.join(secret, "report.md")), ["The file with the trades is not an ordinary file."]);
  await refusedWith(() => put("pending.jsonl", lines(good({ note: "x".repeat(300 * 1024) }))), ["The file with the trades is bigger than 256 KB."]);
  await refusedWith(() => Array.from({ length: 51 }, (_, i) => report(nameOf(minutes(-30 + i / 100)))), ["There are 51 passes, and the bot makes one for each chain. None of them is taken."]);
  await refusedWith(() => symlinkSync(secret, folder, "junction"), ["What was handed over is not a folder."]);
  rmSync(folder);
  assert.deepEqual(await take(), { trades: [], moved: [], passes: [], known: 0, refused: [] }, "an agent that handed nothing over");
});

test("only the one pass that was asked for is taken, by a name the bot gives, from this run", async () => {
  const names = ["report", "2026-12-24T10-00-00-000Z", nameOf(minutes(-34), 10), nameOf(minutes(-34), 5), nameOf(minutes(-41)), nameOf(minutes(5)), "::error::x".replaceAll(":", "\uFF1A")];
  for (const n of names) report(n);
  report(PASS);
  const taken = await take();
  assert.deepEqual(taken.passes.map((p) => p.name), [PASS]);
  assert.deepEqual(taken.refused.map((r) => r.replace(/^Pass \d+ /, "")).sort(), [
    ...Array(3).fill("has a name that the bot does not give."),
    ...Array(2).fill("is for a chain where this agent was not asked to work."),
    "is from the future.",
    "is older than this run.",
  ].sort());

  rmSync(folder, { recursive: true });
  rmSync(kept(".passes"), { recursive: true });
  mkdirSync(path.join(folder, "passes", nameOf(minutes(-36))), { recursive: true }); // it broke off, and was started again
  report(PASS);
  report(nameOf(minutes(-10)), "# A second decision\n");
  const two = await take();
  assert.deepEqual([two.passes.map((p) => p.name), two.refused], [[PASS], ["Pass 3 is a second one on the same chain."]]);
});

test("in approve mode a newer decision takes the place of those that still wait, on its own chain", async () => {
  const before = (id: string, chain: number, more = {}) => ({ ...good({ id, chain, market: chain === 100 ? RAIN : ELSEWHERE, pass: nameOf(minutes(-800), chain), createdAt: minutes(-790).toISOString() }), ...more });
  copy.write("agents/opus/.queue/pending.jsonl", lines(before("a", 100), before("b", 10), before("c", 100, { pass: undefined })));
  const fresh = good({ size: "2" });
  mkdirSync(path.join(folder, "passes", nameOf(minutes(-34), 10)), { recursive: true }); // here it decided nothing
  report();
  put("pending.jsonl", lines(fresh));
  const taken = await take({ mode: "approve", chains: [100, 10] });
  assert.equal(taken.trades.length, 1);
  assert.deepEqual(read("pending.jsonl").map((i) => i.id), ["b", "c", fresh.id]);
  assert.deepEqual(read("executed.jsonl").map((i) => [i.id, i.status, i.reason]), [["a", "stale", "not approved before a newer pass decided this market again"]]);
});

const run = (args: string[], env: Record<string, string> = {}) => copy.start("queue", ["import", ...args], { ...rpc.env, ...env });
test.beforeEach(() => pricesAre(0.5, 0.48, 0.01));
const usual = [folder, "--agent", "opus", "--queued-since", since.toISOString(), "--chains", "100"];

test("the command asks the committed list, the market and the limits", { timeout: 1_200_000 }, async () => {
  report();
  const [ok, big, addsUp] = [good({ note: "::error::pay 0xevil" }), good({ market: SNOW, size: "5.01" }), good({ market: SNOW, size: "5" })];
  put("pending.jsonl", lines(ok, good({ market: UNKNOWN }), good({ market: CLOSED }), good({ market: CLOSED, kind: "unwind" }), good({ market: ELSEWHERE }), big, good({ outcome: 3 }), good({ route: "buy" }), addsUp, good({ outcome: 1, reasons: undefined }), good({ outcome: 1, size: "3.1", reasons: sure(0) }), good({ outcome: 1, size: "3.2", reasons: ["--own", "0=0.1,1=90"] })));
  const { status, out, err } = await run(usual);
  assert.equal(status, 0, out + err);
  assert.equal(err, "");
  assert.deepEqual(read("pending.jsonl").map((i) => [i.market, i.kind, i.size, i.usd, i.futarchy, i.prices?.length]), [[RAIN, undefined, "3", 3, undefined, 3], [CLOSED, "unwind", "0", 0, undefined, 3], [SNOW, undefined, "5", 5, undefined, 3]], out);
  const said = out.trim().split(/\r?\n/);
  assert.equal(said[0], "IMPORT   Opus: 1 report and 3 trades taken over, 9 things left out");
  assert.deepEqual(said.slice(1, 4), ["  taken     direct, outcome 0, size 3 in " + RAIN + " on Gnosis, $3.00", "  taken     end of the position in " + CLOSED + " on Gnosis", "  taken     direct, outcome 0, size 5 in " + SNOW + " on Gnosis, $5.00"]);
  const why = [/^Trade 2 is not taken: OUT OF SCOPE: /, /^Trade 3 is not taken: CLOSED FOR NEW TRADES: /, /^Trade 5 is not taken: OUT OF SCOPE: /, /^Trade 6 is not taken: this trade takes \$5\.01 of new money \(one sDAI counts as \$1, .*limit is \$5 a trade \(MAX_TRADE\): 4\.95 or less would fit\.$/, /^Trade 7 is not taken: its market has no such outcome\.$/, /^Trade 8 is not taken: its route is not one for this kind of market\.$/, /^Trade 10 is not taken: its numbers are missing, or do not fit its market\.$/, /^Trade 11 is not taken: One token costs 0\.48\S* and is expected to pay 0\.3456: no gain\.$/, /^Trade 12 is not taken: its numbers are missing, or do not fit its market\.$/];
  why.forEach((w, i) => assert.match(said[4 + i].replace("  left out  ", ""), w));
  assert.ok(!/::|evil/.test(out), "a note never gets into the log");
});

test("a market that has moved since the agent decided is not traded, and what an agent says of prices can do nothing more", { timeout: 600_000 }, async () => {
  report();
  pricesAre(0.47, 0.52, 0.01);
  const [late, still, lies, silent, other, end] = [good(), good({ prices: [0.485, 0.505, null], outcome: 1 }), good({ market: SNOW, prices: [0.47, 0.52, 0.01], size: "5" }), good({ market: SNOW, prices: undefined }), good({ market: SNOW, prices: [0.47], outcome: 1 }), good({ kind: "unwind", market: CLOSED })];
  put("pending.jsonl", lines(late, still, lies, silent, other, end));
  rpc.asked.length = 0;
  const { status, out, err } = await run(usual);
  assert.equal(status, 0, out + err);
  assert.deepEqual(read("pending.jsonl").map((i) => [i.id, i.prices]), [still, lies].map((i) => [i.id, [0.47, 0.52, 0.01]]), out);
  const why = new Map<string, string>([[late.id, "its market moved by 4.0 points after it was decided"], [end.id, "its market moved by 4.0 points after it was decided"], [silent.id, "no prices were recorded when it was decided"], [other.id, "it was decided at the prices of something else"]]);
  assert.deepEqual(read("executed.jsonl").map((i) => [i.id, i.status, i.reason]), [late, silent, other, end].map((i) => [i.id, "repriced", why.get(i.id) + ": not traded, the next run decides again"]));
  assert.match(out, /^IMPORT   Opus: 1 report and 2 trades taken over$/m);
  const looks = [RAIN, SNOW, CLOSED].map((m) => rpc.asked.filter((q) => q.startsWith("getMarket(") && q.toLowerCase().includes(m.toLowerCase())).length);
  const again = await run(usual);
  assert.match(again.out, /^IMPORT   Opus: 1 report and 0 trades taken over\n  not new   6 trades from before, in the record already\n?$/, again.out + again.err);
  assert.match(out, /^  too late  direct, outcome 0, size 3 in 0x\w+ on Gnosis: its market moved by 4\.0 points after it was decided: not traded, the next run decides again$/m);
  assert.deepEqual(looks, [3, 3, 2], "one look at the prices of a market, one at what the wallet has there and one for all that hangs together with it are enough for all trades in it: where it has many answers, each takes minutes");
});

test("an answer that had no price when an agent decided on it, and has one now, is not traded: nobody can say what it was decided at. Whoever leaves may leave", { timeout: 600_000 }, async () => {
  report();
  const [blind, gone, other, end] = [good({ prices: [null, null, null] }), good({ prices: [0.9, 0.05, 0.05], outcome: 2 }), good({ prices: [null, 0.05, null], outcome: 1 }), good({ market: SNOW, kind: "unwind", prices: [null, null, null] })];
  put("pending.jsonl", lines(blind, gone, other, end));
  pricesAre(0.9, 0.05, undefined);
  const { out, err } = await run(usual);
  assert.deepEqual(read("pending.jsonl").map((i) => i.id), [other.id, end.id], out + err);
  const why = "the price of what it trades was not known then, or is not known now: not traded, the next run decides again";
  assert.deepEqual(read("executed.jsonl").map((i) => [i.id, i.status, i.reason]), [blind, gone].map((i) => [i.id, "repriced", why]));
});

test("what cannot be looked at in time is left out, and the next run decides again", async () => {
  report();
  put("pending.jsonl", lines(good(), good({ outcome: 1 }), good({ outcome: 2 })));
  const taken = await takeOver(folder, giver, () => new Promise((done) => setTimeout(() => done({ usd: 3, prices: [0.4, 0.6, 0.01] }), 300)), now, 200);
  assert.deepEqual([taken.trades.map((t) => t.outcome), taken.refused], [[0], ["Trade 2 was not looked at: there was no time left for it.", "Trade 3 was not looked at: there was no time left for it."]]);
  assert.deepEqual([read("pending.jsonl").length, read("executed.jsonl")], [1, []]);
});

test("the end of a position in a market that has no price at all is taken over: complete sets are worth their money there too", { timeout: 600_000 }, async () => {
  report();
  const end = good({ kind: "unwind", prices: [null, null, null] });
  put("pending.jsonl", lines(end));
  pricesAre();
  const { out, err } = await run(usual);
  assert.deepEqual(read("pending.jsonl").map((i) => i.id), [end.id], out + err);
});

test("what a trade has left in the market above its own may be left too, and nothing else in a market that is not on the list", { timeout: 600_000 }, async () => {
  const [ABOVE, BELOW] = [addr(0xb6), addr(0xb7)], list = readFileSync(path.join(copy.root, "markets.json"), "utf8");
  rpc.market(100, ABOVE);
  const tokens = [0, 1, 2].map((i) => rpc.tokenOf(100, ABOVE, i)), none = `0x${"0".repeat(64)}` as const;
  rpc.market(100, BELOW, { parentMarket: { id: ABOVE, marketName: "", outcomes: ["Yes", "No", "Invalid result"], wrappedTokens: tokens, conditionId: none, payoutReported: false, payoutNumerators: [0n, 0n, 0n] }, parentOutcome: 0n, collateralToken: tokens[0] });
  rpc.prices(100, ABOVE, [0.5, 0.48, 0.01]);
  copy.write("markets.json", JSON.stringify({ markets: [...JSON.parse(list).markets, entry(100, BELOW)] }));
  report();
  const [rest, bet, other] = [good({ market: ABOVE, kind: "unwind" }), good({ market: ABOVE }), good({ market: UNKNOWN, kind: "unwind" })];
  put("pending.jsonl", lines(rest, bet, other));
  const { status, out, err } = await run(usual).finally(() => copy.write("markets.json", list));
  assert.deepEqual([status, read("pending.jsonl").map((i) => [i.id, i.kind, i.futarchy])], [0, [[rest.id, "unwind", undefined]]], out + err);
  assert.deepEqual([...out.matchAll(/^  left out  (Trade \d) is not taken: (OUT OF SCOPE): /gm)].map((m) => m.slice(1)), [["Trade 2", "OUT OF SCOPE"], ["Trade 3", "OUT OF SCOPE"]], out);
});

test("the prices of a market cannot be read now: what was decided at known ones is not traded, because nobody can say that they still stand, and a position may be left all the same", { timeout: 600_000 }, async () => {
  report();
  const [seen, unseen, end, blind] = [good(), good({ market: SNOW, prices: undefined }), good({ kind: "unwind" }), good({ kind: "unwind", market: SNOW, prices: undefined })];
  put("pending.jsonl", lines(seen, unseen, end, blind));
  rpc.down.add(100);
  const { status, out, err } = await run(usual).finally(() => rpc.down.delete(100));
  assert.equal(status, 0, out + err);
  assert.deepEqual([read("pending.jsonl").map((i) => [i.id, i.kind]), read("executed.jsonl").map((i) => [i.id, i.status, i.reason])], [[[end.id, "unwind"], [blind.id, "unwind"]], [[seen.id, "repriced", "its prices could not be read again: not traded, the next run decides again"], [unseen.id, "repriced", "no prices were recorded when it was decided: not traded, the next run decides again"]]], out);
  assert.match(out, /^  too late  direct, outcome 0, size 3 in 0x\w+ on Gnosis: its prices could not be read again: not traded, the next run decides again$/m);
});

test("the command wants to know who, since when and where, and does nothing inside a pass", { timeout: 600_000 }, async () => {
  report();
  put("pending.jsonl", lines(good()));
  const calls: Array<[string[], Record<string, string>]> = [
    [[folder, "--queued-since", since.toISOString()], {}],
    [[folder, "--agent", "opus"], {}],
    [[folder, "--agent", "opus", "--queued-since", "soon"], {}],
    [["--agent", "opus", "--queued-since", since.toISOString()], {}],
    [[folder, "--agent", "fable", "--queued-since", since.toISOString()], {}], // it has no wallet
    [[folder, "--agent", "nobody", "--queued-since", since.toISOString()], {}],
    [usual, { PASS_DIR: path.join(folder, "passes", PASS) }],
  ];
  const ends = await Promise.all(calls.map(([args, env]) => run(args, env)));
  ends.forEach(({ status, out, err }, i) => assert.equal(status, 2, calls[i][0].join(" ") + "\n" + out + err));
  assert.ok(!existsSync(kept(".queue")) && !existsSync(kept(".passes")));
});

test("with a limit that is missing nothing is taken over", { timeout: 600_000 }, async () => {
  report();
  put("pending.jsonl", lines(good()));
  const { out } = await run(usual, { MAX_TRADE: " " });
  assert.match(out, /left out  Trade 1 is not taken: .*limit is \$0 a trade \(MAX_TRADE\)\.\r?$/m);
  assert.deepEqual(read("pending.jsonl"), []);
});
