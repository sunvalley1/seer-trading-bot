/** Whoever keeps a trade for later hears the same about its money as `trade` says and sends: both as programs of their own, on a made-up chain that keeps books (fake-tree.ts). */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import type { Kept } from "../src/one-trade.js";
import { codeCopy } from "./code-copy.js";
import type { Tree } from "./fake-tree.js";

const copy = codeCopy();
test.after(() => copy.remove());
/** what the queue does with an item, in a few lines */
copy.write("src/kept.ts", `import "./env.js";
import { getPublicClient } from "./clients.js";
import { readCommand } from "./estimate.js";
import { marketFromArgs } from "./market-ref.js";
import { keptTrade } from "./one-trade.js";
import { oddReasons, REASONS, reasonsIn } from "./reasons.js";
const typed = readCommand(process.argv.slice(2), { ...REASONS, values: [...REASONS.values, "outcome", "route", "size"] }), item = JSON.parse(JSON.stringify({ outcome: Number(typed.outcome), route: typed.route, size: typed.size, reasons: reasonsIn(typed) }));
if (oddReasons(item.reasons)) throw new Error(oddReasons(item.reasons));
const found = await marketFromArgs(typed._[0], typed), args = { ...readCommand(item.reasons, REASONS), outcome: String(item.outcome), route: item.route, size: item.size };
console.log(JSON.stringify(await keptTrade(getPublicClient(found.chainId) as never, found, args, process.env.LIQUIDITY_WALLET as never || undefined).catch((e) => ({ why: e.message })), (_, v) => (typeof v === "bigint" ? String(v) : v)));
process.exit(0);
`);
const KEY = generatePrivateKey(), ME = privateKeyToAddress(KEY), at = (n: number) => "0x" + n.toString(16).padStart(40, "0"), budget = { BOT_MODE: "budget", PRIVATE_KEY: KEY, MAX_TRADE: "50", MAX_DAILY: "100", BANKROLL_MAX: "500" };

let runs = 0;
async function run(script: "kept" | "trade-run", n: number, tree: Omit<Tree, "wallet">, args: string[], env: Record<string, string> = {}): Promise<{ status: number | null; out: string; err: string; spent: Array<{ usd: number }> }> {
  const file = path.join(copy.root, "end-" + ++runs), ledger = file + ".spend";
  const r = await copy.start(script, [at(n), "--chain", "100", ...args], { FAKE_TREE: JSON.stringify({ wallet: ME, ...tree }), FAKE_TREE_END: file, LIQUIDITY_WALLET: ME, SEER_SPEND_LEDGER: ledger, SEER_BOT_HOME: ledger + ".keys", BOT_MODE: "approve", ...env }, "fake-tree.ts");
  return { ...r, spent: existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [] };
}
const kept = async (...[n, tree, args, env]: [number, Omit<Tree, "wallet">, string[], Record<string, string>?]): Promise<Kept & { why?: string }> => {
  const r = await run("kept", n, tree, args, env);
  assert.equal(r.status, 0, r.err + r.out);
  return JSON.parse(r.out);
};
/** The lines under a head of nine letters. */
const block = (text: string, head: string): string[] => {
  const lines = text.split("\n").map((l) => l.trimEnd()), from = lines.findIndex((l) => l.startsWith(head)), out: string[] = [];
  for (let i = from; i >= 0 && (i === from || lines[i]?.startsWith(" ".repeat(9))); i++) out.push(lines[i].slice(9));
  return out;
};
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9 * Math.max(1, b), a + " is not " + b);

const rain = { n: 1, name: "Does it rain?", outcomes: ["Yes", "No"] }, wet = { n: 2, name: "Who gets wet?", outcomes: ["A", "B"], parent: 1, slot: 0 };
const pools: Tree["pools"] = [{ of: [1, 0], price: 0.4 }, { of: [1, 1], price: 0.57 }, { of: [2, 0], price: 0.3, against: [1, 0] }, { of: [2, 1], price: 0.65, against: [1, 0] }], both: Tree["pools"] = [...pools, { of: [2, 0], price: 0.12 }];
const buy = (size: string) => ["--outcome", "0", "--route", "direct", "--size", size];

