/** `trade` and `unwind` as they are typed, each in a process of its own, against a market of the fake node. */
import assert from "node:assert/strict";
import test from "node:test";
import { codeCopy } from "./code-copy.js";
import type { FakeMarket } from "./fake-market.js";

const copy = codeCopy();
test.after(() => copy.remove());
const MARKET = "0x00000000000000000000000000000000000aa4e7";
const WALLET = "0x00000000000000000000000000000000000a11ce";
const e18 = (x: number) => String(BigInt(x) * 10n ** 18n);
const run = (script: string, m: Partial<FakeMarket>, ...args: string[]) => copy.run(script, [MARKET, "--chain", "10", "--account", WALLET, "--dry-run", ...args], { FAKE_MARKET: JSON.stringify({ chain: 10, ...m }) }, "fake-market.ts");
const steps = (out: string) => [...out.matchAll(/^ {2}(?:ok|REVERTS) +(.*)$/gm)].map((x) => x[1]);
/** the lines from STAYS on */
const stays = (out: string) => (/^STAYS {4}(.*(?:\n {9}.*)*)/m.exec(out)?.[1] ?? "").split("\n").filter(Boolean).map((l) => l.trim());

test("a crumb of a token does not stand in the way of an exit", () => {
  const beside = run("unwind", { outcomes: [{ name: "Yes", held: e18(10), pool: {} }, { name: "No", held: "5", pool: {} }, { name: "Invalid" }] });
  assert.equal(beside.status, 0, beside.err);
  assert.deepEqual([steps(beside.out), stays(beside.out)], [["approve Yes -> Uniswap v3 router", "sell 10.00 Yes"], []]);
  const over = run("unwind", { outcomes: [{ name: "Yes", held: e18(10), pool: {} }, { name: "No", held: e18(10).slice(0, -1) + "5", pool: {} }, { name: "Invalid", held: e18(10) }] });
  assert.equal(over.status, 0, over.err);
  assert.deepEqual([steps(over.out).at(-1), stays(over.out)], ["merge 10.0000 complete sets into CASH", []]);
});

test("what one pool cannot take stays in the wallet by name, and the rest still goes out", () => {
  const thin = { price: 0.3, from: 0.29, money: 1 };
  const both = run("unwind", { outcomes: [{ name: "Yes", held: e18(10), pool: {} }, { name: "No", held: e18(5000), pool: thin }, { name: "Invalid" }] });
  assert.equal(both.status, 0, both.err);
  assert.deepEqual([steps(both.out).slice(-2), stays(both.out)], [["sell 10.00 Yes", "sell 0.07 No"], ['4999.9302 "No": its pool takes no more within 15% of its price']]);
  // bought directly, so there is no Invalid and no set to count: --sets holds for what is sold all the same
  const step = run("unwind", { outcomes: [{ name: "Yes", pool: {} }, { name: "No", held: e18(5000), pool: thin }, { name: "Invalid" }] }, "--sets", "0.01");
  assert.deepEqual([steps(step.out).at(-1), stays(step.out)], ["sell 0.01 No", ['4999.9900 "No": over what --sets allows this time']]);
});

