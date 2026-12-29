/** `fleet` as it is typed, on a made-up chain that keeps books (fake-tree.ts), and its trades made one after the other. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { codeCopy } from "./code-copy.js";
import type { End, Tree } from "./fake-tree.js";

const copy = codeCopy();
test.after(() => copy.remove());
const KEY = generatePrivateKey(), ME = privateKeyToAddress(KEY), at = (n: number) => "0x" + n.toString(16).padStart(40, "0");
const budget = { BOT_MODE: "budget", PRIVATE_KEY: KEY, MAX_TRADE: "50", MAX_DAILY: "200", BANKROLL_MAX: "500" };

type Ran = { status: number | null; out: string; err: string; end: End };
let runs = 0;
async function run(script: "fleet" | "trade-run", args: string[], tree: Omit<Tree, "wallet">, env: Record<string, string> = budget): Promise<Ran> {
  const file = path.join(copy.root, "end-" + ++runs);
  const r = await copy.start(script, args, { FAKE_TREE: JSON.stringify({ wallet: ME, ...tree }), FAKE_TREE_END: file, LIQUIDITY_WALLET: ME, SEER_SPEND_LEDGER: file + ".spend", SEER_BOT_HOME: file + ".keys", ...env }, "fake-tree.ts");
  return { ...r, end: existsSync(file) ? JSON.parse(readFileSync(file, "utf8").trim().split("\n")[0]) : { sent: [], has: {} } };
}
/** the command, with a file of these markets next to the code */
function fleet(spec: object | string, tree: Omit<Tree, "wallet">, args: string[] = ["--bankroll", "100"], env?: Record<string, string>): Promise<Ran> {
  const name = "fleet-" + ++runs + ".json";
  // PowerShell writes a mark in front of a text
  copy.write(name, "\uFEFF" + (typeof spec === "string" ? spec : JSON.stringify(spec)));
  return run("fleet", [path.join(copy.root, name), "--chain", "100", ...args], tree, env);
}
const tries = (out: string) => [...out.matchAll(/^TRY {6}npm run trade -- (.*) --dry-run$/gm)].map((m) => m[1].match(/"[^"]*"|\S+/g)!.map((a) => a.replaceAll('"', "")));
const label = "the vote is not held", held = { n: 1, name: "Is it built?", outcomes: ["Yes", "No"] }, who = { n: 2, name: "Who builds it?", outcomes: ["A", "B"] };
const world: Omit<Tree, "wallet"> = { markets: [held, who], pools: [{ of: [1, 0], price: 0.4 }, { of: [1, 1], price: 0.55 }, { of: [2, 0], price: 0.45 }, { of: [2, 1], price: 0.5 }], has: { money: 100 } };
const spec = { commonFactor: { label, probability: 0.1, resolvesTo: "invalid" }, markets: [{ ref: at(1), own: { "0": 0.8 }, weight: 1 }, { ref: at(2), own: [0.1, 0.9, 0], weight: 1, resolvesTo: 1 }] };

test("two markets on one event: the common factor is in the numbers once, the trades fit under one limit, and trade takes the lines as they are", async () => {
  const f = await fleet(spec, world);
  assert.equal(f.status, 0, f.err + f.out);
  assert.match(f.out, /^COMMON {3}"the vote is not held" happens in 10% of all cases by your word, and then Invalid wins in market 1 and "B" wins in market 2\.$/m);
  assert.match(f.out, /^ +Everything here together may lose at most 50 sMONEY \(50%\)\.$/m);
  assert.match(f.out, /^PLAN {5}2 trades, to be made in this order, expected to gain \$[\d.]+ after gas\. Together they take at most [\d.]+ sMONEY out of the wallet and can lose [\d.]+\.$/m);
  const lines = tries(f.out);
  assert.equal(lines.length, 2);
  assert.match(lines[0].join(" "), new RegExp("^" + at(1) + " --chain 100 --outcome 0 --route \\w+ --size \\S+ --own 0=0\\.72,invalid=0\\.1 --weight 1 --bankroll 100 --expect-account 0x"));
  assert.match(lines[1].join(" "), new RegExp("^" + at(2) + " --chain 100 --outcome \\d --route \\w+ --size \\S+ --own 0=0\\.09,1=0\\.91,invalid=0 --weight 1 "));
  for (const line of lines) {
    const t = await run("trade-run", [...line, "--dry-run"], world);
    assert.equal(t.status, 0, t.err + t.out);
  }
  // what the second market pays then is counted from what was bought, and the first one loses all that it cost
  const [, first, second] = f.out.match(/^IF IT HAPPENS \("the vote is not held"\), this plan \w+ [\d.]+ sMONEY:\n {2}trade 1 (.*)\n {2}trade 2 (.*)$/m)!;
  assert.match(first, /^(does not keep Invalid, which wins then, and loses|keeps Invalid, which wins then, and gains) [\d.]+$/);
  assert.match(second, /^keeps "B", which wins then, and gains [\d.]+$/);
  const trade2 = f.out.slice(f.out.indexOf("\n2. ")), cost = Number(trade2.match(/^COSTS {4}([\d.]+) /m)![1]), tokens = Number(trade2.match(/ for ([\d.]+) tokens/)![1]);
  assert.ok(Math.abs(Number(second.match(/[\d.]+$/)![0]) - (tokens - cost)) < 0.02 * tokens, second + " " + tokens + " " + cost);
});

test("all trades together stay under --max-total, with what the wallet can lose there already", async () => {
  const lost = (out: string) => Number(out.match(/^PLAN .* can lose ([\d.]+)\.$/m)?.[1] ?? 0);
  const [free, tight, holding] = await Promise.all([fleet(spec, world), fleet(spec, world, ["--bankroll", "100", "--max-total", "0.08"]), fleet(spec, { ...world, has: { money: 100, "1.0": 5 } }, ["--bankroll", "100", "--max-total", "0.08"])]);
  assert.ok(lost(free.out) > 9, free.out);
  assert.ok(lost(tight.out) > 0 && lost(tight.out) <= 8, tight.out + tight.err);
  assert.match(tight.out, /All trades together may lose no more than 8 sMONEY: |^ +Everything here together may lose at most 8 sMONEY \(8%\)\.$/m);
  assert.match(holding.out, /^ +Everything here together may lose at most 8 sMONEY \(8%\), and 2 of that can be lost already with what the wallet holds\.$/m);
  assert.ok(lost(holding.out) <= 6, holding.out + holding.err);
  const loose = await fleet(spec, world, ["--bankroll", "100", "--max-total", "0.9"]);
  assert.deepEqual([loose.status, loose.err.trim()], [2, "--max-total can only be made smaller than 0.5 in a bot that trades by itself, not 0.9: leave it out."]);
});

test("markets under two outcomes of one parent share one mint, also when they are traded one after the other", async () => {
  const parent = { n: 6, name: "Which way?", outcomes: ["Left", "Right", "Back"] }, left = { n: 7, name: "Who goes left?", outcomes: ["A", "B"], parent: 6, slot: 0 }, right = { ...left, n: 8, name: "Who goes right?", slot: 1 };
  const tree: Omit<Tree, "wallet"> = { markets: [parent, left, right], pools: [{ of: [6, 0], price: 0.45 }, { of: [6, 1], price: 0.4 }, { of: [7, 0], price: 0.4, against: [6, 0] }, { of: [8, 0], price: 0.4, against: [6, 1] }], has: { money: 100 } };
  const plan = () => fleet({ markets: [7, 8].map((n) => ({ ref: at(n), own: { "0": 0.7 }, weight: 0.6 })) }, tree), strange = await plan();
  assert.match(strange.out, /^NOTE {5}market 1 is not on the bot's list, and a trade looks only there for other markets that took a part of the same complete sets\. .* or it is refused, because what went into the others looks lost\. A person puts markets on that list: npm start$/m, strange.out + strange.err);
  // on the list it is known, and the queue takes no other market
  copy.write("markets.json", JSON.stringify({ markets: [7, 8].map((n) => ({ ref: at(n), chain: 100, address: at(n), kind: "market", site: "address", name: "", active: true, addedAt: "" })) }));
  const f = await plan(), lines = tries(f.out);
  assert.equal(f.status, 0, f.err + f.out);
  assert.equal(lines.length, 2, f.out);
  assert.doesNotMatch(f.out, /not on the bot's list/);
  const needs = Number(f.out.match(/Together they take at most ([\d.]+) sMONEY/)![1]), sizes = lines.map((l) => Number(l[l.indexOf("--size") + 1]));
  assert.ok(Math.abs(needs - Math.max(...sizes)) < 0.01, "one token of each outcome comes out of one set: " + needs + " " + sizes);
  // each can lose what it costs, and both come out of the same sets: no more than what is put in can be gone
  const lose = Number(f.out.match(/^PLAN .* can lose ([\d.]+)\.$/m)![1]);
  assert.ok(lose <= needs + 0.001 && lose > 0.99 * needs, "it takes " + needs + " and can lose " + lose);
  const one = await run("trade-run", [...lines[0], "--yes"], tree);
  assert.equal(one.status, 0, one.err + one.out);
  const two = await run("trade-run", [...lines[1], "--yes"], { ...tree, has: one.end.has });
  assert.equal(two.status, 0, two.err + two.out);
  assert.ok(Math.abs(100 - two.end.has.money - needs) < 0.01, "both together took what the plan said: " + two.end.has.money);
  // and what the plan says of each is what that trade says when its turn comes
  const money = (out: string) => [...out.matchAll(/^MONEY {4}(.*(?:\n {9}.*)*)/gm)].map((m) => m[1]), planned = money(f.out), said = [one, two].map((r) => money(r.out)[0]);
  assert.equal(planned[0], said[0]);
  assert.match(planned[1], /^After the trades above, (?:no|[\d.]+ sMONEY of) new money leaves the wallet/);
  assert.equal(planned[1].replace("After the trades above, ", "").replace(/^no /, "No ").replaceAll(" by then ", " already "), said[1]);
  const fresh = planned.map((x) => Number(/^(?:After the trades above, )?([\d.]+) sMONEY of new money/.exec(x)?.[1] ?? 0));
  assert.ok(Math.abs(fresh[0] + fresh[1] - needs) < 0.01, "in all " + needs + ", one by one " + fresh);
  assert.doesNotMatch(two.out, /ATTENTION|a bet of its own/);
  // a bet of its own on the second outcome is none of that, and stays
  const bet = await run("trade-run", [...lines[1], "--dry-run"], { ...tree, has: { money: 100, "6.1": 10 } });
  assert.match(bet.out, /The wallet also holds 10 "Right" tokens of "Which way\?" as a bet of its own\. It is left as it is/);
});

test("what is wrong with the file is said for all markets at once, and nothing is planned", async () => {
  const proposal = { n: 9, name: "Who leads it?", outcomes: ["Ann", "Bob", "Cy"], prices: "gold in money" as const }, tree = { ...world, markets: [...world.markets, proposal] };
  const none = await fleet({ ...spec, markets: [{ ref: at(1) }, { ref: at(2), own: [0.5, 0.9, 0] }, { ref: at(1), own: { "0": 0.5 } }] }, tree);
  assert.equal(none.status, 2, none.out);
  assert.match(none.err, /^Nothing was planned\. This has to be changed in the file:\n {2}market 1: No numbers were given\. Give the chance of each outcome, .*\n {2}market 2: Your numbers add up to 1\.4, and all outcomes together pay 1: make them smaller\.\n/);
  const odd = await fleet({ commonFactor: { label, probability: 0.1 }, markets: [{ ref: at(1), own: { "0": 0.7 } }, { ref: at(1), own: { "0": 0.5 } }] }, tree);
  assert.match(odd.err, /market 1: The file does not say what wins here when "the vote is not held" happens\./);
  const twice = await fleet({ markets: [{ ref: at(1), own: { "0": 0.7 } }, { ref: at(1), own: { "0": 0.5 } }, { ref: at(9), own: { "0": 0.5 } }] }, tree);
  assert.deepEqual([twice.status, twice.err.trim()], [2, "Nothing was planned. This has to be changed in the file:\n  market 3: it is a futarchy proposal, and each of those is planned by itself: npm run plan -- " + at(9) + " --chain 100"]);
  const again = await fleet({ markets: [{ ref: at(1), own: { "0": 0.7 } }, { ref: at(1), own: { "0": 0.5 } }] }, tree);
  assert.deepEqual([again.status, again.err.trim()], [2, "Nothing was planned. This has to be changed in the file:\n  market 2: it is market 1 once more: give it once."]);
  const usage = await run("fleet", [], tree);
  assert.equal(usage.status, 2);
  assert.match(usage.err, /^usage: npm run fleet -- <file\.json> .*\n.*\n +\{ "commonFactor"/);
});
