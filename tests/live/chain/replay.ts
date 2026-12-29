/**
 * Does the test chain tell the truth? Takes transactions that really happened, sends the same signed bytes to a test chain that
 * goes on from the block just before them, and compares what comes out with what really did: status, gas and its price, every
 * log, the data fee, and how much coin the wallet had less or more.
 *
 *   node node_modules/tsx/dist/cli.mjs tests/live/chain/replay.ts <chain> <hash> [<hash> ...]
 *   node node_modules/tsx/dist/cli.mjs tests/live/chain/replay.ts <chain> newest <how many>
 *
 * "newest" takes the last splits, merges and redemptions that anybody made on Seer, each on a test chain of its own.
 *
 * Several hashes are one sequence, in the order given: each runs on what the ones before it left behind, not on the real chain
 * again. They may come from one wallet or from several. A comma between hashes starts a new test chain: `a b , c`.
 *
 * What else happened in between is not on the test chain: other transactions of the same block, or between two of a sequence. So
 * a difference is either a fault of the test chain or somebody else's transaction with the same contracts at that moment. A
 * single transaction that differs is therefore run again behind all those before it in its block, and should be the same then.
 * That excuses only what others can have caused: no wrong price, and no coin that is missing although all the rest is right.
 * If it is not the same, or for one of a sequence, it is looked up who else touched its contracts. The programs that race for a
 * profit at the top of a block often do nothing in a simulation: then it is said that such a one "comes out differently itself".
 *
 * These bytes are public and their numbers are used up on the real chain, so no wallet can lose anything by them. They still do
 * not leave this PC.
 */
import { fileURLToPath } from "node:url";
import { formatUnits, keccak256, serializeTransaction, toHex, type Address, type Hex } from "viem";
import { TestChain } from "./chain.js";
import { ask, PLACES, type ChainId } from "./endpoints.js";
import { inWords } from "./server.js";

export interface Compared {
  hash: Hex;
  same: boolean;
  /** it is only the same behind this many others, which came before it in its block */
  behind?: number;
  /** what it did, in words */
  words: string;
  differences: string[];
  /** transactions of others that came in between and touched the same contracts */
  others: string[];
}

const seen = (r: any) => (r ? undefined : "does not have it");
const plain = (logs: Array<{ address: string; topics: string[]; data: string }>) => logs.map((l) => [l.address, ...l.topics, l.data].join(" ").toLowerCase());

/** The bytes as they were sent: put together from what a node tells about a transaction, and right only if they give its hash. */
function bytes(t: any): Hex {
  const n = (x: string | undefined) => (x === undefined ? undefined : BigInt(x));
  const type = ({ "0x0": "legacy", "0x1": "eip2930", "0x2": "eip1559" } as Record<string, string>)[t.type];
  const v = n(t.v)!;
  const fees = type === "eip1559" ? { maxFeePerGas: n(t.maxFeePerGas), maxPriorityFeePerGas: n(t.maxPriorityFeePerGas) } : { gasPrice: n(t.gasPrice) };
  const raw = serializeTransaction({ type, chainId: type === "legacy" && v < 35n ? undefined : Number(t.chainId), to: t.to, data: t.input, value: n(t.value), gas: n(t.gas), nonce: Number(t.nonce), accessList: t.accessList, ...fees } as any, (type === "legacy" ? { r: t.r, s: t.s, v } : { r: t.r, s: t.s, yParity: Number(t.yParity ?? v) }) as any);
  if (keccak256(raw) !== t.hash) throw new Error("the bytes of " + t.hash + " cannot be put together again (type " + t.type + ")");
  return raw;
}