test("below another market: a bet above stays out of it, the rest of a set does not, and what is said is what trade says and writes down", async () => {
  const cases: Array<[Tree["has"], string[], number, Tree["pools"]?]> = [
    // three "Yes" are a bet of their own; three whole sets are nothing but money
    [{ money: 100, "1.0": 3 }, buy("2"), 2],
    [{ money: 100, "1.0": 3 }, [...buy("2"), "--use-held"], 0],
    [{ money: 100, "1.0": 3, "1.1": 3, "1.2": 3 }, buy("5"), 2],
    [{ money: 100, "1.0": 3, "1.1": 3, "1.2": 3 }, ["--outcome", "1", "--route", "fade", "--size", "3"], 0],
    // in pools against the root's money the token above is of no use
    [{ money: 100, "1.0": 3, "1.1": 3, "1.2": 3 }, [...buy("2"), "--pools", "root", "--own", "0=0.7", "--parent-value", "0.4", "--weight", "1"], 2, both],
  ];
  await Promise.all(cases.map(async ([has, args, amount, some = pools]) => {
    const tree = { markets: [rain, wet], pools: some, has }, [k, r] = await Promise.all([kept(2, tree, args), run("trade-run", 2, tree, [...args, "--dry-run"])]);
    assert.equal(k.why, undefined);
    assert.equal(r.status, 0, r.out + r.err);
    near(k.amount, amount);
    near(k.usd, 1.25 * amount);
    assert.deepEqual([k.name, k.symbol, k.title, k.pays, k.money], ["Who gets wet?", "sMONEY", block(r.out, "TRADE")[0], block(r.out, "PAYS"), block(r.out, "MONEY")]);
    near(k.prices[0], some === both ? 0.12 : 0.3);
  }));
  // sent, the record of the day has the same dollars
  const tree = { markets: [rain, wet], pools, has: { money: 100, "1.0": 3 } }, [k, sent, nobody] = await Promise.all([kept(2, tree, buy("2"), budget), run("trade-run", 2, tree, [...buy("2"), "--yes"], budget), kept(2, { ...tree, has: { "1.0": 3, "1.1": 3, "1.2": 3 } }, buy("2"), { LIQUIDITY_WALLET: "" })]);
  assert.equal(sent.status, 0, sent.out + sent.err);
  near(k.usd, sent.spent[0].usd);
  near(k.one!.usd, 1.25);
  assert.deepEqual([nobody.why, nobody.amount], [undefined, 2], "nobody said whose wallet it is, so nothing is there");
  // too little to be worth anybody's time: kept by nobody, and made by a person who types it all the same
  const little = { ...tree, has: { money: 100 } }, [no, typed] = await Promise.all([kept(2, little, buy("0.3")), run("trade-run", 2, little, [...buy("0.3"), "--dry-run"])]);
  assert.match(no.why!, /^REFUSED {2}This trade puts in \$0\.37, and \$0\.50 is the least for a trade \(MIN_TRADE\)\./);
  assert.equal(typed.status, 0, typed.out + typed.err);
}); // prettier-ignore

test("a trade that is not possible now is not kept: the reason is the one of trade", async () => {
  const tree = { markets: [rain, wet], pools: both, has: { money: 100 } };
  const cases: Array<[number, Omit<Tree, "wallet">, string[], RegExp]> = [
    [2, tree, buy("2"), /^This market has pools against .* say which ones, --pools parent or --pools root\./],
    [2, tree, ["--outcome", "0", "--route", "buy", "--size", "2"], /^--route buy is for futarchy proposals\. This market takes --route direct, split or fade\./],
    [2, { ...tree, pools: pools.slice(0, 2) }, buy("2"), /^REFUSED {2}Nobody has made a pool for this market/],
    [2, tree, [...buy("2"), "--pools", "parent", "--own", "0=70%"], /"70%" is a percentage: write it as a part of 1, 0\.7/],
    [2, tree, [...buy("0.0000000000000000001"), "--pools", "parent"], /less than the smallest part that sMONEY has/],
  ];
  await Promise.all(cases.map(async ([n, t, args, why]) => assert.match((await kept(n, t, args)).why ?? "", why)));
});

test("a proposal: what a case has of it already is no new money, and a sale counts what it sells", async () => {
  const vote = { n: 2, name: "Who leads it?", outcomes: ["Ann", "Bob", "Cy"], prices: "gold in money" as const }, tree: Omit<Tree, "wallet"> = { markets: [vote], pools: [{ of: "gold", price: 2 }, { of: [2, 0], price: 2 }, { of: [2, 1], price: 1.6 }], has: { money: 100, gold: 10, "2.0 paid": 4 } };
  for (const [args, amount, symbol] of [[["--outcome", "0", "--route", "buy", "--size", "10"], 6, "sMONEY"], [["--outcome", "1", "--route", "sell", "--size", "3"], 3, "GOLD"]] as Array<[string[], number, string]>) {
    const [k, r] = await Promise.all([kept(2, tree, args, budget), run("trade-run", 2, tree, [...args, "--yes"], budget)]);
    assert.equal(r.status, 0, r.out + r.err);
    near(k.amount, amount);
    near(k.usd, r.spent[0].usd);
    assert.deepEqual([k.name, k.symbol, k.title, k.pays, k.money], ["Who leads it?", symbol, block(r.out, "TRADE")[0], block(r.out, "PAYS"), block(r.out, "MONEY")]);
    assert.deepEqual(k.prices.map((x) => (x == null ? x : Number(x.toFixed(9)))), [2, 1.6, null]);
  }
  assert.match((await kept(2, tree, ["--outcome", "0", "--route", "split", "--size", "1"])).why!, /^This is a futarchy proposal: it takes --route buy /);
});
