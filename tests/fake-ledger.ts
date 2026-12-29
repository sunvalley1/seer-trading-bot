/**
 * A chain with money on it, for tests: the coin that a person sends, the savings dollar, and everybody who changes one into the other,
 * each with its own arithmetic. It is read, simulates, and takes signed transactions, which are mined at once and cost their gas.
 *
 * `answerWith(ledger)` puts it behind the endpoints of fake-node.ts, `serve(...ledgers)` behind an address for programs of their own.
 * What it does not know is asked of fake-node.ts, where a test may have put pools (fake-pools.ts), or of what the test names.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import "./own-records.js";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, erc20Abi, keccak256, multicall3Abi, numberToHex, parseAbi, parseTransaction, recoverTransactionAddress, type Abi, type AbiFunction, type Address, type Hex } from "viem";
import { SAVINGS_RATE, SAVINGS_XDAI_ADAPTER, SPARK_PSM3, USD_FEEDS, WRAPPED_NATIVE, type ChainId } from "../src/config.js";
import { DEXES, erc20FullAbi, swapRouter02Abi, univ3RouterAbi } from "../src/dex.js";
import { COIN, SAVINGS } from "../src/fund.js";
import { openAnywhere } from "./any-port.js";
import { node, NodeError, Revert, revertData } from "./fake-node.js";
import { exchange, FakePool } from "./fake-pools.js";

export const NATIVE = "native";
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const ZERO = "0x0000000000000000000000000000000000000000";
/** where Optimism and Base say what the data of a transaction costs on Ethereum */
const L1_FEES = "0x420000000000000000000000000000000000000f";
const E27 = 10n ** 27n;
const abi = [
  ...erc20FullAbi,
  ...swapRouter02Abi,
  ...parseAbi([
    "function transfer(address to, uint256 amount) returns (bool)",
    "function convertToAssets(uint256 shares) view returns (uint256)",
    "function getConversionRate() view returns (uint256)",
    "function deposit(uint256 assets, address receiver) returns (uint256)",
    "function redeem(uint256 shares, address receiver, address owner) returns (uint256)",
    "function deposit() payable",
    "function withdraw(uint256 amount)",
    "function depositXDAI(address receiver) payable returns (uint256)",
    "function redeemXDAI(uint256 shares, address receiver) payable returns (uint256)",
    "function pocket() view returns (address)",
    "function previewSwapExactIn(address assetIn, address assetOut, uint256 amountIn) view returns (uint256)",
    "function swapExactIn(address assetIn, address assetOut, uint256 amountIn, uint256 minAmountOut, address receiver, uint256 referralCode) returns (uint256)",
    "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
    "function getL1Fee(bytes) view returns (uint256)",
    "function l1BaseFee() view returns (uint256)",
    "function getEthBalance(address) view returns (uint256)",
    "function getChainId() view returns (uint256)",
    "function totalSupply() view returns (uint256)",
  ]),
  ...multicall3Abi,
] as unknown as Abi;
const events = parseAbi([
  "event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)",
  "event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares)",
]);
/** The chains' own coins as tokens. */
const wrapping = parseAbi(["event Deposit(address indexed dst, uint256 wad)", "event Withdrawal(address indexed src, uint256 wad)"]);
const numbers = (...n: bigint[]) => encodeAbiParameters(n.map(() => ({ type: "uint256" as const })), n);

const key = (a: string) => a.toLowerCase();
const hex = (n: number | bigint): Hex => numberToHex(n);
interface Log {
  address: Address;
  topics: Hex[];
  data: Hex;
}
interface State {
  money: Map<string, bigint>;
  allowed: Map<string, bigint>;
  nonces: Map<string, number>;
  sqrt?: number;
}
export interface Sent {
  from: Address;
  to: Address;
  /** the function, or "" when only coins were sent */
  does: string;
  value: bigint;
  hash: Hex;
  block: bigint;
  ok: boolean;
}

