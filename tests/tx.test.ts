import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { Down, node, NodeError, Revert } from "./fake-node.js";
import { createWalletClient, custom, decodeFunctionData, encodeAbiParameters, encodeEventTopics, erc20Abi, http, keccak256, parseAbi, parseTransaction, type Address, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getPublicClient } from "../src/clients.js";
import { CHAINS, MAX_TX_GAS, PRIVATE_BROADCAST_RPC, PUBLIC_RPC } from "../src/config.js";
import { DEXES, univ3RouterAbi } from "../src/dex.js";
import { gasCost, sendAndWait, sendTogether, type ContractCall } from "../src/tx.js";

delete process.env.RPC_URL;
const abi = parseAbi(["function split(uint256 amount)", "function approve(address, uint256) returns (bool)"]);
const THING: Address = "0x00000000000000000000000000000000000c0de5";
const TOKEN: Address = "0x00000000000000000000000000000000000c0de6";
const hex = (n: number | bigint): Hex => `0x${n.toString(16)}`;
const call: ContractCall = { address: THING, abi, functionName: "split", args: [5n] };

/** A wallet of its own for every test: what was mined last is remembered per wallet. */
function wallet(chain: 1 | 10 | 100 = 10) {
  const account = privateKeyToAccount(generatePrivateKey());
  return createWalletClient({ account, chain: CHAINS[chain], transport: http("https://unused.example/") });
}
/** The signed transactions each endpoint was given. */
const given = () => node.asked.filter((a) => a.method === "eth_sendRawTransaction");
const sent = () => parseTransaction(given()[0].params[0] as Hex);

let need: bigint; // gas the call needs
let coins: bigint;
beforeEach(() => {
  node.reset();
  need = 1_000_000n;
  coins = 10n ** 18n;
  let block = 100;
  Object.assign(node.methods, {
    eth_chainId: ({ host }: { host: string }) => hex([1, 10, 100, 8453].find((c) => Object.values(PUBLIC_RPC[c as 1]).flat().some((u) => u.includes(host))) ?? 10),
    eth_blockNumber: () => hex(block++),
    eth_getBlockByNumber: () => ({ number: hex(block), baseFeePerGas: hex(1_000_000_000), timestamp: hex(1), transactions: [] }),
    eth_maxPriorityFeePerGas: () => hex(1_000_000),
    eth_gasPrice: () => hex(1_001_000_000),
    eth_getBalance: () => hex(coins),
    eth_getTransactionCount: () => hex(7),
    eth_sendRawTransaction: () => "0x" + "00".repeat(32),
    eth_estimateGas: ({ params: [tx] }: { params: any[] }) => {
      if (need > MAX_TX_GAS) throw new Revert(); // as every node does
      node.call(tx);
      return hex(need);
    },
    eth_getTransactionReceipt: ({ params: [hash] }: { params: Hex[] }) => ({ transactionHash: hash, status: "0x1", blockNumber: hex(100), gasUsed: hex(900_000), effectiveGasPrice: hex(1_001_000_000), logs: [], type: "0x2" }),
  });
  node.contract(THING, abi, {
    split: (_args, tx) => {
      if ((tx.gas ?? 50_000_000n) < need) throw new Revert(); // an inner call that runs out of gas leaves no reason
      return [];
    },
  });
});
const send = (w = wallet(), c = call, chain: 1 | 10 | 100 = 10, log: string[] = []) => sendAndWait(w, getPublicClient(chain) as PublicClient, chain, c, "mint", (l) => log.push(l));

test("a transaction gets 30% more gas than it needs, but never more than one may have", async () => {
  await send();
  assert.equal(sent().gas, 1_400_000n);
  node.asked = [];
  need = 12_829_568n; // the first mint of 68 outcomes: with the full margin it would ask for 16,777,588 plus 100,000
  await send();
  assert.equal(sent().gas, MAX_TX_GAS);
  assert.equal(MAX_TX_GAS, 16_777_216n);
});

test("a call that needs more than that is refused in plain words, and nothing is signed", async () => {
  need = 18_441_600n; // the first mint of 100 outcomes
  await assert.rejects(send(), /"mint" is too big for one transaction: it needs more than the 16\.8 million gas/);
  assert.deepEqual(given(), []);
});

