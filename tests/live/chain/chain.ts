/**
 * One chain that goes on from a block of the real one, and only on this PC.
 *
 * Nothing is computed here. The chain is the list of what happened since that block, and every question is put to a real
 * node as one eth_simulateV1: the block it goes on from, everything on the list in front, the question last. So the chain's
 * own software and the real contracts answer, and every read sees what the transactions before it did. eth_simulateV1 checks
 * no signatures, which is what lets a test hand out money or answer a question as anybody.
 *
 * What a node does around the contracts is done here, because a simulation does not: signature, nonce, fee, gas limit, the
 * waiting line, receipts, blocks, the clock. And the fee itself: with fee fields, some nodes take half of it and some none.
 */
import { encodeFunctionData, encodePacked, hexToBigInt, keccak256, numberToHex as hex, parseAbi, parseTransaction, recoverTransactionAddress, serializeTransaction, size, type AccessList, type Address, type Hex } from "viem";
import { ask, habits, PLACES, RpcError, type ChainId } from "./endpoints.js";

/** State put in place by hand at the start of a block, as JSON-RPC spells it. */
export type Changes = Record<string, { balance?: Hex; code?: Hex; stateDiff?: Record<Hex, Hex> }>;
export interface Call {
  from: Address;
  to?: Address;
  data?: Hex;
  value?: bigint;
  gas?: bigint;
  accessList?: unknown;
}
/** What a simulated call came to. */
export interface Outcome {
  status: Hex;
  returnData: Hex;
  gasUsed: Hex;
  /** before refunds; some nodes leave it out */
  maxUsedGas?: Hex;
  logs: Array<{ address: Address; topics: Hex[]; data: Hex }>;
  error?: { code: number; message: string; data?: Hex };
}
/** A block as the outside sees it. Inside the simulation, blocks are counted without the empty ones between them. */
interface Point {
  number: bigint;
  time: number;
}
/** One entry of the list: what is changed by hand, then the calls. */
interface Step {
  time: number;
  before: Changes;
  /** `was`: status and gas when it happened; the same must come out every time the list is run again. `at`: the block it is in for the outside. */
  calls: Array<{ call: Call; was: string; at: bigint }>;
}
export interface Tx {
  /** 1 for the first transaction this chain accepted */
  n: number;
  hash: Hex;
  from: Address;
  to: Address;
  data: Hex;
  value: bigint;
  gas: bigint;
  nonce: number;
  maxFee: bigint;
  tip: bigint;
  type: Hex;
  accessList?: unknown;
  /** the signed bytes */
  raw: Hex;
  /** which endpoints it was handed to */
  hosts: Set<string>;
  /** a fault: stays in the waiting line; is mined only from this time on; fails although it need not; its receipt is not shown before this time */
  stuck?: boolean;
  due?: number;
  fails?: boolean;
  hiddenUntil?: number;
  /** a fault: every other node has heard of it already and says so; so many answers to its sender get lost on the way */
  heard?: boolean;
  lose?: number;
  replaced?: boolean;
  block?: Point;
  /** when that block was there, by the clock */
  mined?: number;
  gasUsed?: bigint;
  ok?: boolean;
  logs?: Outcome["logs"];
  /** what one gas cost, and what the data cost on Optimism and Base */
  price?: bigint;
  dataFee?: bigint;
}
/** What a node lets one transaction ask for (EIP-7825), and how many bytes it takes one with. */
const TX_GAS = 16_777_216n;
const TX_BYTES = 131_072;
/** What nodes give an eth_call that does not say how much it wants. */
const CALL_GAS = 50_000_000n;
/** The largest block that every node behind this simulates. */
const BLOCK_GAS = 500_000_000n;
const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";
const GAS_ORACLE: Address = "0x420000000000000000000000000000000000000F";
/** Accounts without a key that only exist in here. */
const SPARE: Address = `0x${keccak256("0x5eed01").slice(-40)}`;
const REVERTER: Address = `0x${keccak256("0x5eed02").slice(-40)}`;
const TYPES: Record<string, Hex> = { legacy: "0x0", eip2930: "0x1", eip1559: "0x2" };
const NOBODY: Address = "0x0000000000000000000000000000000000000000";
const same = (a?: string, b?: string) => a?.toLowerCase() === b?.toLowerCase();
const word = (x: string) => x.replace(/^0x/, "").toLowerCase().padStart(64, "0");
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);