/** Who else left a log at the contracts of this transaction, from the block the test chain went on from up to this one; `block`: what came out for those of its own block. */
async function inBetween(id: ChainId, from: bigint, receipt: any, own: Set<string>, block?: Map<string, any>): Promise<string[]> {
  const address = [...new Set<string>(receipt.logs.map((l: any) => l.address.toLowerCase()))];
  if (!address.length) return [];
  const logs: any[] = await ask(id, "eth_getLogs", [{ address, fromBlock: "0x" + from.toString(16), toBlock: receipt.blockNumber }]);
  const before = logs.filter((l) => !own.has(l.transactionHash) && (l.blockNumber !== receipt.blockNumber || Number(l.transactionIndex) < Number(receipt.transactionIndex)));
  return [...new Set<string>(before.map((l) => l.transactionHash))].map((hash) => {
    const [here, really] = [block?.get(hash)?.logs?.filter((l: any) => address.includes(l.address.toLowerCase())), before.filter((l) => l.transactionHash === hash)];
    return hash + (here && plain(here).join() !== plain(really).join() ? " (which comes out differently itself when the block is run again)" : "");
  });
}

/**
 * Its block run again, up to and with this transaction: what came out for each. With the fees, the maker and the random value of
 * the real block, because the programs that race for a profit look at them; without these where an endpoint cannot do that.
 * Those of Gnosis have other names for them, and ignore the usual ones without a word: so the answer must show the real values.
 */
async function itsBlock(id: ChainId, tx: any): Promise<Map<string, any>> {
  const b = await ask(id, "eth_getBlockByNumber", [tx.blockNumber, true], seen);
  const until: any[] = b.transactions.slice(0, Number(tx.transactionIndex) + 1);
  const run = async (like: (t: any) => object, blockOverrides: object, doubt?: (r: any[]) => string | undefined) => {
    const calls = until.map((t) => ({ from: t.from, to: t.to ?? undefined, input: t.input, value: t.value, gas: BigInt(t.gas) > 16_777_216n ? "0x1000000" : t.gas, ...like(t) })); // the chains' own transactions have no limit
    const [{ calls: all }] = await ask(id, "eth_simulateV1", [{ blockStateCalls: [{ blockOverrides: { time: b.timestamp, ...blockOverrides }, calls }], validation: false }, "0x" + (BigInt(tx.blockNumber) - 1n).toString(16)], doubt);
    return new Map(until.map((t, i) => [t.hash, all[i]]));
  };
  const really = ({ nonce, accessList, authorizationList, blobVersionedHashes, maxFeePerBlobGas, gasPrice, maxFeePerGas, maxPriorityFeePerGas }: any) => ({ nonce, accessList, authorizationList, blobVersionedHashes, maxFeePerBlobGas, ...(maxFeePerGas ? { maxFeePerGas, maxPriorityFeePerGas } : { gasPrice }) });
  const values = id === 100 ? { baseFee: b.baseFeePerGas, coinbase: b.miner, random: b.mixHash } : { baseFeePerGas: b.baseFeePerGas, feeRecipient: b.miner, prevRandao: b.mixHash };
  const taken = ([r]: any[]) => (r.mixHash === b.mixHash && r.miner?.toLowerCase() === b.miner.toLowerCase() && BigInt(r.baseFeePerGas) === BigInt(b.baseFeePerGas) ? undefined : "ignores the values of the block");
  return run(really, { gasLimit: b.gasLimit, ...values }, taken).catch(() => run(() => ({}), { gasLimit: "0x1dcd6500" }));
}
/** What everything else that this wallet sent in the same block has cost it. */
async function restOfWallet(id: ChainId, tx: any): Promise<bigint> {
  const b = await ask(id, "eth_getBlockByNumber", [tx.blockNumber, true], seen);
  const more: any[] = b.transactions.filter((t: any) => t.from === tx.from && t.hash !== tx.hash);
  const receipts: any[] = await Promise.all(more.map((t) => ask(id, "eth_getTransactionReceipt", [t.hash], seen)));
  return receipts.reduce((sum, r, i) => sum + BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice) + BigInt(r.l1Fee ?? 0) + (r.status === "0x1" ? BigInt(more[i].value) : 0n), 0n);
}
const alike = (r: any, really: any) => r.status === really.status && Number(r.gasUsed) === Number(really.gasUsed) && plain(r.logs ?? []).join() === plain(really.logs).join();

