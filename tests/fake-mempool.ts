/**
 * A chain on top of fake-node.ts that takes transactions: numbers (nonces), a pool of those that wait, and blocks. A new transaction with
 * a number that waits takes the place of the old one if it offers a tenth more in both fees, as every real node wants. `chain.fate`
 * decides what becomes of each that comes in; a test changes it.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { keccak256, parseTransaction, recoverTransactionAddress, type Address, type Hex } from "viem";
import { openAnywhere } from "./any-port.js";
import { node, NodeError, type Asked } from "./fake-node.js";

export interface FakeTx {
  hash: Hex;
  from: Address;
  to: Address;
  input: Hex;
  nonce: number;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /** the endpoints that have it */
  hosts: Set<string>;
  /** taken, and gone: whoever is given it says yes and does not keep it */
  lost?: boolean;
  block?: number;
  status?: "0x1" | "0x0";
  logs?: object[];
}
const hex = (n: number | bigint): Hex => `0x${n.toString(16)}`;

export class FakeChain {
  txs: FakeTx[] = [];
  base = 1_000_000_000n;
  block = 1_000;
  /** the time of the newest block, in seconds */
  time = () => Math.floor(Date.now() / 1000);
  /** transactions that a wallet had sent before */
  before = 7;
  /** "mine" it now, "keep" it waiting, "revert" it, "lose" it (taken, and nobody ever has it) */
  fate: (tx: FakeTx, nth: number) => "mine" | "keep" | "revert" | "lose" = () => "mine";
  /** so many more transactions of a wallet are known than the blocks show that this endpoint has: it is behind the others */
  ahead = 0;
  /** receipts are not shown */
  hidden = false;
  /** every one that was given to an endpoint, with the host */
  offers: Array<{ host: string; hash: Hex }> = [];

  /** The versions that were signed, in order. */
  get signed(): FakeTx[] {
    return this.txs;
  }
  mined = (from?: Address) => this.txs.filter((t) => t.block !== undefined && (!from || t.from.toLowerCase() === from.toLowerCase()));
  count = (wallet: Address, atBlock = this.block) => this.before + this.mined(wallet).filter((t) => t.block! <= atBlock).length;
  waiting = (wallet: Address) => this.txs.filter((t) => t.block === undefined && t.from.toLowerCase() === wallet.toLowerCase() && t.hosts.size && t.nonce >= this.count(wallet));

  mine(tx: FakeTx, status: "0x1" | "0x0" = "0x1"): void {
    tx.block = ++this.block;
    tx.status = status;
    for (const other of this.txs) if (other !== tx && other.nonce === tx.nonce && other.block === undefined) other.hosts.clear(); // the number is used up
  }
  /** Something that this bot did not send. */
  other(from: Address, nonce: number, to: Address = from, input: Hex = "0x"): FakeTx {
    const tx: FakeTx = { hash: keccak256(hex(BigInt(this.txs.length) + 10n ** 30n)), from, to, input, nonce, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, hosts: new Set(["elsewhere"]) };
    this.txs.push(tx);
    return tx;
  }
  shown = (t: FakeTx) => ({ hash: t.hash, from: t.from, to: t.to, input: t.input, nonce: hex(t.nonce), value: "0x0", gas: "0x1", type: "0x2", chainId: "0xa", maxFeePerGas: hex(t.maxFeePerGas), maxPriorityFeePerGas: hex(t.maxPriorityFeePerGas), blockNumber: t.block === undefined ? null : hex(t.block), blockHash: null, transactionIndex: "0x0", v: "0x0", r: "0x1", s: "0x1" });

  async send({ host, params: [raw] }: Asked): Promise<Hex> {
    const hash = keccak256(raw);
    this.offers.push({ host, hash });
    const known = this.txs.find((t) => t.hash === hash);
    if (known) {
      if (known.block !== undefined) throw new NodeError(-32000, "nonce too low");
      if (known.hosts.has(host)) throw new NodeError(-32000, "already known");
      if (!known.lost) known.hosts.add(host);
      return hash;
    }
    const t = parseTransaction(raw);
    const from = await recoverTransactionAddress({ serializedTransaction: raw });
    const again = this.txs.find((x) => x.hash === hash); // another endpoint got it meanwhile
    if (again) return again.lost || again.hosts.add(host), hash;
    if (t.nonce! < this.count(from)) throw new NodeError(-32000, "nonce too low");
    const old = this.txs.find((x) => x.nonce === t.nonce && x.block === undefined && x.hosts.size && x.from === from);
    if (old && (t.maxFeePerGas! * 10n < old.maxFeePerGas * 11n || t.maxPriorityFeePerGas! * 10n < old.maxPriorityFeePerGas * 11n)) throw new NodeError(-32000, "replacement transaction underpriced");
    if (old) old.hosts.clear();
    const tx: FakeTx = { hash, from, to: t.to!, input: t.data ?? "0x", nonce: t.nonce!, maxFeePerGas: t.maxFeePerGas!, maxPriorityFeePerGas: t.maxPriorityFeePerGas!, hosts: new Set([host]) };
    this.txs.push(tx);
    const becomes = this.fate(tx, this.txs.length);
    if (becomes === "lose") (tx.lost = true), tx.hosts.clear();
    if (becomes !== "keep" && becomes !== "lose") this.mine(tx, becomes === "revert" ? "0x0" : "0x1");
    return hash;
  }