export class TestChain {
  readonly txs: Tx[] = [];
  /** wei per gas; a test may raise it */
  baseFee: bigint;
  /** what went wrong between here and the real nodes: not the bot's fault */
  readonly trouble: string[] = [];
  private readonly steps: Step[] = [];
  /** every block with something in it, from the one this chain goes on from */
  private readonly told: Point[];
  /** what was changed by hand since the last step, and what the last transaction's fee left in its wallet */
  private pending: Changes = {};
  private readonly known = new Map<string, Promise<any>>();
  /** questions of this moment, on their way out together */
  private readonly batches = new Map<string, { calls: Call[]; answers: Promise<Outcome[] | undefined> }>();
  private line: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly id: ChainId,
    readonly fork: Point & { hash: Hex; baseFee: bigint; gasLimit: bigint },
    /** the clock, in seconds */
    readonly now: () => number,
    /** the wallets that may send, and nobody else, with the number of transactions each had sent before this chain began */
    readonly wallets: Map<string, number>,
  ) {
    this.told = [fork];
    this.baseFee = fork.baseFee;
  }

  /** `at` is the block to go on from; without it, one a few seconds old, which every endpoint has. */
  static async start(id: ChainId, now: () => number, wallets: Map<string, number> = new Map(), at?: bigint): Promise<TestChain> {
    const from = at ?? BigInt((await ask(id, "eth_getBlockByNumber", ["latest", false])).number) - BigInt(Math.ceil(6 / PLACES[id].blockSeconds));
    const b = await ask(id, "eth_getBlockByNumber", [hex(from), false], (r) => (r ? undefined : "does not have the block"));
    return new TestChain(id, { number: from, time: Number(b.timestamp), hash: b.hash, baseFee: BigInt(b.baseFeePerGas), gasLimit: BigInt(b.gasLimit) }, now, wallets);
  }

  /** The newest block `age` seconds ago. Between two transactions empty blocks go by at the chain's pace. */
  tip(age = 0): Point {
    const then = this.now() - age;
    const pace = PLACES[this.id].blockSeconds;
    const last = (age ? this.told.filter((b) => b.time <= then) : this.told).at(-1) ?? this.fork;
    // several transactions in one second put the newest block ahead of the clock; only a lagging endpoint looks behind the start
    const gone = Math.max(age && last === this.fork ? -Infinity : 0, Math.floor((then - last.time) / pace));
    return { number: last.number + BigInt(gone), time: last.time + Math.floor(gone * pace) };
  }

  /** Remembers what a real node said about the past or about a state that did not change since. */
  private once<T>(key: unknown[], what: () => Promise<T>): Promise<T> {
    const k = JSON.stringify(key, (_, v) => (typeof v === "bigint" ? hex(v) : v));
    let answer = this.known.get(k) as Promise<T> | undefined;
    if (!answer) {
      if (this.known.size > 2000) this.known.clear();
      answer = what();
      this.known.set(k, answer);
      answer.catch((e) => {
        this.known.delete(k);
        if (!(e instanceof RpcError)) this.trouble.push((e as Error).message);
      });
    }
    return answer;
  }

  /** The list of what happened up to `at`, then `blocks`. Returns the results of `blocks` only. */
  private simulate(blocks: any[], at: Point, flags: object = {}): Promise<any[]> {
    const past = this.steps.map((s) => ({ ...s, calls: s.calls.filter((c) => c.at <= at.number) })).filter((s) => s.calls.length);
    const wire = past.map((s) => ({ blockOverrides: { time: hex(s.time), gasLimit: hex(room(s.calls.map((c) => c.call))) }, stateOverrides: s.before, calls: s.calls.map((c) => toWire(c.call)) }));
    const base = hex(min(this.fork.number, at.number));
    return this.once(["simulate", past.map((s) => s.calls.length), base, blocks, flags], async () => {
      const all = await ask(this.id, "eth_simulateV1", [{ blockStateCalls: [...wire, ...blocks], validation: false, ...flags }, base], (r: any[]) => {
        // a node fills a gap between two numbers with blocks of its own; the list has no gaps, so another count is a wrong answer
        if (r.length !== past.length + blocks.length) return "answered with " + r.length + " blocks for " + (past.length + blocks.length);
        const off = past.findIndex((s, i) => s.calls.some((c, k) => c.was !== print(r[i].calls[k])));
        return off < 0 ? undefined : "computed block " + past[off].calls[0].at + " differently from when it happened";
      });
      return all.slice(past.length);
    });
  }

  /** Runs calls behind everything that has happened, in a block of their own, and changes nothing. */
  async run(calls: Call[], at: Point = this.tip(), changes: Changes = {}, time?: number): Promise<Outcome[]> {
    const last = this.steps.filter((s) => s.calls.some((c) => c.at <= at.number)).at(-1) ?? this.fork;
    // an endpoint that lags has not heard of the newest changes, and the real past is asked in the time of its own block
    const newest = at.number >= this.told.at(-1)!.number;
    const when = at.number < this.fork.number ? {} : { time: hex(time ?? Math.max(at.time, last.time + 1)) };
    const given = calls.map((c) => ({ gas: CALL_GAS, ...c }));
    const [block] = await this.simulate([{ blockOverrides: { ...when, gasLimit: hex(room(given)) }, stateOverrides: merge(newest ? this.pending : {}, changes), calls: given.map(toWire) }], at);
    return block.calls;
  }

  /**
   * One question that names no sender. Those that come at the same moment go out in one request: a command that reads thousands
   * of balances one by one would otherwise take half an hour. None of them may see what another one did, and what changes
   * something leaves a log: then, or when they do not fit together, each is asked alone.
   */
  private async question(call: Call, at: Point): Promise<Outcome> {
    const moment = at.number + " " + at.time + " " + this.told.length;
    let batch = this.batches.get(moment);
    if (!batch || batch.calls.length === 100) {
      const calls: Call[] = [];
      const answers = new Promise((go) => setTimeout(go, 5)).then(() => {
        if (this.batches.get(moment)?.calls === calls) this.batches.delete(moment);
        return this.run(calls, at).then((all) => (all.length > 1 && all.some((r) => r.logs?.length) ? undefined : all), (e) => { if (calls.length === 1) throw e; return undefined; });
      });
      this.batches.set(moment, (batch = { calls, answers }));
    }
    const i = batch.calls.push(call) - 1;
    return (await batch.answers)?.[i] ?? (await this.run([call], at))[0];
  }

  /** What a contract answers now, or its reason for refusing as an error. */
  async read(to: Address, data: Hex, changes?: Changes): Promise<Hex> {
    const [r] = await this.run([{ from: NOBODY, to, data }], undefined, changes);
    if (r.status !== "0x1") throw failure(r);
    return r.returnData;
  }

  /** Whatever changes the chain happens one after the other. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.line.then(work);
    this.line = mine.catch(() => {});
    return mine;
  }

  /** State put in place by hand; it counts from now on. */
  put(changes: Changes): Promise<void> {
    return this.exclusive(async () => {
      this.pending = merge(this.pending, changes);
    });
  }

  /** Calls from any address, without a signature or a fee, in a block of their own. All of them, or none and an error. */
  happen(calls: Call[], changes: Changes = {}): Promise<Outcome[]> {
    return this.exclusive(async () => {
      const block = this.next();
      const given = calls.map((c) => ({ gas: 100_000_000n, ...c }));
      const done = await this.run(given, undefined, changes, block.time);
      const bad = done.findIndex((r) => r.status !== "0x1");
      if (bad >= 0) throw new Error("Call " + (bad + 1) + " of " + calls.length + ", to " + calls[bad].to + ", fails: " + failure(done[bad]).message);
      this.steps.push({ time: block.time, before: merge(this.pending, changes), calls: given.map((call, i) => ({ call, was: print(done[i]), at: block.number })) });
      this.told.push(block);
      this.pending = {};
      return done;
    });
  }

  private next(): Point {
    // one request holds 256 blocks
    if (this.steps.length >= 250) throw new Error("This test chain is full: 250 steps besides approvals. Start a new one.");
    const tip = this.tip();
    return { number: tip.number + 1n, time: Math.max(tip.time, this.told.at(-1)!.time + 1, Math.floor(this.now())) };
  }

  async balance(who: Address, at = this.tip()): Promise<bigint> {
    const known = at.number >= this.told.at(-1)!.number && this.pending[who.toLowerCase()]?.balance;
    if (known) return hexToBigInt(known);
    return hexToBigInt((await this.question({ from: NOBODY, to: MULTICALL3, data: `0x4d2301cc${word(who)}` }, at)).returnData);
  }

  /** How many transactions of a wallet are mined; with `waiting`, also those that wait without a gap before them. */
  private nonce(who: string, at: Point, waiting = false): number {
    const own = this.txs.filter((t) => same(t.from, who) && !t.replaced);
    let n = (this.wallets.get(who.toLowerCase()) ?? 0) + own.filter((t) => t.block && t.block.number <= at.number).length;
    if (waiting) while (own.some((t) => t.nonce === n)) n++;
    return n;
  }

  /** A signed transaction, as a node takes it. `faults` is called once it is in, before it can be mined. */
  async send(raw: Hex, asked: string, faults: (t: Tx) => void = () => {}): Promise<Hex> {
    const tx = await this.exclusive(async () => {
      const hash = keccak256(raw);
      const no = (why: string) => new RpcError(-32000, why);
      const tooLow = (nonce: number, given: number) => no("nonce too low: next nonce " + nonce + ", tx nonce " + given);
      const before = this.txs.find((t) => t.hash === hash);
      if (before?.heard) throw no("already known");
      // a node that has seen its block has it in no waiting line any more, and only sees a nonce that is used up
      if (before?.block && this.now() - before.mined! > Math.max(2, PLACES[this.id].blockSeconds)) throw tooLow(this.nonce(before.from, this.tip()), before.nonce);
      if (before?.hosts.has(asked)) throw no("already known");
      if (before) {
        before.hosts.add(asked); // every node has a waiting line of its own, and this one hears of it for the first time
        return before;
      }
      const p = parse(raw);
      const from = await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` });
      // of every signature there are two forms, and a node takes the one with the smaller s (EIP-2)
      if (BigInt(p.s!) > 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n) throw no("invalid sender");
      const price = (p as { gasPrice?: bigint }).gasPrice;
      const t: Tx = { n: this.txs.length + 1, hash, raw, from, to: p.to as Address, data: p.data ?? "0x", value: p.value ?? 0n, gas: p.gas ?? 0n, nonce: p.nonce ?? 0, maxFee: p.maxFeePerGas ?? price ?? 0n, tip: p.maxPriorityFeePerGas ?? price ?? 0n, type: TYPES[p.type!] ?? "0x7f", accessList: p.accessList, hosts: new Set([asked]) };
      if (p.chainId !== this.id) throw no("invalid chain id for signer: have " + p.chainId + " want " + this.id);
      if (!this.wallets.has(from.toLowerCase())) throw no("test chain: " + from + " is not a wallet of this test, so nothing is taken from it");
      if (!t.to || t.type === "0x7f") throw no("test chain: it takes no transaction of this kind (" + p.type + (t.to ? "" : ", creates a contract") + ")");
      if (size(raw) > TX_BYTES) throw no("oversized data: transaction size " + size(raw) + ", limit " + TX_BYTES);
      if (t.gas > TX_GAS) throw no("transaction gas limit too high (cap: " + TX_GAS + ", tx: " + t.gas + ")");
      const least = leastGas(t.data, p.accessList);
      if (t.gas < least) throw no("intrinsic gas too low: gas " + t.gas + ", minimum needed " + least);
      if (t.tip > t.maxFee) throw no("max priority fee per gas higher than max fee per gas: address " + from + ", maxPriorityFeePerGas: " + t.tip + ", maxFeePerGas: " + t.maxFee);
      const nonce = this.nonce(from, this.tip());
      if (t.nonce < nonce) throw tooLow(nonce, t.nonce);
      const have = await this.balance(from);
      t.dataFee = await this.dataFee(p);
      const waiting = this.txs.filter((o) => !o.block && !o.replaced && same(o.from, from));
      const old = waiting.find((o) => o.nonce === t.nonce);
      // the wallet must be able to pay for this one and for all that wait, each at the most it could cost
      const most = (o: Tx) => o.gas * o.maxFee + o.value + o.dataFee!;
      const queued = waiting.reduce((a, o) => a + (o === old ? 0n : most(o)), 0n);
      if (have < queued + most(t)) throw no("insufficient funds for gas * price + value: balance " + have + (queued ? ", queued cost " + queued : "") + ", tx cost " + most(t) + ", overshot " + (queued + most(t) - have));
      if (old && (t.maxFee * 10n < old.maxFee * 11n || t.tip * 10n < old.tip * 11n)) throw no("replacement transaction underpriced: new tx gas fee cap " + t.maxFee + " <= " + old.maxFee + " + 10% bump");
      if (old) old.replaced = true;
      this.txs.push(t);
      faults(t);
      return t;
    });
    await this.mineWaiting();
    return tx.hash;
  }

  /** Why a transaction is not mined yet; undefined when nothing keeps it. */
  waitsFor(t: Tx): string | undefined {
    if (t.stuck) return "stuck, as ordered";
    if (t.due && t.due > this.now()) return "mined in " + Math.ceil(t.due - this.now()) + " s, as ordered";
    const nonce = this.nonce(t.from, this.tip());
    if (t.nonce !== nonce) return "waits for the transaction with nonce " + nonce;
    if (t.maxFee < this.baseFee) return "offers " + t.maxFee + " wei per gas, and a block takes " + this.baseFee;
  }

  /** Mines what can be mined. Whoever asks the chain something calls this, so a late transaction needs no timer. */
  mineWaiting(): Promise<void> {
    return this.exclusive(async () => {
      for (let t; (t = this.txs.find((t) => !t.block && !t.replaced && !this.waitsFor(t))); )
        try {
          await this.mine(t);
        } catch (e) {
          // it goes on waiting, and the next question to the chain tries again
          this.trouble.push("Transaction " + t.n + " could not be mined: " + (e as Error).message);
          return;
        }
    });
  }

  private async mine(t: Tx): Promise<void> {
    const block = this.next();
    const call: Call = { from: t.from, to: t.fails ? REVERTER : t.to, data: t.data, value: t.fails ? 0n : t.value, gas: t.gas, ...(t.accessList ? { accessList: t.accessList } : {}) };
    const changes: Changes = t.fails ? { [REVERTER]: { code: "0x5f5ffd" } } : {};
    const [done, left] = await this.run([call, { from: NOBODY, to: MULTICALL3, data: `0x4d2301cc${word(t.from)}` }], undefined, changes, block.time);
    t.price = min(t.maxFee, this.baseFee + t.tip);
    t.gasUsed = BigInt(done.gasUsed);
    t.ok = done.status === "0x1";
    t.logs = done.logs ?? [];
    t.block = block;
    t.mined = this.now();
    // An approval does nothing that depends on the time, so in the list it can share the step before it. Otherwise a round trip in
    // a market with 70 outcomes, which has as many approvals as everything else together, would not fit into one request.
    const step = { call, was: print(done), at: block.number };
    const last = this.steps.at(-1);
    if (last && t.ok && t.data.startsWith("0x095ea7b3") && Object.keys(this.pending).every((a) => same(a, t.from))) last.calls.push(step);
    else this.steps.push({ time: block.time, before: merge(this.pending, changes), calls: [step] });
    this.told.push(block);
    this.pending = { [t.from.toLowerCase()]: { balance: hex(hexToBigInt(left.returnData) - t.gasUsed * t.price - t.dataFee!) } };
  }

  /** What Optimism and Base take for writing a transaction to Ethereum. Their own contract says how much. */
  private async dataFee(signed: ReturnType<typeof parse>): Promise<bigint> {
    if (this.id !== 10 && this.id !== 8453) return 0n;
    const { r, s, v, yParity, ...unsigned } = signed as any;
    return hexToBigInt(await this.read(GAS_ORACLE, encodeFunctionData({ abi: parseAbi(["function getL1Fee(bytes) view returns (uint256)"]), args: [serializeTransaction(unsigned)] })));
  }

  // ---- JSON-RPC ----------------------------------------------------------------------------------------------------------------

  /** Answers one request. `asked` is the host the bot meant to ask, `age` how many seconds that one lags behind (a fault). */
  async handle(method: string, params: any[] = [], asked = "", age = 0): Promise<unknown> {
    if (this.txs.some((t) => !t.block && !t.replaced)) await this.mineWaiting();
    if (params[3]) throw new RpcError(-32602, "test chain: it does not know the block overrides of " + method);
    const tip = this.tip(age);
    switch (method) {
      case "eth_chainId":
        return hex(this.id);
      case "net_version":
        return String(this.id);
      case "eth_blockNumber":
        return hex(tip.number);
      case "eth_maxPriorityFeePerGas":
        return this.once([method], () => ask(this.id, method, []));
      case "eth_gasPrice": // the real one, with what a test has put on top
        return hex(max(0n, BigInt(await this.once([method], () => ask(this.id, method, []))) + this.baseFee - this.fork.baseFee));
      case "eth_feeHistory": {
        const real = await this.once([method, params], () => ask(this.id, method, [params[0], hex(this.fork.number), params[2]]));
        return { ...real, baseFeePerGas: real.baseFeePerGas.map((fee: Hex) => hex(max(0n, BigInt(fee) + this.baseFee - this.fork.baseFee))) };
      }
      case "eth_getBlockByNumber": {
        const at = this.point(params[0], tip);
        return at ? this.block(at, params[1]) : null;
      }
      case "eth_getBlockByHash": {
        const own = this.told.find((b) => b !== this.fork && this.blockHash(b.number) === params[0]);
        return own ? this.block(own, params[1]) : this.once([method, params], () => ask(this.id, method, params));
      }
      case "eth_getTransactionByHash": {
        const t = this.shown(params[0], tip);
        return t ? this.transaction(t) : this.txs.some((o) => o.hash === params[0]) ? null : this.once([method, params], () => ask(this.id, method, params));
      }
      case "eth_getTransactionReceipt": {
        const t = this.shown(params[0], tip);
        if (t) return t.block ? this.receipt(t) : null;
        return this.txs.some((o) => o.hash === params[0]) ? null : this.once([method, params], () => ask(this.id, method, params));
      }
      case "eth_getTransactionCount": {
        const at = this.must(params[1], tip);
        if (this.wallets.has(String(params[0]).toLowerCase())) return hex(this.nonce(params[0], at, params[1] === "pending"));
        const real = hex(min(at.number, this.fork.number)); // nobody else sends anything here
        return this.once([method, params[0], real], () => ask(this.id, method, [params[0], real]));
      }
      case "eth_getBalance":
        return hex(await this.balance(params[0], this.must(params[1], tip)));
      case "eth_getCode": {
        const [r] = await this.run([{ from: NOBODY, to: SPARE, data: `0x${word(params[0])}` }], this.must(params[1], tip), { [SPARE]: { code: "0x5f35803b805f5f843c5ff3" } });
        return r.returnData;
      }
      case "eth_getStorageAt": {
        // the contract answers itself, with a program that only reads one of its own slots
        const [r] = await this.run([{ from: NOBODY, to: params[0], data: `0x${word(params[1])}` }], this.must(params[2], tip), { [params[0]]: { code: "0x5f35545f5260205ff3" } });
        return r.returnData;
      }
      case "eth_call": {
        const at = this.must(params[1], tip);
        const call = await this.affordable(params[0], at, asked);
        const plain = Object.keys(params[0]).every((k) => ["to", "data", "input"].includes(k)) && !params[2];
        const r = plain ? await this.question(call, at) : (await this.run([call], at, params[2]))[0];
        if (r.status !== "0x1") throw failure(r);
        return r.returnData;
      }
      case "eth_estimateGas":
        return hex(await this.estimate(params[0], this.must(params[1], tip), params[2]));
      case "eth_fillTransaction": {
        if (!habits(this.id, asked).fills) throw new RpcError(-32601, "the method eth_fillTransaction does not exist/is not available");
        const [tx] = params;
        const tip = BigInt(tx.maxPriorityFeePerGas ?? ((await this.handle("eth_maxPriorityFeePerGas")) as Hex));
        const maxFee = BigInt(tx.maxFeePerGas ?? this.baseFee * 2n + tip);
        const gas = tx.gas ?? hex(await this.estimate({ ...tx, maxFeePerGas: hex(maxFee) }, this.tip(age)));
        return { raw: "0x", tx: { type: "0x2", chainId: hex(this.id), nonce: tx.nonce ?? hex(this.nonce(tx.from, this.tip(age), true)), gas, maxFeePerGas: hex(maxFee), maxPriorityFeePerGas: hex(tip), to: tx.to, value: tx.value ?? "0x0", input: tx.data ?? tx.input ?? "0x", accessList: [], r: "0x0", s: "0x0", v: "0x0", yParity: "0x0", hash: hex(0, { size: 32 }) } };
      }
      case "eth_simulateV1":
        return this.simulateFor(params[0], this.must(params[1], tip), asked);
      case "eth_getLogs":
        return this.logs(params[0], tip);
      case "eth_sendRawTransaction":
        return this.send(params[0], asked);
      default:
        // a list of what is answered, not of what is not: a method nobody thought of must never look as if it had worked
        throw new RpcError(-32601, "test chain: it does not know " + method + ", and passes nothing on");
    }
  }

  /** A block tag or number as a point in time; undefined for a block that is not there yet. */
  private point(tag: any, tip: Point): Point | undefined {
    const name = typeof tag === "object" && tag ? (tag.blockNumber ?? "latest") : (tag ?? "latest");
    if (name === "latest" || name === "pending") return tip;
    if (name === "safe" || name === "finalized") return this.fork.number < tip.number ? this.fork : tip;
    const number = name === "earliest" ? 0n : BigInt(name);
    if (number > tip.number) return undefined;
    if (number === tip.number) return tip;
    if (number <= this.fork.number) return { number, time: this.fork.time };
    const before = this.told.filter((b) => b.number <= number).at(-1) ?? this.fork;
    return { number, time: before.time + Math.floor(Number(number - before.number) * PLACES[this.id].blockSeconds) };
  }
  private must(tag: any, tip: Point): Point {
    const at = this.point(tag, tip);
    if (!at) throw new RpcError(-32000, "header not found");
    return at;
  }

  /**
   * A call that names a fee is only run for a wallet that could pay it. Without a gas limit in the call, Ethereum's nodes count
   * their own maximum, so that a wallet needs whole ether for a call that costs a cent; others give as much gas as it can pay for.
   */
  private async affordable(tx: any, at: Point, asked: string): Promise<Call> {
    const call: Call = { from: tx.from ?? NOBODY, to: tx.to ?? undefined, data: tx.data ?? tx.input ?? "0x", value: BigInt(tx.value ?? 0), gas: tx.gas ? min(BigInt(tx.gas), BLOCK_GAS) : CALL_GAS, ...(tx.accessList ? { accessList: tx.accessList } : {}) };
    const fee = BigInt(tx.maxFeePerGas ?? tx.gasPrice ?? 0);
    if (!fee) return call;
    if (fee < this.baseFee) throw new RpcError(-32000, "max fee per gas less than block base fee: address " + call.from + ", maxFeePerGas: " + fee + ", baseFee: " + this.baseFee);
    const { callGas } = habits(this.id, asked);
    const have = await this.balance(call.from, at);
    if (callGas) {
      const want = (tx.gas ? BigInt(tx.gas) : callGas) * fee + call.value!;
      if (have < want) throw new RpcError(-32000, "insufficient funds for gas * price + value: address " + call.from + " have " + have + " want " + want);
    } else if (!tx.gas) {
      call.gas = min(CALL_GAS, max(0n, have - call.value!) / fee);
      if (call.gas < 21_000n) throw new RpcError(-32000, "intrinsic gas too low");
    }
    return call;
  }

  /** The search that geth and reth do, without the steps that are sure to succeed: the same number comes out in 2 runs instead of 6. */
  private async estimate(tx: any, at: Point, changes?: Changes): Promise<bigint> {
    const call: Call = { from: tx.from ?? NOBODY, to: tx.to ?? undefined, data: tx.data ?? tx.input ?? "0x", value: BigInt(tx.value ?? 0), ...(tx.accessList ? { accessList: tx.accessList } : {}) };
    const fee = BigInt(tx.maxFeePerGas ?? tx.gasPrice ?? 0);
    let top = min(TX_GAS, tx.gas ? BigInt(tx.gas) : TX_GAS);
    if (fee) top = min(top, max(0n, (await this.balance(call.from, at)) - call.value!) / fee);
    const run = async (gas: bigint) => (await this.run([{ ...call, gas }], at, changes))[0];
    const most = await run(top);
    if (most.status !== "0x1") throw /out of gas|gas required/i.test(most.error?.message ?? "") ? new RpcError(-32000, "gas required exceeds allowance (" + top + ")") : failure(most);
    if (call.data === "0x" && BigInt(most.gasUsed) === 21_000n) return 21_000n;
    const enough = async (gas: bigint) => gas === top || (await run(gas)).status === "0x1";
    const close = (low: bigint, high: bigint) => low + 1n >= high || (high - low) * 1000n < 15n * high;
    const middle = (low: bigint, high: bigint) => min((low + high) / 2n, low * 2n);
    const peak = BigInt(most.maxUsedGas ?? most.gasUsed);
    let low = peak - 1n;
    let high = min(top, ((peak + 2300n) * 64n) / 63n);
    while (!close(low, high)) high = middle(low, high);
    if (await enough(high)) return high;
    // more was needed on the way than was paid for in the end: refunds, or calls within calls that each keep back a 64th
    low = high;
    high = min(top, (peak * 3n) / 2n);
    if (!(await enough(high))) [low, high] = [high, top];
    while (!close(low, high)) {
      const half = middle(low, high);
      if (await enough(half)) high = half;
      else low = half;
    }
    return high;
  }

  private async simulateFor(wanted: any, at: Point, asked: string): Promise<any[]> {
    if (wanted.validation) throw new RpcError(-32602, "test chain: it cannot simulate with validation");
    const { simBlock } = habits(this.id, asked);
    if (simBlock && wanted.blockStateCalls.some((b: any) => BigInt(b.blockOverrides?.gasLimit ?? 0) > simBlock)) throw new RpcError(-38026, "Client adjustable limit reached");
    let time = Math.max(at.time, this.told.at(-1)!.time);
    const blocks = wanted.blockStateCalls.map((b: any, i: number) => {
      const { number: _, time: t, ...rest } = b.blockOverrides ?? {};
      time = t ? Number(t) : time + 1;
      return { ...b, blockOverrides: { ...rest, time: hex(time) }, stateOverrides: i ? (b.stateOverrides ?? {}) : merge(this.pending, b.stateOverrides) };
    });
    const { traceTransfers, returnFullTransactions } = wanted;
    const done = await this.simulate(blocks, at, { ...(traceTransfers ? { traceTransfers } : {}), ...(returnFullTransactions ? { returnFullTransactions } : {}) });
    return done.map((b, i) => ({ ...b, number: hex(at.number + BigInt(i + 1)) }));
  }

  /** Below the block this chain goes on from: the real logs. After it: only what happened here. */
  private async logs(filter: any, tip: Point): Promise<any[]> {
    const { fromBlock, toBlock, blockHash, address, topics } = filter;
    if (blockHash) return this.once(["logs", filter], () => ask(this.id, "eth_getLogs", [filter]));
    const from = this.must(fromBlock, tip).number;
    const to = min(toBlock === undefined ? tip.number : (this.point(toBlock, tip) ?? tip).number, tip.number);
    if (from > to) throw new RpcError(-32602, "invalid block range params");
    const real = from > this.fork.number ? [] : await this.once(["logs", filter, min(to, this.fork.number)], () => ask(this.id, "eth_getLogs", [{ ...(address ? { address } : {}), ...(topics ? { topics } : {}), fromBlock: hex(from), toBlock: hex(min(to, this.fork.number)) }]));
    const places = address ? [address].flat() : undefined;
    const fits = (l: { address: string; topics: Hex[] }) => (!places || places.some((a: string) => same(a, l.address))) && (topics ?? []).every((t: null | Hex | Hex[], i: number) => t === null || t === undefined || [t].flat().some((x) => same(x, l.topics[i])));
    const own = this.txs.filter((t) => t.block && t.block.number >= from && t.block.number <= to && !(t.hiddenUntil && t.hiddenUntil > this.now())).sort((a, b) => Number(a.block!.number - b.block!.number));
    return [...real, ...own.flatMap((t) => this.receipt(t).logs.filter(fits))];
  }

  // ---- blocks, transactions and receipts, in a node's words --------------------------------------------------------------------

  private blockHash(number: bigint): Hex {
    return number === this.fork.number ? this.fork.hash : keccak256(encodePacked(["string", "uint256", "uint256"], ["test chain", BigInt(this.id), number]));
  }

  private async block(at: Point, full?: boolean): Promise<any> {
    if (at.number <= this.fork.number) return this.once(["block", at.number, !!full], () => ask(this.id, "eth_getBlockByNumber", [hex(at.number), !!full], (r) => (r ? undefined : "does not have the block")));
    const txs = this.txs.filter((t) => t.block?.number === at.number);
    const zero = hex(0, { size: 32 });
    return {
      number: hex(at.number), hash: this.blockHash(at.number), parentHash: this.blockHash(at.number - 1n), timestamp: hex(at.time), baseFeePerGas: hex(this.baseFee), gasLimit: hex(this.fork.gasLimit),
      gasUsed: hex(txs.reduce((a, t) => a + t.gasUsed!, 0n)), transactions: txs.map((t) => (full ? this.transaction(t) : t.hash)), uncles: [], withdrawals: [], size: "0x400", difficulty: "0x0", totalDifficulty: "0x0",
      nonce: "0x0000000000000000", extraData: "0x", miner: NOBODY, mixHash: zero, stateRoot: zero, transactionsRoot: zero, receiptsRoot: zero, withdrawalsRoot: zero, sha3Uncles: zero, blobGasUsed: "0x0", excessBlobGas: "0x0", logsBloom: hex(0, { size: 256 }),
    };
  }

  /** A transaction of this chain, unless a fault hides it or the asked endpoint has not heard of its block. */
  private shown(hash: Hex, tip: Point): Tx | undefined {
    const t = this.txs.find((t) => same(t.hash, hash));
    return t && !t.replaced && !(t.block && t.block.number > tip.number) && !(t.hiddenUntil && t.hiddenUntil > this.now()) ? t : undefined;
  }

  private transaction(t: Tx): any {
    const { r, s, v, yParity } = parse(t.raw) as any;
    return {
      hash: t.hash, from: t.from.toLowerCase(), to: t.to.toLowerCase(), input: t.data, value: hex(t.value), gas: hex(t.gas), nonce: hex(t.nonce), type: t.type, chainId: hex(this.id), accessList: t.accessList ?? [], r, s, v: hex(v ?? BigInt(yParity ?? 0)), yParity: hex(yParity ?? 0),
      ...(t.type === "0x2" ? { maxFeePerGas: hex(t.maxFee), maxPriorityFeePerGas: hex(t.tip) } : {}), gasPrice: hex(t.price ?? t.maxFee),
      blockNumber: t.block ? hex(t.block.number) : null, blockHash: t.block ? this.blockHash(t.block.number) : null, transactionIndex: t.block ? "0x0" : null,
    };
  }

  private receipt(t: Tx): any {
    const place = { blockNumber: hex(t.block!.number), blockHash: this.blockHash(t.block!.number), transactionHash: t.hash, transactionIndex: "0x0" };
    return {
      ...place, type: t.type, status: t.ok ? "0x1" : "0x0", from: t.from.toLowerCase(), to: t.to.toLowerCase(), contractAddress: null, gasUsed: hex(t.gasUsed!), cumulativeGasUsed: hex(t.gasUsed!), effectiveGasPrice: hex(t.price!), logsBloom: hex(0, { size: 256 }),
      logs: t.logs!.map((l, i) => ({ address: l.address, topics: l.topics, data: l.data, ...place, blockTimestamp: hex(t.block!.time), logIndex: hex(i), removed: false })),
      ...(t.dataFee ? { l1Fee: hex(t.dataFee), l1GasPrice: "0x0", l1GasUsed: "0x0", l1FeeScalar: null } : {}),
    };
  }
}

const parse = (raw: Hex) => {
  try {
    return parseTransaction(raw as `0x02${string}`);
  } catch (e) {
    throw new RpcError(-32000, "the transaction cannot be decoded: " + (e as Error).message.split("\n")[0]);
  }
};
const print = (r: Outcome) => r.status + " " + r.gasUsed;
/** A block limit that fits the gas limits of these calls. */
const room = (calls: Call[]) => min(BLOCK_GAS, max(30_000_000n, calls.reduce((a, c) => a + c.gas!, 0n)));
const toWire = (c: Call) => ({ from: c.from, ...(c.to ? { to: c.to } : {}), data: c.data ?? "0x", ...(c.value ? { value: hex(c.value) } : {}), ...(c.gas === undefined ? {} : { gas: hex(c.gas) }), ...(c.accessList ? { accessList: c.accessList } : {}) });

/** Two sets of changes in one; where both name the same thing, the later one counts. */
function merge(a: Changes, b: Changes = {}): Changes {
  const out: Changes = Object.fromEntries(Object.entries(a).map(([k, v]) => [k.toLowerCase(), v]));
  for (const [k, v] of Object.entries(b)) {
    const old = out[k.toLowerCase()];
    out[k.toLowerCase()] = { ...old, ...v, ...(old?.stateDiff && v.stateDiff ? { stateDiff: { ...old.stateDiff, ...v.stateDiff } } : {}) };
  }
  return out;
}

/** A failed call in the words a node uses, so that viem reads the reason out of it. */
function failure(r: Outcome): RpcError {
  const { code = 3, message = "execution reverted", data } = r.error ?? {};
  return /out of gas|opcode/i.test(message) ? new RpcError(-32000, message) : new RpcError(code === -32000 ? 3 : code, message, data ?? "0x");
}

/** The gas a transaction costs before the contract does anything, and the floor for one that is mostly data (EIP-7623). */
function leastGas(data: Hex, list: AccessList = []): bigint {
  const zeros = (data.slice(2).match(/../g) ?? []).filter((b) => b === "00").length;
  const others = size(data) - zeros;
  const listed = list.reduce((sum, { storageKeys }) => sum + 2400 + 1900 * storageKeys.length, 0);
  return 21_000n + max(BigInt(zeros * 4 + others * 16 + listed), BigInt((zeros + others * 4) * 10));
}