export class Ledger {
  block = 1_000n;
  /** time goes by: whoever asks for the number of the newest block finds a higher one the next time */
  clock = true;
  /** the coin for one savings dollar, with 27 decimals */
  rate = (125n * E27) / 100n;
  /** wei for a unit of gas. Whoever sends offers more, and pays this */
  gasPrice: bigint;
  /** gas that a transaction uses, whatever it does */
  gasUsed = 100_000n;
  /** what the feeds say one of a coin is worth in dollars; 0 is a feed that has stopped */
  dollars = new Map<string, number>();
  /** who answers for contracts that are not of this chain's making: the markets, say */
  others: (to: Address, data: Hex) => Hex = (to, data) => node.call({ to, data });
  /** other tokens, by address in small letters */
  tokens = new Map<string, { symbol: string; decimals: number }>();
  /** transactions of every wallet that the endpoints know of and nobody mines */
  waiting = 0;
  /** addresses that are a wallet made of a contract */
  safes = new Set<string>();
  /** "token address": the coins that somebody may not get, by the word of who issues them, in small letters */
  barred = new Set<string>();
  /** the one pool, of the savings dollar against the coin that a person sends */
  pool?: FakePool;
  /** by the path or host of an endpoint: how many blocks it is behind */
  late: Record<string, number> = {};
  /** An error instead of the answer. `where`: the path of the endpoint in a program, its host in this one. */
  trouble: (method: string, params: any[], where: string) => Error | undefined = () => undefined;
  readonly sent: Sent[] = [];
  asked: string[] = [];
  private state: State = { money: new Map(), allowed: new Map(), nonces: new Map() };
  private readonly past = new Map<bigint, State>();
  private readonly receipts = new Map<string, { block: bigint; receipt: object; tx: object }>();
  readonly root: Address;
  readonly coin?: Address;
  constructor(readonly chain: ChainId) {
    this.root = SAVINGS[chain].address;
    this.coin = COIN[chain].address;
    this.gasPrice = { 1: 10n ** 8n, 10: 10n ** 6n, 100: 10n ** 9n, 8453: 6n * 10n ** 6n }[chain];
  }

  has(who: string, token: string = NATIVE): bigint {
    return this.state.money.get(key(token) + " " + key(who)) ?? 0n;
  }
  give(who: string, amount: bigint, token: string = NATIVE): this {
    this.state.money.set(key(token) + " " + key(who), this.has(who, token) + amount);
    return this;
  }
  allowance(token: string, owner: string, spender: string): bigint {
    return this.state.allowed.get([token, owner, spender].map(key).join(" ")) ?? 0n;
  }
  /** This wallet has sent so many transactions before. */
  nonce(who: string, sent: number): void {
    this.state.nonces.set(key(who), sent);
  }
  /** Spark's exchange has this much of both. */
  spark(coin: bigint, root: bigint): this {
    const psm = SPARK_PSM3[this.chain]!;
    return this.give(psm, coin - this.has(psm, this.coin), this.coin).give(psm, root - this.has(psm, this.root), this.root);
  }
  /** A pool with this price, in the coin for one savings dollar, and about so much of the coin on either side of it. */
  uniswap(price: number, money = 5_000, fee = 0.0005): this {
    this.pool = new FakePool({ address: this.root, decimals: 18 }, { address: this.coin!, decimals: 6 }, { price, from: price * 0.98, to: price * 1.02, money, fee });
    exchange(this.chain, { plain: [this.pool] });
    this.give(this.pool.address, 10n ** 24n, this.root).give(this.pool.address, 10n ** 12n, this.coin);
    return this;
  }
  /** `blocks` go by in which nothing happens to this wallet. */
  wait(blocks = 1n): void {
    for (let i = 0n; i < blocks; i++) this.past.set(this.block++, structuredClone(this.state));
  }

  // ---------------------------------------------------------------- the contracts