test("the same when the nodes say it themselves, each kind in its own words", async () => {
  // word for word what the endpoints in config.ts answered on 24 December 2026
  for (const [code, words] of [[-32000, "gas required exceeds allowance (16777216)"], [-32003, "out of gas: gas required exceeds: 16777216"]] as const) {
    node.asked = [];
    node.methods.eth_estimateGas = () => { throw new NodeError(code, words); }; // prettier-ignore
    await assert.rejects(send(), /"mint" is too big for one transaction/, words);
    assert.ok(node.asked.filter((a) => a.method === "eth_estimateGas").length <= PUBLIC_RPC[10].read.length, "an answer, so nobody is asked twice");
  }
  // one that allows less than a transaction may have does not know
  node.methods.eth_estimateGas = () => { throw new NodeError(-32000, "gas required exceeds allowance (15000000)"); }; // prettier-ignore
  await assert.rejects(send(), /RPC failed after 4 attempts - gas required exceeds allowance \(15000000\)/);
  assert.deepEqual(given(), []);
});

test("a call that reverts for another reason keeps that reason", async () => {
  node.contract(THING, abi, { split: () => { throw new Revert("not enough of it"); } }); // prettier-ignore
  await assert.rejects(send(), /not enough of it/);
  // it worked a moment ago and does not at the estimate: not a question of size
  let first = true;
  node.contract(THING, abi, { split: () => { if (first) return ((first = false), []); throw new Revert("price moved"); } }); // prettier-ignore
  await assert.rejects(send(), /price moved/);
  assert.deepEqual(given(), []);
});

test("signed once, given to every public endpoint; one that has it already counts as taken", async () => {
  const urls = PUBLIC_RPC[10].read.map((u) => new URL(u).host);
  node.methods.eth_sendRawTransaction = ({ host }) => {
    if (host === urls[1]) throw new NodeError(-32000, "already known");
    if (host === urls[2]) throw new NodeError(-32000, "transaction underpriced");
    return "0x" + "00".repeat(32);
  };
  const log: string[] = [];
  const r = await send(undefined, undefined, 10, log);
  assert.deepEqual(given().map((g) => g.host).sort(), [...urls].sort());
  assert.equal(new Set(given().map((g) => g.params[0])).size, 1, "one and the same transaction");
  assert.match(log.join("\n"), new RegExp("accepted by " + (urls.length - 1) + " of " + urls.length + " endpoints; refused by " + urls[2] + " \\(transaction underpriced\\)"));
  assert.match(log.join("\n"), new RegExp("submitted mint +" + r.hash));
  assert.match(r.hash, /^0x[0-9a-f]{64}$/);
  assert.notEqual(r.hash, "0x" + "00".repeat(32), "the hash of what was signed, not what an endpoint says");
});

test("when all refuse it, it was not sent; when some gave no answer, it is looked for before anything else happens", async () => {
  node.methods.eth_sendRawTransaction = () => { throw new NodeError(-32000, "insufficient funds"); }; // prettier-ignore
  await assert.rejects(send(), /no endpoint accepted the transaction: .*insufficient funds/);
  const lost = PUBLIC_RPC[10].read.map((u) => new URL(u).host)[0];
  node.methods.eth_sendRawTransaction = ({ host }) => {
    if (host === lost) throw new Down(504); // the gateway gave up; the node behind it may have taken it
    throw new NodeError(-32000, "insufficient funds");
  };
  const log: string[] = [];
  const r = await send(undefined, undefined, 10, log);
  assert.match(log.join("\n"), /it may be on its way; looking for 0x/);
  assert.equal(r.receipt.transactionHash, r.hash);
  node.methods.eth_sendRawTransaction = () => { throw new NodeError(-32000, "nonce too low"); }; // mined before the second try // prettier-ignore
  assert.equal((await send()).receipt.status, "success");
});

test("on Ethereum it goes to the private endpoints only, and to the public ones when none of them takes it", async () => {
  const hosts = PRIVATE_BROADCAST_RPC[1]!.map((u) => new URL(u).host);
  await send(wallet(1), call, 1);
  assert.deepEqual(given().map((g) => g.host).sort(), [...hosts].sort());
  assert.ok(sent().maxPriorityFeePerGas! >= 50_000_000n, "the tip floor");
  node.asked = [];
  node.methods.eth_sendRawTransaction = ({ host }) => {
    if (hosts.includes(host)) throw new NodeError(-32000, "not today");
    return "0x" + "00".repeat(32);
  };
  const log: string[] = [];
  await send(wallet(1), call, 1, log);
  assert.ok(given().some((g) => !hosts.includes(g.host)));
  assert.match(log.join("\n"), /no MEV-protected endpoint accepted the transaction/);
});