test("an exit far below the pools' own prices is refused, unless a person accepts it", () => {
  const market = (pool: object): Partial<FakeMarket> => ({ outcomes: [{ name: "Yes", held: e18(100), pool }, { name: "No", pool: {} }, { name: "Invalid" }] }), thin = market({ money: 20 });
  // as much as goes within the limit
  assert.deepEqual([steps(run("unwind", thin).out).at(-1), steps(run("unwind", thin, "--max-slippage", "0.9").out).at(-1)], ["sell 8.31 Yes", "sell 100.00 Yes"]);
  // nobody has money at the price, only below the limit
  const gap = market({ price: 0.5, from: 0.1, to: 0.3 }), no = run("unwind", gap);
  assert.equal(no.status, 3, no.out + no.err);
  assert.match(no.err, /REFUSED {2}Nothing can be sold within 15% of its pool's price, only for less\. Nothing was sent\. Whoever accepts less says how much: --max-slippage 0\.3 is 30%\./);
  assert.deepEqual([steps(no.out), steps(run("unwind", gap, "--max-slippage", "0.9").out).at(-1)], [[], "sell 100.00 Yes"]);
  // buying back a cheap outcome moves its price a lot and costs little: that is no reason to refuse
  const fade = run("unwind", { cash: e18(100), outcomes: [{ name: "Yes", pool: { price: 0.02, money: 60 } }, { name: "No", held: e18(300), pool: { price: 0.97, money: 1 } }, { name: "Invalid", held: e18(300) }] });
  assert.equal(fade.status, 0, fade.err);
  assert.ok(steps(fade.out).some((l) => /^buy back 2\d\d\.\d\d Yes$/.test(l)), fade.out);
});

test("nothing is bought back when the sets it completes return less than it costs", () => {
  const only: Partial<FakeMarket> = { cash: e18(100), outcomes: [{ name: "Yes", pool: { price: 0.6 } }, { name: "No", pool: { price: 0.6 } }, { name: "Invalid", held: e18(10) }] }, r = run("unwind", only);
  assert.deepEqual([r.status, steps(r.out), stays(r.out)], [3, [], ["10.0000 Invalid: it has no pool"]]);
  assert.match(r.err.trim(), /^NO WAY OUT now\. What is held pays when the market is settled, if its outcome does\. Then: npm run redeem -- 0x\S+ --chain 10 --expect-account 0x0+a11ce$/i);
  // each agent has a wallet of its own, and without its name the next command would not know whose this is
  assert.match(run("unwind", only, "--agent", "sol").err.trim(), / Then: npm run redeem -- 0x\S+ --chain 10 --agent sol --expect-account 0x0+a11ce$/i);
});

test("nothing of it can go: whoever asked for only one of the two ways is told of the other", () => {
  const one: Partial<FakeMarket> = { cash: e18(100), outcomes: [{ name: "Yes", held: e18(5), pool: {} }, { name: "No", pool: {} }, { name: "Invalid" }] }, r = run("unwind", one, "--merge-only");
  assert.deepEqual([r.status, steps(r.out), stays(r.out), r.err.trim()], [3, [], ['5.0000 "Yes": nothing is sold with --merge-only'], "NO WAY OUT with --merge-only. Without it what somebody buys is sold, too."]);
  const sets: Partial<FakeMarket> = { cash: e18(100), outcomes: ["Yes", "No", "Invalid"].map((name) => ({ name, held: e18(5) })) }, s = run("unwind", sets, "--sell-only");
  assert.deepEqual([s.status, steps(s.out), s.err.trim()], [3, [], "NO WAY OUT with --sell-only. Without it complete sets are put together, too."]);
  assert.equal(steps(run("unwind", sets).out).at(-1), "merge 5.0000 complete sets into CASH");
});

test("a cap that cannot be read stops the command instead of vanishing", () => {
  const held: Partial<FakeMarket> = { cash: e18(1000), outcomes: [{ name: "Yes", held: e18(1), pool: { money: 20 } }, { name: "No", pool: { money: 20 } }, { name: "Invalid" }] };
  const buy = ["--outcome", "1", "--route", "direct", "--size", "15"];
  assert.match(run("trade-run", held, ...buy).err, /REFUSED {2}the fill is \d+\.\d% worse than spot, over the 15% cap/);
  for (const [script, args] of [["trade-run", buy], ["unwind", []]] as Array<[string, string[]]>)
    for (const [name, value] of [["max-slippage", "15%"], ["max-slippage", "0,15"], ["slippage", "2"]]) {
      const r = run(script, held, ...args, "--" + name, value);
      assert.deepEqual([r.status, r.out.includes("QUOTE")], [2, false], script + " --" + name + " " + value);
      assert.match(r.err, new RegExp("--" + name + " must be a number from 0 to (1|0\\.5): for 5% write 0\\.05\\."));
    }
  for (const value of ["0", "1,5", "1e99"]) {
    const r = run("unwind", held, "--sets", value);
    assert.deepEqual([r.status, /MARKET|HELD/.test(r.out), r.err.trim()], [2, false, "--sets needs a number of tokens above 0 after it: at most so many of each outcome go this time."], "--sets " + value);
  }
});

test("a new trade is queued only where it could be made, and the end of one always", () => {
  const add = (what: "add" | "add-unwind", m: Partial<FakeMarket>, ...more: string[]) => copy.run("queue", [what, MARKET, "--chain", "10", ...more], { FAKE_MARKET: JSON.stringify({ chain: 10, ...m }), SEER_AGENT: "sol", BOT_MODE: "approve" }, "fake-market.ts");
  const list = (active: boolean) => copy.write("markets.json", JSON.stringify({ markets: [{ ref: MARKET, chain: 10, address: MARKET, kind: "market", site: "address", name: "A made-up question?", active, addedAt: "2026-12-24T00:00:00Z" }] }));
  const buy = ["--outcome", "0", "--route", "direct", "--size", "1"], bare = { outcomes: [{ name: "Yes" }, { name: "No" }, { name: "Invalid" }] }, open = { outcomes: [{ name: "Yes", pool: {} }, { name: "No", pool: {} }, { name: "Invalid" }] };
  list(true);
  const no = add("add", bare, ...buy);
  assert.deepEqual([no.status, no.out, no.err.trim()], [1, "", "NOT QUEUED: Nobody has made a pool for this market, so nothing can be traded there."]);
  assert.match(add("add-unwind", bare).out, /^queued .*: leave the position on /m);
  const yes = add("add", open, ...buy);
  assert.deepEqual([yes.status, yes.err], [0, ""]);
  assert.match(yes.out, /^queued .*: direct outcome 0 size 1 on /m);
  list(false);
  assert.match(add("add", bare, ...buy).err, /^CLOSED FOR NEW TRADES: /, "what a person decided is said first");
});

test("what costs more than it can ever pay is not bought", () => {
  const dear = run("trade-run", { cash: e18(10), outcomes: [{ name: "Yes", pool: { price: 1.2, from: 0.5, to: 2 } }, { name: "No", pool: {} }, { name: "Invalid" }] }, "--outcome", "0", "--route", "direct", "--size", "1");
  assert.equal(dear.status, 3);
  assert.match(dear.err, /REFUSED {2}this costs 1\.2\d\d\d CASH for each token, and none of them can ever pay more than 1\. So it is a sure loss\./);
});

test("looking ends in a sentence as well when the chain or the list of markets makes no sense", () => {
  for (const [script, args] of [["portfolio", ["--account", WALLET]], ["scan", ["mars"]]] as Array<[string, string[]]>) {
    const r = copy.run(script, [...args, "--chain", "5"]);
    assert.deepEqual([r.status, r.out, r.err.trim()], [2, "", 'There is no chain "5" here: 100 (Gnosis), 10 (Optimism), 8453 (Base) or 1 (Ethereum).'], script);
  }
  copy.write("markets.json", "{ half of it");
  const r = copy.run("portfolio", ["--account", WALLET, "--chain", "10", "--scope"]);
  assert.deepEqual([r.status, r.err.trim()], [1, "markets.json is damaged: it is not complete JSON. Correct it, or delete it and paste your markets again."]);
});
