/** A trade of which only a part went through is told to a person and to the next pass, with what the wallet holds and the one command that ends it. */
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { factsText, type PassFacts } from "../src/pass-facts.js";
import { forPass, forPerson } from "../src/half-done.js";
import type { Executed } from "../src/queue-file.js";
import { codeCopy } from "./code-copy.js";
import { fakeAis } from "./fake-ai.js";
import { addr, fakeRpc } from "./fake-rpc.js";

const [MARKET, WALLET] = [addr(0xb1), addr(0xa1)];
const left = ["\"Yes\"", "\"No\"", "Invalid"].map((name, i) => ({ token: addr(0xc0 + i), name, amount: "3", decimals: 18 }));
const half: Executed = {
  id: "one", createdAt: "", startedAt: "2026-12-24T18:00:00.000Z", executedAt: "2026-12-24T19:00:00.000Z", agent: "opus", chain: 100, market: MARKET, outcome: 0, route: "split", size: "3", allowAdd: false, status: "partial",
  about: "Will it \"rain\"?\u001b[2A", left, rest: ["sell No"],
  steps: [{ label: "split 3 sDAI into complete sets", hashes: [], is: "done" }, { label: "sell No", hashes: [], is: "declined" }],
};

test("a person reads what was done, what was not and why, what they have now, and one command", () => {
  const text = forPerson({ e: half, has: left }, WALLET, "opus").join("\n");
  assert.match(text, /^HALF {5}A trade in "Will it 'rain'\? \[2A" on Gnosis stopped in the middle \(.+\)\.\n/, "a name that somebody wrote cannot move the cursor");
  assert.match(text, /\n {9}done {8}split 3 sDAI into complete sets\n {9}not done {4}sell No \(you said no to it in your wallet\)\n {9}you have {4}3 "Yes", 3 "No" and 3 Invalid from it\n/);
  assert.ok(text.includes("to end it   npm run unwind -- " + MARKET + " --chain 100 --expect-account " + WALLET + " --agent opus --yes\n"));
  assert.doesNotMatch(text, /!/);
  const stopped = "You said no to \"approve No\" in your wallet, so it was not sent.\u001b[2A";
  assert.match(forPerson({ e: { ...half, steps: half.steps!.slice(0, 1), stopped }, has: left }, WALLET, "opus").join("\n"), /\n {9}not done {4}sell No\n {9}why {9}You said no to "approve No" in your wallet, so it was not sent\. \[2A\n {9}you have /);
});

test("the end of a position that stopped in the middle tells what is still there", () => {
  const text = forPerson({ e: { ...half, kind: "unwind", rest: [], steps: [{ label: "merge 2 complete sets", hashes: [], is: "done" }] }, has: left.slice(0, 1) }, WALLET, undefined).join("\n");
  assert.match(text, /^HALF {5}Closing your position in /);
  assert.match(text, /\n {9}still there 3 "Yes"\n/);
  assert.ok(text.includes(" --expect-account " + WALLET + " --yes"), "a folder without agents names none");
});

test("what cannot be read is said to be that, and not to be nothing", () => {
  const unread = { e: { ...half, kind: "unwind" as const, left: undefined } };
  assert.match(forPerson(unread, WALLET, "opus").join("\n"), /\n {9}still there that could not be read just now\n {9}to end it {3}npm run unwind -- /);
  assert.match(forPass(unread), / What the wallet still holds of it could not be read just now\. Nothing repairs this by itself\. /);
});

test("it is the first fact of the next pass, which has to decide about it", () => {
  const point = forPass({ e: half, has: left });
  const facts: PassFacts = { agent: { id: "opus", name: "Opus" }, mode: "budget", wallet: WALLET, chainId: 100, limits: { minTrade: 0.5 }, spent: 0, halfDone: [point], proposals: [], markets: [] };
  const lines = factsText(facts, { root: "C:\\bot", report: "C:\\bot\\report.md", minutes: 90, now: new Date() }).split("\n").filter(Boolean);
  assert.equal(lines[1], point);
  assert.match(point, /^- \*\*HALF DONE: decide about this first\.\*\* A trade that was sent for you before \(split outcome 0, size 3\) in "Will it 'rain'\? \[2A" \(`0x\S+`\) stopped in the middle at 2026-12-24T18:00:00\.000Z\. Done: split 3 sDAI into complete sets\. Not done: sell No \(the person said no to it in the wallet\)\. Because of it the wallet holds 3 "Yes", 3 "No" and 3 Invalid, which is not the position that was decided\./);
  assert.ok(point.includes("`npm run queue -- add-unwind " + MARKET + " --chain 100`"));
  assert.ok(forPass({ e: { ...half, steps: [], stopped: "the PC went off, or its program was ended" }, has: left }).includes(" Not done: sell No. Why it stopped: the PC went off, or its program was ended. Because of it the wallet holds "));
  // the AI has not said no to anything, and has no wallet to look into
  assert.ok(forPass({ e: { ...half, steps: [], stopped: "You said no to \"approve No\" in your wallet, so it was not sent." }, has: left }).includes(" Why it stopped: The person said no to \"approve No\" in the wallet, so it was not sent. Because "));
  assert.ok(forPass({ e: { ...half, steps: [], stopped: "Your wallet did not say whether it has sent \"split 3\": HTTP request failed." }, has: left }).includes(" Why it stopped: The person's wallet did not say whether it has sent \"split 3\": HTTP request failed. Because "));
  assert.deepEqual(factsText({ ...facts, halfDone: undefined }, { root: "", report: "", minutes: 1, now: new Date() }).includes("HALF DONE"), false);
});

test("it is told until somebody has decided about it, and only while the wallet still holds something of it", { timeout: 900_000 }, async () => {
  const SDAI = addr(0x5da1), copy = codeCopy(), rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } });
  const folder = "agents/opus/", ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
  const record = (id: string, over: Partial<Executed> = {}): Executed => ({ ...half, id, startedAt: ago(5), executedAt: ago(5), ...over });
  const all = 'a: "Yes","No",Invalid';
  const pass = (hours: number, chain: number) => folder + ".passes/" + ago(hours).replace(/[:.]/g, "-") + "-chain" + chain + "/report.md";
  const looked = pass(2, 100), wanted = (status: Executed["status"]) => record("b", { status, left: undefined, kind: "unwind", pass: path.basename(path.dirname(looked)), createdAt: ago(2), executedAt: ago(1) });
  type Case = { why: string; lines: Executed[]; chain?: number; reports?: string[]; aside?: boolean; told: string[] };
  /** each case in its turn, in one program: what is in the record, which passes have written a report, and what is told */
  const check = async (env: Record<string, string>, cases: Case[]) => {
    copy.write("cases.json", JSON.stringify(cases));
    const r = await copy.start("who-is-told", [], { ...env, SEER_BOT_HOME: path.join(copy.root, "home") });
    assert.deepEqual(JSON.parse(r.out.trim().split("\n").at(-1) || "null") ?? r.err, cases.map((c) => [c.why, c.told]));
  };
  try {
    copy.write(".env", "BOT_MODE=budget\nAGENTS=opus\n");
    copy.write(folder + "agent.json", JSON.stringify({ wallet: WALLET }));
    copy.write(
      "src/who-is-told.ts",
      `import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { halfDone } from "./half-done.js";
import { ROOT } from "./paths.js";
process.chdir(ROOT);
const said = [];
mkdirSync("agents/opus/.queue", { recursive: true });
for (const c of JSON.parse(readFileSync("cases.json", "utf8"))) {
  writeFileSync("agents/opus/.queue/executed.jsonl", c.lines.map((l) => JSON.stringify(l) + "\\n").join(""));
  rmSync("agents/opus/.passes", { recursive: true, force: true });
  for (const f of c.reports ?? []) {
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, "# Report");
    writeFileSync(path.join(path.dirname(f), "result.json"), JSON.stringify({ status: "finished", ...(c.aside ? { setAsideAt: new Date().toISOString() } : {}) }));
  }
  said.push([c.why, (await halfDone("${WALLET}", "opus", c.chain)).map((h) => h.e.id + ": " + (h.has?.map((x) => x.name).join() ?? "cannot be read"))]);
}
console.log(JSON.stringify(said));
`,
    );
    // two markets that can be read: of the first the wallet holds "No", of the second nothing
    const [holds, empty] = [addr(0xb3), addr(0xb4)];
    for (const m of [holds, empty]) rpc.market(100, m);
    rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "10", ...Object.fromEntries(left.map((h) => [h.token, "3"])), [addr(0xb3 * 100 + 2)]: "2" } });
    const gone = left.map((h, i) => ({ ...h, token: addr(0xd0 + i) }));
    await check(rpc.env, [
      { why: "a part went through", lines: [record("a")], told: [all] },
      { why: "on this chain", lines: [record("a")], chain: 100, told: [all] },
      { why: "on another chain", lines: [record("a")], chain: 10, told: [] },
      { why: "nobody knows what was still to come", lines: [record("a"), record("b", { status: "unverified", market: addr(0xb2) })], told: [all, all.replace("a:", "b:")] },
      { why: "a later trade there failed, which changes nothing", lines: [record("a"), record("b", { status: "failed", left: undefined })], told: [all] },
      { why: "a later trade there went through", lines: [record("a"), record("b", { status: "done", left: undefined, kind: "unwind", createdAt: ago(3), executedAt: ago(2) })], told: [] },
      { why: "one there that was decided together with it went through", lines: [record("a", { createdAt: ago(6) }), record("b", { status: "done", left: undefined, createdAt: ago(6), executedAt: ago(4) })], told: [all] },
      { why: "after two weeks somebody has decided to leave it", lines: [record("a", { startedAt: ago(24 * 15), executedAt: ago(24 * 15) })], told: [] },
      { why: "the next run collects the rest of a redemption by itself", lines: [record("a", { kind: "redeem" })], told: [] },
      { why: "it would go into a command that somebody copies", lines: [record("a", { market: "0x1 --yes & calc" })], told: [] },
      { why: "one pass before it, and one on another chain", lines: [record("a")], reports: [pass(8, 100), pass(3, 10)], told: [all] },
      { why: "a pass has looked since", lines: [record("a")], reports: [looked], told: [] },
      { why: "a pass has looked since, and the cycle has set aside what it decided", lines: [record("a")], reports: [looked], aside: true, told: [all] },
      { why: "a pass wanted to end it, and that was never sent", lines: [record("a"), wanted("stale")], reports: [looked], told: [all] },
      { why: "a pass wanted to end it, and that did not work", lines: [record("a"), wanted("failed")], reports: [looked], told: [all] },
      { why: "a pass wanted to end it, and the person said no", lines: [record("a"), wanted("declined")], reports: [looked], told: [] },
      { why: "it is known only since then", lines: [record("a", { askedAt: ago(1) })], reports: [pass(2, 100)], told: [all] },
      { why: "one kind of token is still there", lines: [record("a", { left: [gone[0], left[1], gone[2]] })], told: ['a: "No"'] },
      { why: "nothing of it is there any more", lines: [record("a", { left: gone })], told: [] },
      { why: "what was left of a position could not be read when its end stopped, and now it can", lines: [holds, empty].map((market, i) => record("ab"[i], { market, kind: "unwind", left: undefined })), told: ['a: "No"'] },
      { why: "and still cannot be read", lines: [record("a", { kind: "unwind", left: undefined })], told: ["a: cannot be read"] },
      { why: "a part of its end went through, and nothing was left", lines: [record("a", { market: holds, kind: "unwind", left: [] })], told: [] },
    ]);
    // where a person looks: under its agent, and in the count of what a pass wanted
    const look = ago(5).replace(/[:.]/g, "-") + "-chain100";
    copy.write(folder + ".queue/executed.jsonl", [record("a", { pass: look }), record("b", { pass: look, status: "done", left: undefined, market: addr(0xb2) })].map((e) => JSON.stringify(e) + "\n").join(""));
    copy.write(folder + ".passes/" + look + "/result.json", JSON.stringify({ chain: 100, startedAt: ago(5), endedAt: ago(4.5), exitedAt: ago(4.5), status: "finished", exitCode: 0 }));
    copy.write("src/summary.ts", 'import { tradesOf } from "./agent-news.js";\nconsole.log(JSON.stringify(tradesOf("opus", process.argv[2])));\n');
    assert.deepEqual(JSON.parse((await copy.start("summary", [look], rpc.env)).out), ["1 trade sent", "1 trade only half done, because it stopped in the middle"]);
    const env = { ...fakeAis(path.join(copy.root, "ai"), { claude: { version: "999.0.0" } }).env, ...rpc.env }, status = await copy.start("status", [], env);
    assert.match(status.out.replace(/\r/g, ""), /\nOpus {2,}[\s\S]+\nHALF {5}A trade in "Will it 'rain'\? \[2A" on Gnosis stopped in the middle \([^)]+\)\.\n {9}done {8}split 3 sDAI into complete sets\n/, status.out + status.err);
    assert.doesNotMatch(status.out, /CLOCK/);
    // and that no trade is sent, because the clock of this PC is wrong
    const behind = await copy.start("status", [], { ...env, CLOCK_AHEAD: String(-3 * 3600) }, "wrong-clock.ts");
    assert.match(behind.out, /^CLOCK {4}The clock of this PC is 3 hours behind\. Set it right: in Windows that is Settings, Time & language, Date & time, Sync now\. Until then no trade is sent\.\r?$/m, "exit code " + behind.status + ": " + behind.out + behind.err);
    // and on GitHub, where the page of a run stays as it is: a later one says what became of the trades whose end nobody had seen
    const early = { createdAt: ago(6), title: "Buy \"Yes\" (outcome 0)", usd: 3 }, ends = (["done", "partial", "unverified", "failed", "stale"] as const).map((status) => record(status, { ...early, status }));
    copy.write(folder + ".queue/executed.jsonl", [...ends, record("late", { ...early, status: "done", usd: 2, askedAt: ago(1) }), record("known before", { ...early, status: "done" }), record("of this run", { status: "done", createdAt: ago(3), askedAt: ago(1) })].map((e) => JSON.stringify(e) + "\n").join(""));
    copy.write(folder + ".queue/pending.jsonl", [record("waits", { ...early, kind: "unwind", sets: "2" }), record("not begun", { ...early, startedAt: undefined })].map((e) => JSON.stringify(e) + "\n").join(""));
    copy.write("src/earlier.ts", 'import { foundOut } from "./agent-news.js";\nconsole.log(JSON.stringify(foundOut("opus", process.argv[2], (id) => !["late", "known before", "not begun"].includes(id)).map((t) => [t.chain, t.what, t.usd ?? 0, t.became])));\n');
    const market = "\"Will it 'rain'? [2A\"", buy = "Buy \"Yes\" (outcome 0) in " + market;
    assert.deepEqual(JSON.parse((await copy.start("earlier", [ago(4)], rpc.env)).out), [
      [100, buy, 3, "It went through"],
      [100, buy, 0, "Only a part of it went through"],
      [100, buy, 0, "Nobody can tell whether all of it went through, and it is not sent again"],
      [100, buy, 0, "Nothing of it went through"],
      [100, buy, 0, "Nothing of it was sent"],
      [100, buy, 2, "It went through"],
      [100, "Leave " + market + " (this time at most 2 of each outcome)", 0, "Nobody can tell yet whether it went through. The next run looks again"],
    ]);
    copy.write(folder + ".queue/pending.jsonl", "");
    // better told once too often
    await check({ RPC_URL_100: "http://127.0.0.1:9/" }, [{ why: "nobody can say what the wallet holds", lines: [record("a", { left: gone })], told: [all] }]);
  } finally {
    await rpc.close();
    copy.remove();
  }
});
