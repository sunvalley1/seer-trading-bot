/** The signer page puts to the person's wallet what the bot makes itself, whoever asks for it, and nothing else. */
import "./no-network.js";
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { encodeFunctionData, maxUint256, parseAbi, toHex, type Address, type Hex, type PublicClient } from "viem";
import { getPublicClient } from "../src/clients.js";
import { FUTARCHY, SEER_ADDRESSES, WRAPPED_NATIVE, type ChainId } from "../src/config.js";
import { DEXES, erc20FullAbi, seerRouterAbi } from "../src/dex.js";
import { futarchyProposalAbi, futarchyRouterAbi, wethAbi } from "../src/futarchy.js";
import { onlyOurs } from "../src/only-ours.js";
import { asSent, quoteAll, readPools, swapFor, type Pool } from "../src/pools.js";
import type { ContractCall } from "../src/tx.js";
import { node } from "./fake-node.js";
import { exchange, FakePool, type Coin } from "./fake-pools.js";
import { addr } from "./fake-chain.js";
import { fakeSeer, market } from "./fake-seer.js";

delete process.env.RPC_URL;
const ME = addr(0xa11ce), STRANGER = addr(0xbad), TOKEN = addr(0xc3), E18 = 10n ** 18n;
const YES: Coin = { address: "0x5000000000000000000000000000000000000005", decimals: 18 }, MONEY: Coin = { address: "0x9000000000000000000000000000000000000009", decimals: 18 };
beforeEach(() => node.reset());

const packed = ({ address, abi, functionName, args, value }: ContractCall) => ({ to: address, data: encodeFunctionData({ abi, functionName, args }), value: toHex(value ?? 0n) });
/** Swaps as the bot sends them: into and out of a pool, for an exact amount on either side. */
async function swaps(chain: ChainId, v4: boolean, wallet: Address = ME): Promise<ContractCall[]> {
  const client = getPublicClient(chain) as PublicClient, fake = new FakePool(YES, MONEY, { price: 0.4, from: 0.1, to: 0.9, money: 100, fee: 0.0001 });
  exchange(chain, v4 ? { v4: [fake] } : { plain: [fake] });
  const [[pool]] = (await readPools(client, chain, [{ token: YES, quotes: [MONEY] }])) as Pool[][];
  const quotes = await quoteAll(client, chain, [{ pool, side: "buy", worst: 0.5, amountIn: E18 }, { pool, side: "sell", worst: 0.3, amountIn: E18 }, { pool, side: "buy", worst: 0.5, amountOut: E18 }, { pool, side: "sell", worst: 0.3, amountOut: E18 / 10n }]);
  return quotes.map((q) => asSent(chain, wallet, swapFor(chain, q, wallet, 0.02)));
}
/** Market 1 is real, and 3 is a proposal where the chain has them. Nobody at Seer has made number 9. */
const seer = (chain: ChainId) => fakeSeer(chain, [{ n: 1, outcomes: ["Yes", "No"] }, ...(FUTARCHY[chain] ? [{ n: 3, from: /^futarchy/, outcomes: ["Yes-A", "No-A", "Yes-B", "No-B"] }] : []), { n: 9, from: false, outcomes: ["Yes", "No"] }]).client;
const atRouter = (chain: ChainId, name: "splitPosition" | "mergePositions" | "redeemPositions", m: Address): ContractCall => ({ address: SEER_ADDRESSES[chain].Router, abi: seerRouterAbi, functionName: name, args: [TOKEN, m, ...(name === "redeemPositions" ? [[0n], [E18]] : [E18])] });
const approve = (spender: Address, amount = E18): ContractCall => ({ address: TOKEN, abi: erc20FullAbi, functionName: "approve", args: [spender, amount] });

test("everything that the bot sends gets to the wallet, on every chain, as one transaction and among several", async () => {
  for (const chain of [1, 10, 100, 8453] as ChainId[]) {
    const dex = DEXES[chain], futarchy = Object.values(FUTARCHY[chain] ?? {}).map((f) => f.router), client = seer(chain);
    const calls: ContractCall[] = [
      ...[SEER_ADDRESSES[chain].Router, ...futarchy, dex.router, ...(dex.v4 ? [dex.v4.router] : [])].map((s) => approve(s)),
      ...(["splitPosition", "mergePositions", "redeemPositions"] as const).map((f) => atRouter(chain, f, market(1))),
      ...futarchy.flatMap((address) => ["splitPosition", "mergePositions", "redeemPositions"].map((functionName) => ({ address, abi: futarchyRouterAbi, functionName, args: [market(3), TOKEN, E18] }))),
      { address: market(1), abi: futarchyProposalAbi, functionName: "resolve", args: [] },
      { address: WRAPPED_NATIVE[chain]!, abi: wethAbi, functionName: "deposit", args: [], value: E18 },
      ...(await swaps(chain, false)),
      ...(dex.v4 ? await swaps(chain, true) : []),
    ];
    const all = calls.map(packed);
    assert.deepEqual((await onlyOurs(client, chain, ME, { calls: all })).calls, all, "chain " + chain);
    for (const c of all) {
      const tx = { from: ME, gas: "0x30d40", maxFeePerGas: "0x3b9aca02", maxPriorityFeePerGas: "0x1", ...c };
      assert.deepEqual((await onlyOurs(client, chain, ME, { tx })).tx, tx);
    }
  }
});

