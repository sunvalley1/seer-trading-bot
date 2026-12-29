/** How much money a trade may use: the wallet, what the agent works with, and the limits in dollars. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseUnits, type PublicClient } from "viem";
import type { Args } from "../src/args.js";
import type { MarketSnapshot, Wallet } from "../src/snapshot.js";
import { addr, withoutPauses } from "./fake-chain.js";
import { fakeRpc } from "./fake-rpc.js";

const folder = mkdtempSync(path.join(tmpdir(), "seer-allowance-"));
test.after(() => rmSync(folder, { recursive: true, force: true }));
Object.assign(process.env, { SEER_SPEND_LEDGER: path.join(folder, "spend.jsonl"), SEER_BOT_HOME: folder, BOT_MODE: "" });
const { meansOf, meansTyped, unpriced, ...real } = await import("../src/allowance.js"), { recordSpend, spentLastDay } = await import("../src/limits.js"), { DEFAULT_LIMITS } = await import("../src/sizing.js"), { getPublicClient } = await import("../src/clients.js");
/** nobody answers here, and nothing waits before it asks once more */
const allowanceOf: typeof real.allowanceOf = (...x) => withoutPauses(() => real.allowanceOf(...x));

/** a coin that nothing on the chain prices, and a chain that answers nothing: so every dollar here is one that was said */
const ROOT = { address: addr(0xc01), symbol: "sX", decimals: 6 }, silent = new Proxy({}, { get: () => async () => { throw new Error("nobody answers"); } }) as unknown as PublicClient; // prettier-ignore
const wallet = (cash: string) => ({ account: addr(1), held: () => parseUnits(cash, 6), native: 0n }) as unknown as Wallet;
const market = (cash?: string) => ({ chainId: 100, root: ROOT, wallet: cash === undefined ? undefined : wallet(cash) }) as unknown as Pick<MarketSnapshot, "chainId" | "root" | "wallet">;
const limits = (most?: string, trade?: string, day?: string) => {
  for (const [name, x] of [["BANKROLL_MAX", most], ["MAX_TRADE", trade], ["MAX_DAILY", day]] as const)
    if (x === undefined) delete process.env[name];
    else process.env[name] = x;
};
const two = { usd: 2, source: "a test" }, typed = (o: Partial<Args> = {}): Args => ({ _: [], ...o });

test("the wallet, the limit of a trade and that of a day, whichever is the least, in the money of the market", async () => {
  limits("50", "5", "8");
  const a = await allowanceOf(silent, market("100"), typed(), true, two);
  // $50 are 25 of them, $5 are 2.5, $8 are 4, each less one percent: the price moves until the trade is sent
  assert.deepEqual([a.cash, a.bankroll, a.one, a.all, a.left, a.limitUsd, a.source, a.notes], [100, 24.75, 2.475, 3.96, 8, 2, "a test", []]);
  for (const usd of [4, 2]) recordSpend({ chain: 100, market: addr(9), route: "direct", size: 1, usd });
  const later = await allowanceOf(silent, market("100"), typed(), true, two);
  assert.deepEqual([later.one, later.all, later.left], [0.99, 0.99, 2], "of the day's $8 are $2 left");
  // a person looks at every trade: the day has no limit
  const person = await allowanceOf(silent, market("100"), typed(), false, two);
  assert.deepEqual([person.one, person.all, person.left], [2.475, 100, undefined]);
  const poor = await allowanceOf(silent, market("1.5"), typed(), false, two);
  assert.deepEqual([poor.bankroll, poor.one, poor.all], [1.5, 1.5, 1.5]);
});

test("the figure an agent was told is taken, and one that is over the most is cut and said so", async () => {
  limits("50", "5");
  const at = async (bankroll: string) => allowanceOf(silent, market("100"), typed({ bankroll }), false, two);
  assert.deepEqual([(await at("20")).bankroll, (await at("20")).notes], [20, []]);
  assert.deepEqual([(await at("25.2")).bankroll, (await at("25.2")).notes], [25.2, []], "the price has moved a hair since it was told");
  const much = await at("60");
  assert.deepEqual([much.bankroll, much.notes], [24.75, ["It is planned with 24.75 sX and not with 60, because $50 is the most this bot plans with (BANKROLL_MAX)."]]);
  limits();
  const free = await allowanceOf(silent, market("100"), typed({ bankroll: "60" }), false, two);
  assert.deepEqual([free.bankroll, free.one, free.all, free.notes], [60, 100, 100, []]);
  // without a wallet the agent's figure is all there is
  const nobody = await allowanceOf(silent, market(), typed({ bankroll: "60" }), false, two);
  assert.deepEqual([nobody.cash, nobody.bankroll, nobody.one], [undefined, 60, 60]);
  assert.equal((await allowanceOf(silent, market(), typed(), false, two)).bankroll, 0);
});