test("an endpoint that answers with nothing has not taken it", async () => {
  const hosts = PRIVATE_BROADCAST_RPC[1]!.map((u) => new URL(u).host);
  node.methods.eth_sendRawTransaction = ({ host }) => (hosts.includes(host) ? null : "0x" + "00".repeat(32));
  const log: string[] = [];
  await send(wallet(1), call, 1, log);
  assert.ok(given().some((g) => !hosts.includes(g.host)), "so on Ethereum the public ones get it too");
  assert.match(log.join("\n"), /no MEV-protected endpoint accepted the transaction \(rpc\.mevblocker\.io \(an empty answer\)/);
  node.methods.eth_sendRawTransaction = () => undefined;
  log.length = 0;
  await send(wallet(), call, 10, log);
  assert.match(log.join("\n"), /no endpoint has confirmed that it has the transaction, but it may be on its way/);
});

test("an endpoint someone configured for another chain is not given the transaction", async () => {
  process.env.RPC_URL_10 = "https://mine.example/";
  const chain = node.methods.eth_chainId;
  try {
    node.methods.eth_chainId = (a) => (a.host === "mine.example" ? hex(8453) : chain(a));
    await send();
    assert.ok(!given().some((g) => g.host === "mine.example"));
    assert.equal(given().length, PUBLIC_RPC[10].read.length);
  } finally {
    delete process.env.RPC_URL_10;
  }
});

test("a wallet without enough for the fee is told so before anything is signed", async () => {
  coins = 10n ** 14n; // 1.4M gas at 2 gwei and a bit
  await assert.rejects(send(), /not enough ETH for the network fee of "mint": the wallet has 0\.000100 and must hold 0\.00\d+ ETH/);
  assert.deepEqual(given(), []);
  const plain = node.asked.filter((a) => a.method === "eth_call" && a.params[0].to?.toLowerCase() === THING);
  assert.ok(plain.length && plain.every((a) => !a.params[0].maxFeePerGas), "a node would ask such a wallet for the fee of 50M gas");
});

test("one endpoint alone that says there is too little for the fee stops nothing, and one alone that says there is enough changes nothing", async () => {
  const [first, second] = PUBLIC_RPC[10].read.map((u) => new URL(u).host), usual = coins;
  node.methods.eth_getBalance = ({ host }) => hex(host === first ? 0 : usual);
  await send();
  assert.equal(given().length > 0, true);
  node.asked = [];
  node.methods.eth_getBalance = ({ host }) => hex(host === second ? usual : 10n ** 14n);
  await assert.rejects(send(), /not enough ETH for the network fee of "mint": the wallet has 0\.000100 and must hold /);
  assert.deepEqual(given(), []);
});

test("after a transaction a node that is still a block behind is given time, and never the number that is used up", async () => {
  const w = wallet();
  await send(w);
  assert.equal(sent().nonce, 7);
  let late = 2;
  node.contract(THING, abi, { split: () => { if (late-- > 0) throw new Revert("STF"); return []; } }); // prettier-ignore
  node.asked = [];
  await send(w); // the node still says 7 transactions
  assert.equal(sent().nonce, 8);
  assert.equal(late, -2, "asked until the simulation worked, then for the estimate");
});

test("a new process takes the number from the endpoint that has seen most, and never waits for one that is silent", async () => {
  const [main, ahead, phantom, silent] = PUBLIC_RPC[100].read.map((u) => new URL(u).host);
  node.methods.eth_getTransactionCount = ({ host, params: [, block] }) => {
    if (host === ahead) return hex(9);
    if (host === phantom) return hex(block === "pending" ? 14 : 8); // it keeps five to itself that nobody else will ever see
    if (host === silent) return new Promise(() => {});
    return hex(7);
  };
  const t = Date.now();
  await send(wallet(100), call, 100);
  assert.ok(main && ahead && phantom);
  assert.equal(sent().nonce, 9);
  assert.ok(Date.now() - t < 8_000, "took " + (Date.now() - t) + " ms");
});

test("nothing is sent behind a transaction of the wallet that still waits; one that is about to be mined is given time", async () => {
  const now = Date.now;
  let later = 0;
  Date.now = () => now() + later;
  try {
    node.methods.eth_getTransactionCount = ({ params: [, block] }) => {
      if (block === "pending") later += 12_000;
      return hex(block === "pending" ? 9 : 7);
    };
    await assert.rejects(send(), /2 transaction\(s\) of this wallet are still waiting.*npm run unstick -- --chain 10 --expect-account 0x/);
    assert.deepEqual(given(), []);
    let asked = 0;
    node.methods.eth_getTransactionCount = ({ params: [, block] }) => hex(block === "pending" || ++asked > 5 ? 8 : 7);
    await send();
    assert.equal(sent().nonce, 8);
  } finally {
    Date.now = now;
  }
});

test("a swap is wrapped and dated when it is sent, and one that accepts any price is not sent", async () => {
  const w = wallet();
  const swap = (p: object): ContractCall => ({ address: DEXES[10].router, abi: univ3RouterAbi, functionName: "exactInputSingle", args: [{ tokenIn: TOKEN, tokenOut: THING, fee: 100, recipient: w.account.address, amountIn: 10n, amountOutMinimum: 1n, sqrtPriceLimitX96: 5n, ...p }] });
  const router = parseAbi(["function multicall(uint256 deadline, bytes[] data) returns (bytes[])"]);
  node.contract(DEXES[10].router, router, { multicall: () => [] });
  await send(w, swap({}));
  const { args } = decodeFunctionData({ abi: router, data: sent().data! });
  const minutes = (Number(args[0]) - Date.now() / 1000) / 60;
  assert.ok(minutes > 5 && minutes < 40, "a deadline " + minutes + " minutes away");
  node.asked = [];
  for (const [p, why] of [[{ sqrtPriceLimitX96: 0n }, /no price limit/], [{ amountOutMinimum: 0n }, /accepts any price/], [{ recipient: THING }, /would not go to the wallet/]] as const) await assert.rejects(send(w, swap(p)), why);
  assert.deepEqual(node.asked, []);
});

test("what the wallet really received is counted from the receipt", async () => {
  const w = wallet();
  const transfer = (token: Address, from: Address, to: Address, value: bigint) => ({ address: token, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }), data: encodeAbiParameters([{ type: "uint256" }], [value]) });
  const receipt = node.methods.eth_getTransactionReceipt;
  node.methods.eth_getTransactionReceipt = (a) => ({
    ...(receipt(a) as object),
    logs: [transfer(TOKEN, w.account.address, THING, 30n), transfer(TOKEN, THING, w.account.address, 10n), transfer(THING, TOKEN, w.account.address, 7n), transfer(THING, TOKEN, DEXES[10].router, 99n)].map((l, i) => ({ ...l, blockNumber: "0x64", logIndex: hex(i), transactionHash: a.params[0], transactionIndex: "0x0", blockHash: "0x" + "11".repeat(32), removed: false })),
  });
  assert.deepEqual((await send(w)).changes, { [TOKEN]: -20n, [THING]: 7n });
});

