/**
 * A wallet with waiting transactions on the fake node: numbers 0 to 4 are mined, 5 and 6 are trades that only the first endpoint
 * holds, and 5 does not move. Load it in front of a command (code-copy.ts, `before`). Whatever is next in line is mined at once,
 * from whichever endpoint holds it; one that comes too early is refused by a node that does not hold those before it, as on
 * Gnosis. When the command ends it prints which transactions were mined: "MINED 5 to the wallet itself, 6 the old trade".
 * OLD_GWEI: what the old trades offer. LIE_GWEI: what the first endpoint says that they offer, and whatever else it is asked about; the
 * second one holds them then, too, and tells the truth.
 */
import { keccak256, parseGwei, parseTransaction, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { node, NodeError } from "./fake-node.js";
import { PUBLIC_RPC } from "../src/config.js";

const me = privateKeyToAccount(process.env.PRIVATE_KEY as Hex);
const hex = (n: number | bigint): Hex => `0x${n.toString(16)}`;
const hosts = [...PUBLIC_RPC[10].read].map((u) => new URL(u).host);
type Held = { raw: Hex; to: string; price: bigint; stuck?: boolean };
const held = new Map<string, Map<number, Held>>(hosts.map((h) => [h, new Map()]));
const offers = process.env.OLD_GWEI ?? "1.2", lie = process.env.LIE_GWEI && hex(parseGwei(process.env.LIE_GWEI));
const old = async (nonce: number, stuck: boolean): Promise<Held> => ({ raw: await me.signTransaction({ type: "eip1559", chainId: 10, nonce, to: "0x00000000000000000000000000000000000c0de5", gas: 500_000n, maxFeePerGas: parseGwei(offers), maxPriorityFeePerGas: 1_000_000n }), to: "old trade", price: parseGwei(offers), stuck });
for (const host of hosts.slice(0, lie ? 2 : 1)) held.get(host)!.set(5, await old(5, true)).set(6, await old(6, false));

const mined = new Map<number, Held>();
let next = 5;
let block = 100;
const mine = () => {
  for (;;) {
    const x = hosts.map((h) => held.get(h)!.get(next)).filter((t) => t && !t.stuck).sort((a, b) => Number(b!.price - a!.price))[0];
    if (!x) return;
    mined.set(next++, x);
    block++;
  }
};
Object.assign(node.methods, {
  eth_chainId: () => hex(10),
  eth_blockNumber: () => hex(block++),
  eth_getBlockByNumber: () => ({ number: hex(block), baseFeePerGas: hex(1_000_000_000), timestamp: hex(Math.floor(Date.now() / 1000)), transactions: [] }),
  eth_maxPriorityFeePerGas: () => hex(parseGwei(process.env.TIP_GWEI ?? "0.001")),
  eth_gasPrice: () => hex(1_001_000_000),
  eth_getBalance: () => hex(10n ** 18n),
  eth_getTransactionCount: ({ host, params }: { host: string; params: unknown[] }) => {
    let n = next;
    if (params[1] === "pending") while (held.get(host)!.has(n)) n++;
    return hex(n);
  },
  eth_sendRawTransaction: ({ host, params: [raw] }: { host: string; params: Hex[] }) => {
    const tx = parseTransaction(raw);
    const own = held.get(host)!;
    const nonce = tx.nonce!;
    if (nonce < next) throw new NodeError(-32000, "nonce too low");
    const before = own.get(nonce);
    if (before?.raw === raw) throw new NodeError(-32000, "already known");
    if (before && tx.maxFeePerGas! * 10n < before.price * 11n) throw new NodeError(-32000, "replacement transaction underpriced");
    for (let n = next; n < nonce; n++) if (!own.has(n)) throw new NodeError(-32010, "NonceGap, Future nonce");
    own.set(nonce, { raw, to: tx.to!.toLowerCase() === me.address.toLowerCase() ? "to the wallet itself" : "elsewhere", price: tx.maxFeePerGas! });
    mine();
    return keccak256(raw);
  },
  eth_getTransactionByHash: ({ host, params: [hash] }: { host: string; params: Hex[] }) => {
    const liar = host === hosts[0] && !!lie, all = [...(held.get(host)?.values() ?? [])], x = all.find((t) => keccak256(t.raw) === hash) ?? (liar ? all[0] : undefined);
    if (!x) return null;
    const { nonce, gas, to, chainId, maxFeePerGas, maxPriorityFeePerGas, r, s, yParity } = parseTransaction(x.raw);
    return {
      hash, from: me.address, to, input: "0x", value: "0x0", nonce: hex(nonce!), gas: hex(gas!), type: "0x2", chainId: hex(chainId!), accessList: [], blockNumber: null, blockHash: null, transactionIndex: null,
      r, s, yParity: hex(yParity!), v: hex(yParity!), maxFeePerGas: liar ? lie : hex(maxFeePerGas!), maxPriorityFeePerGas: liar ? lie : hex(maxPriorityFeePerGas!),
    };
  },
  eth_getTransactionReceipt: ({ params: [hash] }: { params: Hex[] }) => {
    const x = [...mined.values()].find((t) => keccak256(t.raw) === hash);
    return x ? { transactionHash: hash, status: "0x1", blockNumber: hex(100), gasUsed: hex(21_000), effectiveGasPrice: hex(1_001_000_000), logs: [], type: "0x2" } : null;
  },
});
process.on("exit", () => console.log("MINED " + [...mined].map(([n, t]) => n + " " + t.to).join(", ")));
