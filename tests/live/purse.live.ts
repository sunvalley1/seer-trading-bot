/**
 * What a wallet has and lacks, and what type a market is, read on all four chains the way the bot reads it. Reads only. The
 * wallet is nobody's, and no market is named here: the ones looked at are the newest there are when this runs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { getAddress, parseAbi, type Address, type PublicClient } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, CHAINS, FUTARCHY, NATIVE_SYMBOL, SEER_ADDRESSES, type ChainId } from "../../src/config.js";
import { COIN } from "../../src/fund.js";
import { marketWords, proposalWords } from "../../src/kinds.js";
import { heldIn, lacking, marketInfo, moneyFor, over, proposalInfo, purseOf, rootMoney } from "../../src/purse.js";
import type { ScopeEntry } from "../../src/scope.js";

process.env.BOT_MODE = "budget";
const NOBODY = getAddress("0x" + "5eef".repeat(10));
const abi = parseAbi(["function allMarkets() view returns (address[])"]);
const entry = (chain: ChainId, address: Address, kind: "market" | "futarchy"): ScopeEntry => ({ chain, address, kind, site: "address", name: "", ref: address, addedAt: "", active: true });

for (const chain of Object.keys(CHAINS).map(Number) as ChainId[]) {
  const client = getPublicClient(chain) as PublicClient;
  test("ordinary markets on " + CHAIN_SHORT[chain], { timeout: 300_000 }, async () => {
    const all = await client.readContract({ address: SEER_ADDRESSES[chain].MarketFactory, abi, functionName: "allMarkets" });
    const newest = all.slice(-6).map((a) => entry(chain, a, "market"));
    for (const e of newest) {
      const words = marketWords(await marketInfo(chain, e.address));
      console.log("  " + CHAIN_SHORT[chain].padEnd(9) + e.address + "  " + ((await over(e)) ?? "open").padEnd(9) + words.short);
      assert.ok(words.short && words.pays);
    }
    const money = await moneyFor(chain, newest);
    assert.deepEqual(money, [await rootMoney(chain)], "they are all paid for with the same money");
    assert.ok(money[0].usd! > 1 && money[0].usd! < 1.6, "a savings dollar, not $" + money[0].usd);
    const purse = await purseOf(chain, NOBODY, money);
    assert.deepEqual([purse.usd, purse.gas, purse.enoughGas, purse.used], [0, 0, false, false]);
    const lacks = lacking(purse, 20)!;
    console.log("  " + "".padEnd(9) + "an empty wallet " + lacks.why + ": send it " + lacks.send);
    assert.ok(lacks.send.includes(COIN[chain].symbol + " on " + CHAIN_SHORT[chain]) && lacks.send.includes("for fees"));
    process.env.BOT_MODE = "approve";
    const own = lacking(purse, 20)!;
    process.env.BOT_MODE = "budget";
    console.log("  " + "".padEnd(9) + "a person's own wallet: " + own.send);
    assert.ok(own.send.includes(money[0].symbol + " on " + CHAIN_SHORT[chain]) && own.send.includes(NATIVE_SYMBOL[chain] + " on " + CHAIN_SHORT[chain] + " for fees"));
    assert.deepEqual(await heldIn(NOBODY, newest), []);
  });
}

for (const [chain, factory] of Object.entries(FUTARCHY).flatMap(([c, families]) => Object.values(families).map((f) => [Number(c) as ChainId, f.factory] as const))) {
  const client = getPublicClient(chain) as PublicClient;
  test("the newest proposal of " + factory + " on " + CHAIN_SHORT[chain], { timeout: 300_000 }, async (t) => {
    const newest = (await client.readContract({ address: factory, abi, functionName: "allMarkets" })).at(-1);
    if (!newest) return t.skip("nobody has made one there yet");
    const e = entry(chain, newest, "futarchy");
    const words = proposalWords(await proposalInfo(chain, e.address));
    const money = await moneyFor(chain, [e]);
    const lacks = lacking(await purseOf(chain, NOBODY, money), 20)!;
    console.log("  " + CHAIN_SHORT[chain].padEnd(9) + e.address + "  " + words.short + "\n  " + "".padEnd(9) + "an empty wallet " + lacks.why + ": send it " + lacks.send);
    assert.deepEqual([money.length, money[0].asset, money[1].asset], [2, false, true]);
    const [toTradeWith] = lacks.send.split(", and "), coin = money[0].root ? COIN[chain].symbol : money[0].symbol; // the fees come after it, and may be paid in the coin that is priced
    assert.ok(toTradeWith.includes(coin + " on") && !toTradeWith.includes(money[1].symbol + " on"), "only the money is asked for, never what it prices");
    assert.deepEqual(await heldIn(NOBODY, [e]), []);
  });
}