test("a browser wallet gets the gas and the fees, and sends by itself", async () => {
  const seen: any[] = [];
  const browser = createWalletClient({
    account: THING,
    chain: CHAINS[10],
    transport: custom({ request: async ({ method, params }: { method: string; params?: any }) => (method === "eth_chainId" ? hex(10) : method === "eth_sendTransaction" ? (seen.push(params[0]), "0x" + "ab".repeat(32)) : undefined) }),
  });
  coins = 0n; // its own business: the wallet tells the person
  const r = await sendAndWait(browser, getPublicClient(10) as PublicClient, 10, call, "mint");
  assert.equal(r.hash, "0x" + "ab".repeat(32));
  assert.equal(BigInt(seen[0].gas), 1_400_000n);
  assert.ok(BigInt(seen[0].maxFeePerGas) > 0n);
  assert.deepEqual(given(), []);
});

const approvals = (n: number) => Array.from({ length: n }, (_, i) => ({ address: TOKEN, abi, functionName: "approve", args: [THING, BigInt(i + 1)], label: "approve " + (i + 1), gas: 50_000n }));
const together = (n: number, w = wallet(), log: string[] = []) => sendTogether(w, getPublicClient(10) as PublicClient, 10, approvals(n), (l) => log.push(l));
/** what an endpoint was given: number and amount approved */
const perHost = () => {
  const all = given().map((g) => ({ host: g.host, tx: parseTransaction(g.params[0] as Hex) }));
  return new Map([...new Set(all.map((g) => g.host))].map((host) => [host, all.filter((g) => g.host === host)]));
};