  private move(token: string, from: string, to: string, amount: bigint, logs: Log[]): void {
    if (this.has(from, token) < amount) throw new Revert("not enough of it");
    if (this.barred.has(key(token) + " " + key(to))) throw new Revert("this address is blacklisted");
    this.give(from, -amount, token).give(to, amount, token);
    if (token === NATIVE) return;
    // these two tell in words of their own that they were made or taken back (seen on the real chains)
    if ([from, to].includes(ZERO) && [this.chain === 1 ? this.root : "", WRAPPED_NATIVE[this.chain] ?? ""].map(key).includes(key(token))) return;
    logs.push({ address: token as Address, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: from as Address, to: to as Address } }) as Hex[], data: numbers(amount) });
  }
  /** What a vault writes when its shares are made or taken back. */
  private vault(what: "Deposit" | "Withdraw", sender: string, receiver: string, owner: string, assets: bigint, shares: bigint, logs: Log[]): void {
    const args = what === "Deposit" ? { sender: sender as Address, owner: owner as Address } : { sender: sender as Address, receiver: receiver as Address, owner: owner as Address };
    logs.push({ address: this.root, topics: encodeEventTopics({ abi: events, eventName: what, args } as never) as Hex[], data: numbers(assets, shares) });
  }
  private take(token: string, owner: string, spender: string, amount: bigint, logs: Log[], to: string = spender): void {
    const left = this.allowance(token, owner, spender) - amount;
    if (left < 0n) throw new Revert("nobody allowed that");
    this.state.allowed.set([token, owner, spender].map(key).join(" "), left);
    this.move(token, owner, to, amount, logs);
  }
  private make(token: string, to: string, amount: bigint, logs: Log[]): void {
    this.give(ZERO, amount, token);
    this.move(token, ZERO, to, amount, logs);
  }
  private get scale(): bigint {
    return 10n ** BigInt(18 - COIN[this.chain].decimals);
  }
  private worth(root: bigint): bigint {
    return (root * this.rate) / E27 / this.scale;
  }
  private buys(coin: bigint): bigint {
    return (coin * this.scale * E27) / this.rate;
  }

  /** What a call does, and what it says; throws a Revert. The state is changed. */
  private run(from: string, to: string, data: Hex, value: bigint, logs: Log[], at: bigint): Hex {
    if (value) this.move(NATIVE, from, to, value, logs);
    if (data === "0x") return "0x";
    let name: string, args: any[];
    try {
      const d = decodeFunctionData({ abi, data });
      [name, args] = [d.functionName, [...(d.args ?? [])]];
    } catch {
      return this.others(to as Address, data);
    }
    const say = (...x: unknown[]): Hex => {
      const f = (abi as AbiFunction[]).find((f) => f.type === "function" && f.name === name && f.inputs.length === args.length)!;
      return encodeAbiParameters(f.outputs, x as never);
    };
    const me = key(to), { root, coin, chain } = this;
    if (me === MULTICALL3) {
      if (name === "getEthBalance") return say(this.has(args[0]));
      if (name === "getChainId") return say(BigInt(chain));
      return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: (args[0] as Array<{ target: Address; allowFailure: boolean; callData: Hex }>).map((c) => {
        try {
          return { success: true, returnData: this.run(to, c.target, c.callData, 0n, logs, at) };
        } catch (e) {
          if (!(e instanceof Revert)) throw e;
          return { success: false, returnData: revertData(e.reason) };
        }
      }) });
    }
    if (name === "latestRoundData" || (name === "decimals" && Object.values(USD_FEEDS[chain] ?? {}).some((f) => key(f) === me))) {
      const [of] = Object.entries(USD_FEEDS[chain] ?? {}).find(([, f]) => key(f) === me)!, usd = this.dollars.get(of) ?? (key(WRAPPED_NATIVE[chain]!) === of && chain !== 100 ? 1_500 : 1);
      return name === "decimals" ? say(8) : say(1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(Math.floor(Date.now() / 1000)), 1n);
    }
    if (me === key(SAVINGS_RATE[chain]?.[key(root)]?.provider ?? "")) return say(this.rate);
    if (me === L1_FEES) return say(1_000_000n);
    if (me === key(SPARK_PSM3[chain] ?? "")) {
      const gives = () => (key(args[0]) === key(coin!) ? this.buys(args[2]) : this.worth(args[2]));
      if (name === "pocket") return say(to);
      if (name === "previewSwapExactIn") return say(gives());
      if (gives() < args[3]) throw new Revert("too little comes out");
      const out = gives();
      this.take(args[0], from, to, args[2], logs);
      this.move(args[1], to, args[4], out, logs);
      return say(out);
    }
    if (chain === 100 && me === key(SAVINGS_XDAI_ADAPTER)) {
      if (name === "depositXDAI") {
        this.make(root, args[0], this.buys(value), logs);
        this.vault("Deposit", to, args[0], args[0], value, this.buys(value), logs);
        return say(this.buys(value));
      }
      const pays = this.worth(args[0]);
      this.take(root, from, to, args[0], logs, ZERO);
      this.vault("Withdraw", to, to, from, pays, args[0], logs);
      this.give(args[1], pays);
      return say(pays);
    }
    if (chain === 1 && me === key(root) && (name === "redeem" || (name === "deposit" && args.length === 2))) {
      if (name === "deposit") {
        this.take(coin!, from, to, args[0], logs);
        this.make(root, args[1], this.buys(args[0]), logs);
        this.vault("Deposit", from, args[1], args[1], args[0], this.buys(args[0]), logs);
        return say(this.buys(args[0]));
      }
      if (key(args[2]) !== key(from)) throw new Revert("nobody allowed that");
      this.move(root, from, ZERO, args[0], logs);
      this.make(coin!, args[1], this.worth(args[0]), logs);
      this.vault("Withdraw", from, args[1], from, this.worth(args[0]), args[0], logs);
      return say(this.worth(args[0]));
    }
    if (me === key(DEXES[chain].router) && this.pool) {
      const [until, [inside]] = args as [bigint, Hex[]], [q] = decodeFunctionData({ abi: univ3RouterAbi, data: inside }).args as unknown as [{ tokenIn: Address; tokenOut: Address; recipient: Address; amountIn: bigint; amountOutMinimum: bigint; sqrtPriceLimitX96: bigint }];
      if (until < BigInt(Math.floor(Date.now() / 1000))) throw new Revert("too late");
      const r = this.pool.swap(q.tokenIn, "in", q.amountIn, q.sqrtPriceLimitX96);
      if (r.out < q.amountOutMinimum) throw new Revert("Too little received");
      this.pool.sqrt = Number(r.after) / 2 ** 96;
      this.take(q.tokenIn, from, to, r.in, logs, this.pool.address);
      this.move(q.tokenOut, this.pool.address, q.recipient, r.out, logs);
      return say([encodeAbiParameters([{ type: "uint256" }], [r.out])]);
    }
    if (me === key(WRAPPED_NATIVE[chain] ?? "") && (name === "withdraw" || name === "deposit")) {
      const amount = name === "deposit" ? value : (args[0] as bigint);
      if (name === "deposit") this.make(to, from, value, logs);
      else {
        this.move(to, from, ZERO, args[0], logs);
        this.give(to, 0n - args[0]).give(from, args[0]);
      }
      logs.push({ address: to as Address, topics: encodeEventTopics({ abi: wrapping, eventName: name === "deposit" ? "Deposit" : "Withdrawal", args: name === "deposit" ? { dst: from as Address } : { src: from as Address } } as never) as Hex[], data: numbers(amount) });
      return "0x";
    }
    // the tokens
    if (name === "balanceOf") return say(this.has(args[0], to));
    if (name === "allowance") return say(this.allowance(to, args[0], args[1]));
    if (name === "decimals") return say(this.tokens.get(me)?.decimals ?? (me === key(coin ?? "") ? COIN[chain].decimals : 18));
    if (name === "symbol") return say(this.tokens.get(me)?.symbol ?? (me === key(root) ? SAVINGS[chain].symbol : me === key(coin ?? "") ? COIN[chain].symbol : me === key(WRAPPED_NATIVE[chain]!) ? (chain === 100 ? "WXDAI" : "WETH") : "TOKEN"));
    if (name === "totalSupply" && (this.tokens.has(me) || [root, coin, WRAPPED_NATIVE[chain]].some((t) => t && key(t) === me))) return say(10n ** 24n);
    if (name === "convertToAssets") return say((args[0] * this.rate) / E27);
    if (name === "approve") {
      this.state.allowed.set([to, from, args[0]].map(key).join(" "), args[1]);
      return say(true);
    }
    if (name === "transfer") {
      this.move(to, from, args[0], args[1], logs);
      // Ethereum's USDT is older than the rule that a token answers "true" here: it moves the money and says nothing
      return me === "0xdac17f958d2ee523a2206206994597c13d831ec7" ? "0x" : say(true);
    }
    return this.others(to as Address, data);
  }

  /** Does it and takes it back again: the state is as it was. */
  private trying<T>(work: () => T, as: State = this.state): T {
    const [now, sqrt] = [this.state, this.pool?.sqrt];
    this.state = structuredClone(as);
    if (this.pool && as.sqrt !== undefined) this.pool.sqrt = as.sqrt;
    try {
      return work();
    } finally {
      this.state = now;
      if (this.pool) this.pool.sqrt = sqrt!;
    }
  }

  private async mine(raw: Hex): Promise<Hex> {
    const hash = keccak256(raw), tx = parseTransaction(raw as `0x02${string}`), from = await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` });
    if (this.receipts.has(hash)) throw new NodeError(-32000, "already known");
    const nonce = this.state.nonces.get(key(from)) ?? 0, value = tx.value ?? 0n, data = tx.data ?? "0x", to = tx.to!;
    if (tx.nonce !== nonce && (tx.nonce ?? 0) < nonce) throw new NodeError(-32000, "nonce too low");
    if (tx.nonce !== nonce && (tx.nonce ?? 0) > nonce) throw new NodeError(-32000, "a number before this one is missing: " + nonce);
    if (this.has(from) < value + tx.gas! * tx.maxFeePerGas!) throw new NodeError(-32000, "insufficient funds for gas * price + value");
    this.past.set(this.block++, structuredClone({ ...this.state, sqrt: this.pool?.sqrt }));
    const logs: Log[] = [], before = structuredClone(this.state);
    let ok = true;
    try {
      this.run(from, to, data, value, logs, this.block);
    } catch (e) {
      if (!(e instanceof Revert)) throw e;
      [this.state, ok] = [before, false];
    }
    this.state.nonces.set(key(from), nonce + 1);
    const used = data === "0x" ? 21_000n : this.gasUsed;
    this.give(from, -used * this.gasPrice);
    let does = "";
    try {
      if (data !== "0x") does = decodeFunctionData({ abi, data }).functionName;
    } catch {
      does = data.slice(0, 10);
    }
    this.sent.push({ from, to: to as Address, does, value, hash, block: this.block, ok });
    const place = { blockHash: "0x" + "ab".repeat(32), blockNumber: hex(this.block), transactionIndex: "0x0" };
    this.receipts.set(hash, { block: this.block, tx: { hash, ...place, from, to, nonce: hex(nonce), value: hex(value), input: data, gas: hex(tx.gas!), maxFeePerGas: hex(tx.maxFeePerGas!), maxPriorityFeePerGas: hex(tx.maxPriorityFeePerGas ?? 0n), type: "0x2", chainId: hex(this.chain) }, receipt: { ...place, transactionHash: hash, from, to, contractAddress: null, cumulativeGasUsed: hex(used), gasUsed: hex(used), effectiveGasPrice: hex(this.gasPrice), logs: ok ? logs.map((l, i) => ({ ...l, ...place, logIndex: hex(i), transactionHash: hash, removed: false })) : [], logsBloom: "0x" + "00".repeat(256), status: ok ? "0x1" : "0x0", type: "0x2" } });
    return hash;
  }

  // ---------------------------------------------------------------- the endpoint

  async reply(method: string, params: any[], where = ""): Promise<unknown> {
    this.asked.push(where + " " + method);
    const wrong = this.trouble(method, params, where);
    if (wrong) throw wrong;
    // one that is behind answers everything with what was
    let at = this.block - BigInt(this.late[where] ?? 0), state = this.state;
    if (at < this.block) {
      while (!this.past.has(at) && at > 0n) at--;
      state = this.past.get(at) ?? this.state;
    }
    const as = <T>(work: () => T) => this.trying(work, state);
    const call = (t: any) => this.run(t.from ?? ZERO, t.to, t.data ?? t.input ?? "0x", BigInt(t.value ?? 0), [], at);
    if (method === "eth_chainId") return hex(this.chain);
    if (method === "eth_blockNumber") {
      if (this.clock) this.wait();
      return hex(at);
    }
    if (method === "eth_getBlockByNumber") return { number: hex(at), timestamp: hex(Math.floor(Date.now() / 1000) - 1), baseFeePerGas: hex((this.gasPrice * 9n) / 10n), gasLimit: hex(30_000_000), transactions: [] };
    if (method === "eth_gasPrice") return hex(this.gasPrice);
    if (method === "eth_maxPriorityFeePerGas") return hex(this.gasPrice / 10n);
    if (method === "eth_getBalance") return hex(as(() => this.has(params[0])));
    if (method === "eth_getTransactionCount") return hex((state.nonces.get(key(params[0])) ?? 0) + (params[1] === "pending" ? this.waiting : 0));
    if (method === "eth_getCode") return this.isContract(params[0]) ? "0x6001" : "0x";
    if (method === "eth_call") {
      // at a block with a number: one that is not there yet is no block
      const of = /^0x/.test(params[1] ?? "") ? BigInt(params[1]) : at;
      if (of > at) throw new NodeError(-32000, "header not found");
      return this.trying(() => call(params[0]), of < at ? (this.past.get(of) ?? state) : state);
    }
    if (method === "eth_estimateGas") {
      as(() => call(params[0]));
      return hex((params[0].data ?? params[0].input ?? "0x") !== "0x" ? this.gasUsed : this.safes.has(key(params[0].to)) ? 27_000n : 21_000n);
    }
    if (method === "eth_simulateV1") {
      return as(() => [{ calls: params[0].blockStateCalls[0].calls.map((c: any) => {
        const logs: Log[] = [], before = structuredClone(this.state);
        if (this.has(c.from) < BigInt(c.value ?? 0)) throw new NodeError(-38014, "insufficient funds for gas * price + value");
        try {
          return { status: "0x1", gasUsed: hex(this.gasUsed), returnData: this.run(c.from, c.to, c.data, BigInt(c.value ?? 0), logs, at), logs };
        } catch (e) {
          if (!(e instanceof Revert)) throw e;
          this.state = before;
          return { status: "0x0", gasUsed: hex(this.gasUsed), returnData: revertData(e.reason), logs: [], error: { code: 3, message: "execution reverted", data: revertData(e.reason) } };
        }
      }) }]);
    }
    if (method === "eth_sendRawTransaction") return this.mine(params[0]);
    if (method === "eth_getTransactionReceipt") {
      const r = this.receipts.get(params[0]);
      return r && r.block <= at ? r.receipt : null;
    }
    // it is known everywhere at once, also where its block is not there yet
    if (method === "eth_getTransactionByHash") return this.receipts.get(params[0])?.tx ?? null;
    throw new NodeError(-32601, "this endpoint does not do " + method);
  }
  private isContract(a: string): boolean {
    const { chain, root, coin } = this;
    return this.safes.has(key(a)) || this.tokens.has(key(a)) || [MULTICALL3, root, coin, WRAPPED_NATIVE[chain], SPARK_PSM3[chain], SAVINGS_XDAI_ADAPTER].some((x) => x && key(x) === key(a)) || node.contracts.has(key(a));
  }
}

/** An address for the programs that a test starts, and what they have to have in their environment to ask it and nobody else. */
export async function serve(...ledgers: Ledger[]): Promise<{ env: Record<string, string>; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", async () => {
      // a program of another test can still ask here, because its own endpoint had this port before
      if (!body) return void res.writeHead(400).end();
      const ledger = ledgers.find((l) => req.url === "/" + l.chain)!;
      const one = async (q: { id: number; method: string; params?: any[] }) => {
        try {
          return { jsonrpc: "2.0", id: q.id, result: await ledger.reply(q.method, q.params ?? [], req.url!) };
        } catch (e) {
          if (e instanceof NodeError) return { jsonrpc: "2.0", id: q.id, error: { code: e.code, message: e.message } };
          const why = e instanceof Revert ? e.reason : (e as Error).message;
          return { jsonrpc: "2.0", id: q.id, error: { code: 3, message: "execution reverted" + (why ? ": " + why : ""), data: revertData(why) } };
        }
      };
      const q = JSON.parse(body), out = Array.isArray(q) ? await Promise.all(q.map(one)) : await one(q);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
    });
  });
  await openAnywhere(server);
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/", wall = "http://127.0.0.1:9";
  const env = { ...Object.fromEntries(ledgers.map((l) => ["RPC_URL_" + l.chain, url + l.chain])), NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: wall, HTTP_PROXY: wall, NO_PROXY: "127.0.0.1" };
  return { env, close: () => new Promise<void>((done) => (server.closeAllConnections(), server.close(() => done()))) };
}

/** All endpoints of fake-node.ts answer with this chain. */
export function answerWith(ledger: Ledger): Ledger {
  for (const method of ["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_gasPrice", "eth_maxPriorityFeePerGas", "eth_getBalance", "eth_getTransactionCount", "eth_getCode", "eth_call", "eth_estimateGas", "eth_simulateV1", "eth_sendRawTransaction", "eth_getTransactionReceipt", "eth_getTransactionByHash"])
    node.methods[method] = ({ host, params }) => ledger.reply(method, params, host);
  return ledger;
}