test("what the bot never sends is not put to the wallet, under whatever name somebody asks for it", async () => {
  const chain = 100, client = seer(chain), erc20 = parseAbi(["function transfer(address, uint256)", "function setApprovalForAll(address, bool)", "function increaseAllowance(address, uint256)", "function transferFrom(address, address, uint256)"]);
  const call = (functionName: string, args: unknown[]): ContractCall => ({ address: TOKEN, abi: erc20, functionName, args });
  const [buy, , exact] = await swaps(chain, false), [stolen, , stolenExact] = await swaps(chain, false, STRANGER), [v4] = await swaps(10, true);
  const hook = (hooks: Address): ContractCall => ({ ...v4, args: v4.args!.map((a, i) => (i === 3 ? { ...(a as object), hooks } : a)) });
  // the bot's own swap for an exact amount out, with only its last step for somebody else
  const handedOn = packed(exact), swept = (handedOn.data.slice(0, handedOn.data.lastIndexOf(ME.slice(2).toLowerCase())) + STRANGER.slice(2).toLowerCase() + handedOn.data.slice(handedOn.data.lastIndexOf(ME.slice(2).toLowerCase()) + 40)) as Hex;
  const hostile: Array<[string, { to?: unknown; data?: unknown; value?: unknown }, RegExp, ChainId?]> = [
    ["the chain's coin", { to: STRANGER, value: toHex(5n * E18) }, /it pays 0x0+bad in the chain's own coin/i],
    ["the coin at a contract of ours", { ...packed(approve(DEXES[100].router)), value: "0x1" }, /it pays/],
    ["the coin inside a wrapping that is none", { to: STRANGER, data: "0xd0e30db0", value: "0x1" }, /it pays/],
    ["a token", packed(call("transfer", [STRANGER, E18])), /it goes to 0x0+c3, where the bot has nothing to do/i],
    ["a token of somebody else's leave", packed(call("transferFrom", [ME, STRANGER, E18])), /nothing to do/],
    ["leave for a stranger", packed(approve(STRANGER, maxUint256)), /it lets 0x0+bad take tokens out of the wallet/i],
    ["leave for everything", packed(call("setApprovalForAll", [STRANGER, true])), /nothing to do/],
    ["more leave", packed(call("increaseAllowance", [STRANGER, E18])), /nothing to do/],
    ["a made-up market", packed(atRouter(chain, "splitPosition", market(9))), /None of Seer's factories on Gnosis made 0x0+9\./],
    ["something else at the router", { to: SEER_ADDRESSES[100].Router, data: "0x12345678" }, /none of the things this bot does at Seer's router/],
    ["a swap for a stranger", packed(stolen), /would not go to the wallet that pays/],
    ["a swap for an exact amount for a stranger", packed(stolenExact), /would not go to the wallet that pays/],
    ["a swap whose last step pays a stranger", { ...handedOn, data: swept }, /would not go to the wallet that pays/],
    ["a swap at any price", packed({ ...buy, args: [{ ...(buy.args![0] as object), amountOutMinimum: 0n }] }), /it accepts any price/],
    ["a swap without a limit", packed({ ...buy, args: [{ ...(buy.args![0] as object), limitSqrtPrice: 0n }] }), /it has no price limit/],
    ["no swap at the exchange", { to: DEXES[100].router, data: "0xdeadbeef" }, /none of the swaps this bot makes/],
    ["a pool with a program of somebody else's in it", packed(hook(STRANGER)), /a pool that is not one of Seer's/, 10],
    ["nothing at all", { to: TOKEN }, /nothing to do/],
    ["a contract to be made", { data: "0x6000" }, /nothing to do/],
    ["a value that is no number", { ...packed(buy), value: "all" }, /BigInt/],
  ];
  assert.notEqual(swept, handedOn.data);
  for (const [what, c, why, on = chain] of hostile) {
    const good = on === chain ? packed(buy) : packed(v4), from = on === chain ? client : seer(on);
    await assert.rejects(onlyOurs(from, on, ME, { tx: { from: ME, ...c } }), why, what);
    await assert.rejects(onlyOurs(from, on, ME, { calls: [good, c, good] }), why, what + ", among others");
  }
  await assert.rejects(onlyOurs(client, chain, ME, { calls: [] }), /nothing in it/);
  await assert.rejects(onlyOurs(client, chain, undefined, { tx: packed(buy) }), /from which wallet/);
});

test("of a transaction only what the bot gives goes on, and what is offered to the network is no more than the bot offers", async () => {
  const c = packed(approve(DEXES[100].router)), client = seer(100);
  const { tx } = await onlyOurs(client, 100, ME, { tx: { from: ME, ...c, gas: "0x30d40", gasPrice: toHex(10n ** 15n), maxFeePerGas: toHex(2n * 10n ** 14n), maxPriorityFeePerGas: toHex(10n ** 14n), nonce: "0x0", authorizationList: [{ address: STRANGER }], chainId: "0x1" } });
  assert.deepEqual(Object.keys(tx!).sort(), ["data", "from", "gas", "maxFeePerGas", "maxPriorityFeePerGas", "to", "value"]);
  assert.ok(BigInt(tx!.maxPriorityFeePerGas as Hex) * 200_000n <= E18 / 2n, "20 xDAI for one approval, had it gone on as it was: " + tx!.maxPriorityFeePerGas);
  assert.deepEqual((await onlyOurs(client, 100, ME, { tx: c })).tx, { from: ME, ...c }, "without an offer the wallet makes its own");
});