test("many approvals go out in groups, with numbers one after the other, and each gets its receipt", async () => {
  node.contract(TOKEN, abi, { approve: () => true });
  need = 50_000n;
  const log: string[] = [], done = await together(20, undefined, log);
  assert.deepEqual([done.length, new Set(done.map((r) => r.hash)).size, done.every((r) => r.receipt.status === "success")], [20, 20, true]);
  for (const [host, all] of perHost()) assert.deepEqual(all.map((g) => [g.tx.nonce, decodeFunctionData({ abi, data: g.tx.data! }).args![1]]), Array.from({ length: 20 }, (_, i) => [7 + i, BigInt(i + 1)]), host);
  assert.deepEqual([log.filter((l) => l.includes("  submitted approve")).length, log.filter((l) => l.startsWith("  tx approve")).length], [20, 20]);
  assert.equal(sent().gas, 165_000n, "the first by itself, as every other transaction");
  assert.equal(parseTransaction(given().at(-1)!.params[0] as Hex).gas, 105_000n, "the others by what the check has used, and half of it more");
});

test("an endpoint that refuses one gets none of those behind it, and what nobody took is sent again by itself", async () => {
  node.contract(TOKEN, abi, { approve: () => true });
  need = 50_000n;
  // the first by itself; of the group each endpoint takes two
  node.methods.eth_sendRawTransaction = ({ host, params }) => {
    const { nonce } = parseTransaction(params[0] as Hex);
    if ([10, 13].includes(nonce!) && given().filter((g) => g.host === host && g.params[0] === params[0]).length < 2) throw new NodeError(-32000, "txpool is full");
    return "0x" + "00".repeat(32);
  };
  const done = await together(8);
  assert.equal(done.length, 8);
  const amounts = new Map(given().map((g) => parseTransaction(g.params[0] as Hex)).map((t) => [t.nonce, decodeFunctionData({ abi, data: t.data! }).args![1]]));
  assert.deepEqual([...amounts].sort((a, b) => a[0]! - b[0]!), Array.from({ length: 8 }, (_, i) => [7 + i, BigInt(i + 1)]), "no number is left out and none is used for something else");
});

test("an approval that may be on its way is offered again as it is, and a used number counts only when this very transaction used it", async () => {
  node.contract(TOKEN, abi, { approve: () => true });
  need = 50_000n;
  // no endpoint says anything when it is given this one, now or the next time
  node.methods.eth_sendRawTransaction = ({ params }) => {
    if (parseTransaction(params[0] as Hex).nonce === 10) throw new Down(504);
    return "0x" + "00".repeat(32);
  };
  assert.equal((await together(6)).length, 6);
  const versions = new Set(given().map((g) => g.params[0] as Hex).filter((raw) => parseTransaction(raw).nonce === 10));
  assert.equal(versions.size, 1, "one transaction for one number");
  // mined, and the endpoint only says that the number is used up; and one whose number was used by something else
  const receipt = node.methods.eth_getTransactionReceipt;
  for (const its of [true, false]) {
    node.asked = [];
    node.methods.eth_sendRawTransaction = ({ params }) => { if (parseTransaction(params[0] as Hex).nonce === 8) throw new NodeError(-32000, "nonce too low"); return "0x" + "00".repeat(32); }; // prettier-ignore
    node.methods.eth_getTransactionReceipt = (a) => { const raw = given().find((g) => keccak256(g.params[0] as Hex) === a.params[0])!.params[0] as Hex; return its || parseTransaction(raw).nonce !== 8 ? receipt(a) : null; }; // prettier-ignore
    if (!its) node.methods.eth_getTransactionCount = () => hex(9);
    const done = await together(4);
    assert.deepEqual([done.length, done.every((r) => r.receipt.status === "success")], [4, true]);
  }
});

test("a wallet with little for the fee sends fewer at once", async () => {
  node.contract(TOKEN, abi, { approve: () => true });
  need = 50_000n;
  await together(1);
  const each = 105_000n * sent().maxFeePerGas!; // the most that one of them may cost
  node.asked = [];
  coins = 3n * each + 1n;
  const sizes: number[] = [];
  let before = 0;
  node.methods.eth_getTransactionReceipt = ({ params: [hash] }) => {
    const n = new Set(given().map((g) => g.params[0])).size;
    if (n > before) sizes.push(n - before);
    before = n;
    return { transactionHash: hash, status: "0x1", blockNumber: hex(100), gasUsed: hex(50_000), effectiveGasPrice: hex(1_001_000_000), logs: [], type: "0x2" };
  };
  assert.equal((await together(8)).length, 8);
  assert.ok(Math.max(...sizes) <= 3, sizes.join());
  coins = each - 1n; // not even for one
  await assert.rejects(together(3), /not enough ETH for the network fee of "approve 1"/);
});

test("the cost of gas is the base fee plus the tip, not the most a transaction may pay", async () => {
  const cost = await gasCost(getPublicClient(10) as PublicClient, 10, 1_000_000n);
  assert.equal(cost.coin, (1_000_000 * 1_001_000_000) / 1e18);
});