/** One sequence of real transactions on one test chain. */
export async function replay(id: ChainId, hashes: Hex[]): Promise<Compared[]> {
  const real = await Promise.all(hashes.map(async (hash) => {
    const [tx, receipt] = await Promise.all([ask(id, "eth_getTransactionByHash", [hash], seen), ask(id, "eth_getTransactionReceipt", [hash], seen)]);
    return { tx, receipt, block: await ask(id, "eth_getBlockByNumber", [tx.blockNumber, false], seen) };
  }));
  let clock = 0;
  const wallets = new Map<string, number>();
  const start = BigInt(real[0].tx.blockNumber) - 1n;
  const chain = await TestChain.start(id, () => clock, wallets, start);
  const out: Compared[] = [];
  let from = start + 1n;
  for (const { tx, receipt, block } of real) {
    clock = Number(block.timestamp);
    chain.baseFee = BigInt(block.baseFeePerGas);
    if (!wallets.has(tx.from)) wallets.set(tx.from, Number(await ask(id, "eth_getTransactionCount", [tx.from, "0x" + start.toString(16)])));
    // sent by the same wallet in between, and not part of this sequence
    wallets.set(tx.from, wallets.get(tx.from)! + Number(tx.nonce) - Number(await chain.handle("eth_getTransactionCount", [tx.from, "latest"])));
    const differences: string[] = [];
    let words = "";
    let ours = false; // something is wrong that nobody else's transaction can have caused
    try {
      const was = await chain.balance(tx.from as Address);
      await chain.send(bytes(tx), "replay");
      const mine: any = await chain.handle("eth_getTransactionReceipt", [tx.hash]);
      const t = chain.txs.at(-1)!;
      if (!mine) throw new Error("not mined: " + (chain.waitsFor(t) ?? chain.trouble.at(-1)));
      words = await inWords(chain, t);
      const check = (what: string, here: unknown, there: unknown) => String(here) === String(there) || !differences.push(what + " " + here + ", really " + there);
      check("status", mine.status, receipt.status);
      check("gas", Number(mine.gasUsed), Number(receipt.gasUsed));
      const [a, b] = [plain(mine.logs), plain(receipt.logs)];
      check("logs", a.length, b.length);
      const off = a.flatMap((l, i) => (b[i] !== undefined && l !== b[i] ? [i] : []));
      if (off.length) differences.push(off.length + " logs, the first is number " + off[0] + ":\n        here   " + a[off[0]] + "\n        really " + b[off[0]]);
      const byOthers = differences.length > 0; // perhaps: the run of its block shows it
      if (!check("price of the gas", Number(mine.effectiveGasPrice), Number(receipt.effectiveGasPrice))) ours = true;
      // the data fee is an estimate of the chain's own contract, at the prices Ethereum had when this test chain began. Later ones
      // of a sequence only show it: within ten minutes the real one can fall to half
      const [fee, really] = [Number(mine.l1Fee ?? 0), Number(receipt.l1Fee ?? 0)];
      if (!out.length && Math.abs(fee - really) > really * 0.25) ours = !check("data fee", fee, really);
      const left = await chain.balance(tx.from as Address);
      const at = async (block: bigint) => BigInt(await ask(id, "eth_getBalance", [tx.from, "0x" + block.toString(16)]));
      const [before, after] = [await at(BigInt(tx.blockNumber) - 1n), await at(BigInt(tx.blockNumber))];
      // everything it paid and got in coin, without the data fee, which was compared above
      const moved = left - was + BigInt(mine.l1Fee ?? 0);
      let should = after - before + BigInt(receipt.l1Fee ?? 0);
      if (moved !== should) should += await restOfWallet(id, tx);
      if (!check("coin of the wallet", formatUnits(moved, 18), formatUnits(should, 18)) && !byOthers) ours = true;
      if (really) words += "   data fee " + fee + ", really " + really;
    } catch (e) {
      differences.push((e as Error).message);
    }
    // what never ran here is not the same, whatever its block does
    const again = words && differences.length && !ours && real.length === 1 ? await itsBlock(id, tx).catch((e: Error) => void differences.push("behind its block: " + e.message)) : undefined;
    const behind = again && alike(again.get(tx.hash), receipt) ? again.size - 1 : undefined;
    const others = differences.length && behind === undefined ? await inBetween(id, from, receipt, new Set(real.map((r) => r.tx.hash)), again ?? undefined).catch((e: Error) => ["not looked up: " + e.message]) : [];
    out.push({ hash: tx.hash, same: !differences.length || behind !== undefined, behind, words, differences, others });
    from = BigInt(receipt.blockNumber);
  }
  return out;
}