  /** Answers the questions about transactions and blocks for every endpoint of fake-node.ts. */
  serve(): this {
    Object.assign(node.methods, this.answers());
    return this;
  }
  answers(): Record<string, (asked: Asked) => unknown> {
    return {
      eth_sendRawTransaction: (a: Asked) => this.send(a),
      eth_blockNumber: () => hex(this.block),
      eth_getBlockByNumber: ({ params: [at, full] }: Asked) => {
        const number = /^0x/.test(at) ? Number(at) : this.block;
        return { number: hex(number), baseFeePerGas: hex(this.base), timestamp: hex(this.time() - (this.block - number) * 5), transactions: full ? this.txs.filter((t) => t.block === number).map(this.shown) : [] };
      },
      eth_getTransactionCount: ({ params: [wallet, at] }: Asked) => hex(at === "pending" ? this.count(wallet) + this.waiting(wallet).length + this.ahead : /^0x/.test(at) ? this.count(wallet, Number(at)) : this.count(wallet) + this.ahead),
      eth_getTransactionByHash: ({ params: [hash] }: Asked) => {
        const t = this.txs.find((t) => t.hash === hash);
        return t && (t.block !== undefined || t.hosts.size) ? this.shown(t) : null;
      },
      eth_getTransactionReceipt: ({ params: [hash] }: Asked) => {
        const t = this.txs.find((t) => t.hash === hash);
        if (!t || t.block === undefined || this.hidden) return null;
        const logs = (t.logs ?? []).map((l, i) => ({ blockNumber: hex(t.block!), logIndex: hex(i), transactionHash: hash, transactionIndex: "0x0", blockHash: "0x" + "11".repeat(32), removed: false, ...l }));
        return { transactionHash: hash, from: t.from, to: t.to, status: t.status, blockNumber: hex(t.block), gasUsed: hex(900_000), effectiveGasPrice: hex(1_001_000_000), logs, type: "0x2" };
      },
    };
  }
}

/**
 * The same chain for programs that a test starts, on 127.0.0.1. What is not about transactions is asked of `rest`, an endpoint of
 * fake-rpc.ts: markets, prices and what a wallet holds. `works`: the functions that never fail when they are tried out, with what they
 * return. `env` is for the program.
 */
export async function overHttp(chain: FakeChain, chainId: number, rest: Record<string, string>, works: Record<Hex, Hex> = {}): Promise<{ env: Record<string, string>; down: { is: boolean }; close: () => Promise<void> }> {
  const down = { is: false };
  const methods: Record<string, (asked: Asked) => unknown> = Object.assign(chain.answers(), { eth_maxPriorityFeePerGas: () => hex(1_000_000), eth_gasPrice: () => hex(chain.base + 1_000_000n), eth_getBalance: () => hex(10n ** 18n), eth_estimateGas: () => hex(1_000_000) });
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    // a program of another test can still ask here, because its own endpoint had this port before
    if (!body) return void res.writeHead(400).end();
    if (down.is) return void res.writeHead(503).end();
    const asked = JSON.parse(body), all = Array.isArray(asked) ? asked : [asked];
    const answered = Promise.all(
      all.map(async (q) => {
        const tried = q.method === "eth_call" ? works[(q.params[0].data ?? q.params[0].input).slice(0, 10) as Hex] : undefined;
        const own = tried ? () => tried : methods[q.method];
        if (!own) return new Promise((done, fail) => {
          const r = http.request(rest["RPC_URL_" + chainId], { method: "POST", headers: { "content-type": "application/json" } }, async (r) => {
            let text = "";
            for await (const part of r) text += part;
            if (r.statusCode === 200) done(JSON.parse(text));
            else fail(new Error("the endpoint behind this one said " + r.statusCode));
          });
          r.once("error", fail).end(JSON.stringify(q));
        });
        try {
          return { jsonrpc: "2.0", id: q.id, result: await own({ host: "127.0.0.1", method: q.method, params: q.params ?? [] }) };
        } catch (e) {
          return { jsonrpc: "2.0", id: q.id, error: { code: e instanceof NodeError ? e.code : -32000, message: (e as Error).message } };
        }
      }),
    );
    await answered.then(
      (answers) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(Array.isArray(asked) ? answers : answers[0])),
      () => res.writeHead(503).end(),
    );
  });
  await openAnywhere(server);
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/" + chainId;
  return { env: { ...rest, ["RPC_URL_" + chainId]: url }, down, close: () => new Promise<void>((done) => (server.closeAllConnections(), server.close(() => done()))) };
}