test("where nothing says the price a person can, and a bot that trades by itself then has nothing to trade with", async () => {
  limits("50", "5", "8");
  const none = await allowanceOf(silent, market("100"), typed(), true);
  assert.deepEqual([none.bankroll, none.one, none.all, none.limitUsd], [0, 0, 0, undefined]);
  const said = await allowanceOf(silent, market("100"), typed({ usd: "0.5" }), false);
  assert.deepEqual([said.limitUsd, said.usd, said.source, said.bankroll, said.one], [0.5, 0.5, "what you said", 99, 9.9]);
  const known = await allowanceOf(silent, market("100"), typed({ usd: "0.5" }), false, two);
  assert.deepEqual([known.limitUsd, known.notes], [2, ["One sX is $2 (a test), so --usd was not used."]]);
  assert.throws(() => meansTyped(typed({ usd: "0.5" }), true), /^Error: --usd is for a person who looks at every trade\./);
  assert.throws(() => meansTyped(typed({ "use-held": true }), true), /^Error: --use-held is for a person who looks at every trade:/);
  // and what the sizing cannot do without is named: with an option where one helps, and one that this bot takes
  const held = () => 0n, asked = await allowanceOf(silent, market("100"), typed(), false), gas = "What gas costs in dollars could not be read, so a gain cannot be compared with the gas. Try again in a few minutes.";
  assert.deepEqual(unpriced(asked, "sX"), { why: "Nothing says what one sX is worth in dollars, so a gain cannot be compared with the gas. Say it yourself: --usd <dollars for one sX>.", code: 2 });
  assert.deepEqual(unpriced(none, "sX"), { why: "What one sX is worth in dollars could not be read, so a gain cannot be compared with the gas. Try again in a few minutes.", code: 1 });
  assert.deepEqual(unpriced(said, "sX"), { why: gas, code: 1 });
  assert.throws(() => meansOf(said, market("100"), held), { message: gas });
  assert.equal(unpriced({ ...said, gasUsd: 1e-6 }, "sX"), undefined);
  assert.deepEqual(meansOf({ ...said, gasUsd: 1e-6 }, market("100"), held), { held, cash: 9.9, usd: 0.5, usdPerGas: 1e-6 });
});

test("a day's limit is planned with less the network's fees, which count for it as well; where gas is dear, less the most that a trade may pay for it", async () => {
  const SDAI = addr(0x5da1), rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" }, 1: { address: SDAI, symbol: "sDAI" } }), before = { ...process.env };
  Object.assign(process.env, rpc.env);
  try {
    limits("500", "100", "5");
    const one = { usd: 1, source: "a test" }, at = (chainId: 100 | 1) => ({ ...market("100"), chainId, root: ROOT }) as Parameters<typeof allowanceOf>[1], spent = spentLastDay();
    process.env.MAX_DAILY = String(spent + 8);
    // a dollar for a coin, and 2 gwei with the least tip on Gnosis: 50 million gas are 10 cents, and one percent stays free as with every limit
    const cheap = await real.allowanceOf(getPublicClient(100) as PublicClient, at(100), typed(), true, one);
    assert.equal(cheap.gasUsd, 2e-9);
    assert.ok(Math.abs(cheap.all - (8 - 0.1) * 0.99) < 1e-6, String(cheap.all));
    // a hundred times as dear: a trade whose fee is more than this share of what it spends is not made anyway
    rpc.gas(100, 10n ** 11n);
    const dear = await real.allowanceOf(getPublicClient(100) as PublicClient, at(100), typed(), true, one);
    assert.ok(Math.abs(dear.all - (8 / (1 + DEFAULT_LIMITS.maxGasShare)) * 0.99) < 0.002, String(dear.all));
    assert.ok(dear.all * (1 + DEFAULT_LIMITS.maxGasShare) <= 8, "with its fee it still fits the day");
    const person = await real.allowanceOf(getPublicClient(100) as PublicClient, at(100), typed(), false, one);
    assert.equal(person.all, 100, "for a person the day has no limit");
  } finally {
    for (const k of [...Object.keys(rpc.env), "MAX_DAILY"]) before[k] === undefined ? delete process.env[k] : (process.env[k] = before[k]);
    await rpc.close();
  }
});