/** The newest transactions that split, merged or redeemed something on Seer, found by what they left in the logs. */
export async function newest(id: ChainId, many: number): Promise<Hex[]> {
  const kinds = ["PositionSplit(address,address,bytes32,bytes32,uint256[],uint256)", "PositionsMerge(address,address,bytes32,bytes32,uint256[],uint256)", "PayoutRedemption(address,address,bytes32,bytes32,uint256[],uint256)"];
  const found = new Set<Hex>();
  let to = Number((await ask(id, "eth_getBlockByNumber", ["latest", false])).number) - 5;
  for (let asked = 0; found.size < many && asked < 60; asked++, to -= 9000) {
    const logs: any[] = await ask(id, "eth_getLogs", [{ address: PLACES[id].conditionalTokens, topics: [kinds.map((k) => keccak256(toHex(k)))], fromBlock: "0x" + (to - 8999).toString(16), toBlock: "0x" + to.toString(16) }]);
    for (const l of logs.reverse()) found.add(l.transactionHash);
  }
  return [...found].slice(0, many);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [chain, ...rest] = process.argv.slice(2);
  if (rest[0] === "newest" && Number(chain) in PLACES) rest.splice(0, 2, (await newest(Number(chain) as ChainId, Number(rest[1] ?? 10))).join(" , "));
  const sequences = rest.join(" ").split(",").map((s) => s.trim().split(/\s+/).filter(Boolean) as Hex[]).filter((s) => s.length);
  if (!sequences.length || !(Number(chain) in PLACES)) {
    console.error("usage: node node_modules/tsx/dist/cli.mjs tests/live/chain/replay.ts <chain> <hash> [<hash> ...] [, <hash> ...]   or   <chain> newest <how many>");
    process.exit(2);
  }
  let bad = 0;
  for (const s of sequences) {
    const all = await replay(Number(chain) as ChainId, s).catch((e: Error): Compared[] => [{ hash: s[0], same: false, words: "", differences: [e.message], others: [] }]);
    if (sequences.length > 1 || s.length > 1) console.log("-- " + s.length + " in a row");
    for (const r of all) {
      console.log((r.same ? "same       " : "DIFFERENT  ") + r.hash + "  " + r.words);
      if (r.same && r.differences.length) console.log("      behind the " + r.behind + " transactions before it in its block; alone it differs in " + r.differences.map((d) => d.split("\n")[0].replace(/,? *the first is.*/, "")).join("; "));
      else for (const d of r.differences) console.log("      " + d);
      if (!r.same) console.log(r.others.length ? "      In between, others touched the same contracts: " + [...r.others].sort((a, b) => b.length - a.length).slice(0, 3).join(", ") + (r.others.length > 3 ? " and " + (r.others.length - 3) + " more" : "") : "      Nobody else touched the same contracts in between.");
      if (!r.same) bad++;
    }
  }
  console.log(bad ? bad + " did not come out as they really did" : "all came out exactly as they really did");
  process.exitCode = bad ? 1 : 0;
}
