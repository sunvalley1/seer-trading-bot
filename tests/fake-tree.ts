/**
 * Seer's markets on a made-up Gnosis that keeps books, for running a whole command against it in a process of its own, sending
 * included: with --import (see `before` in code-copy.ts) this file builds what FAKE_TREE says. Complete sets are really made and
 * swaps really go through, at the pools' fixed prices, and every simulation runs on a copy of the books. When the command ends,
 * what was sent and what the wallet holds then is written to FAKE_TREE_END.
 */
import { appendFileSync } from "node:fs";
import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeEventTopics, erc20Abi, formatUnits, keccak256, parseAbi, parseTransaction, parseUnits, toFunctionSelector, toHex, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { FUTARCHY, PUBLIC_RPC, SAVINGS_XDAI_ADAPTER, SEER_ADDRESSES, USD_FEEDS, VAULT_MONEY, WRAPPED_NATIVE } from "../src/config.js";
import { algebraRouterAbi, getDex, routerExtrasAbi, seerRouterAbi } from "../src/dex.js";
import { futarchyProposalAbi, futarchyRouterAbi, wethAbi } from "../src/futarchy.js";
import { MULTICALL3 } from "../src/many.js";
import { Down, node, NodeError, Revert, revertData } from "./fake-node.js";
import { addr, hash } from "./fake-chain.js";
import { fakeSeer, market, token, TOO_SOON, withPools, type FakeMarket } from "./fake-seer.js";

export interface Tree {
  /** `top`: the upper end of a number market. `numbers`: the oracle is asked for so many, one for each outcome. `prices`: it is a proposal about "gold", paid in the money or in the chain's own coin ("wrapped"). `final`: the oracle's answer, a slot, stands for good, or that the question was asked too early. `answered`: it can still change. */
  markets: Array<Pick<FakeMarket, "n" | "name" | "outcomes" | "parent" | "slot" | "template" | "payouts"> & { top?: number; numbers?: number; prices?: "gold in money" | "gold in wrapped"; final?: number | "too early"; answered?: number }>;
  /** the token of [market, slot] against the root's money, or against the token of another one. In a proposal that is an answer's gold against its money. "gold": the plain coin against the plain money. `dry`: nobody has money at that price any more. */
  /** `said`: what the endpoint that is read from says that it costs, in the pool and in its quotes, where that is not true */
  /** `names`: what only the pool's price says there, while its quotes are true */
  pools: Array<{ of: [number, number] | "gold"; price: number; said?: number; names?: number; against?: [number, number] | "wrapped"; takes?: number; dry?: true }>;
  /** what the wallet has: "money", "coin" (1 without it), "gold", "wrapped", "1.0" for outcome 0 of market 1, or in a proposal "1.0 gold" and "1.0 paid" */
  has?: Record<string, number>;
  /** the endpoint that is asked first names the second of these tokens, each a [market, slot], where the first one is */
  mistakes?: [[number, number], [number, number]];
  /** and it says that the money has so many decimals */
  counts?: number;
  wallet: Address;
  /** no endpoint can simulate */
  blind?: boolean;
  /** the transactions that go wrong when they are sent, counted from 1: they revert, or nobody ever sees their receipt */
  wrong?: Record<number, "reverts" | "no receipt">;
  /** so many transactions of the wallet wait and do not move */
  waiting?: number;
  /** Seer's public index answers, and is so many blocks of five seconds behind. Without this it is silent. */
  indexBehind?: number;
  /** Seer's website has the markets on its list. Without this it does not answer. */
  listed?: boolean;
  /** no endpoint of the chain answers */
  silent?: boolean;
}
/** what FAKE_TREE_END gets */
export interface End {
  sent: string[];
  has: Record<string, number>;
}

if (process.env.FAKE_TREE) {
  const tree = JSON.parse(process.env.FAKE_TREE) as Tree, chain = 100, me = tree.wallet.toLowerCase(), low = (a: string) => a.toLowerCase();
  const { Collateral: money, Router: router } = SEER_ADDRESSES[chain], dex = getDex(chain);
  const gold = addr(501), wrapped = WRAPPED_NATIVE[chain]!, byNumber = (n: number) => tree.markets.find((m) => m.n === n), paidIn = (m: Tree["markets"][number]) => (m.prices === "gold in wrapped" ? wrapped : money);
  /** the tokens of a proposal by slot, first those of the gold: the contract puts both of Invalid behind all others */
  const tokensOf = (m: Tree["markets"][number], paid: boolean) => { const a = m.outcomes.length; return [...m.outcomes.map((_, i) => token(m.n, i + (paid ? a : 0))), ...(a === 2 ? [] : [token(m.n, 2 * a + (paid ? 1 : 0))])]; }; // prettier-ignore
  const world = (price: (p: Tree["pools"][number]) => number) => withPools(
    fakeSeer(chain, tree.markets.map(({ top, numbers, prices, final, answered, ...m }) => ({ ...m, ...(top === undefined ? {} : { high: parseUnits(String(top), 18) }), ...(numbers === undefined ? {} : { questions: Array(numbers).fill({}) }), ...(prices ? { from: m.outcomes.length === 2 ? /futarchy, binary/ : /futarchy, categorical/, money: [gold, prices === "gold in wrapped" ? wrapped : money] as [Address, Address] } : {}), ...(final === undefined && answered === undefined ? {} : { questions: [final === undefined ? { answer: BigInt(answered!), finalAt: 4e9 } : { answer: final === "too early" ? TOO_SOON : BigInt(final) }] }) }))),
    chain,
    tree.pools.map((p) => {
      const m = p.of === "gold" ? undefined : byNumber(p.of[0]);
      const [of, quote] = p.of === "gold" ? [gold, p.against === "wrapped" ? wrapped : money] : m?.prices ? [tokensOf(m, false)[p.of[1]], tokensOf(m, true)[p.of[1]]] : [token(...p.of), Array.isArray(p.against) ? token(...p.against) : money];
      return { token: of, quote, price: price(p), holds: [10n ** 22n, 10n ** 22n] as [bigint, bigint], ...(p.takes === undefined ? {} : { takes: parseUnits(String(p.takes), 18) }), ...(p.dry ? { liquidity: 0n } : {}) };
    }),
    undefined,
    { [low(gold)]: ["GOLD", 18], [low(wrapped)]: ["WXDAI", 18] },
  );
  // what is read, and what a swap does
  const seer = world((p) => p.said ?? p.price), truth = world((p) => p.price).table, named = world((p) => p.names ?? p.said ?? p.price).table;
  for (const key of Object.keys(named)) if (key.endsWith(".globalState")) seer.table[key] = named[key];
  const name = new Map<string, string>([[low(money), "money"], [low(gold), "gold"], [low(wrapped), "wrapped"]]);
  for (const m of tree.markets) {
    if (m.prices) for (const paid of [false, true]) tokensOf(m, paid).forEach((x, i) => name.set(low(x), m.n + "." + i + (paid ? " paid" : " gold")));
    else for (let i = 0; i <= m.outcomes.length; i++) name.set(low(token(m.n, i)), m.n + "." + i);
  }
  type Books = { has: Map<string, bigint>; may: Map<string, bigint> };
  const books: Books = { has: new Map(), may: new Map() }, copyOf = (b: Books): Books => ({ has: new Map(b.has), may: new Map(b.may) });
  for (const [key, what] of name) books.has.set(key, parseUnits((tree.has?.[what] ?? 0).toFixed(18), 18));
  // the chain's own coin stands in the books under a name that no contract has
  books.has.set("coin", parseUnits((tree.has?.coin ?? 1).toFixed(18), 18));
  const coins = () => books.has.get("coin")!;

  // ---- what the contracts answer
  const t = seer.table, asset = VAULT_MONEY[chain]![low(money)];
  tree.pools.forEach((p, i) => p.of === "gold" && (t[addr(2_000_000 + i) + ".token0"] = [gold, p.against === "wrapped" ? wrapped : money].sort((a, b) => (low(a) < low(b) ? -1 : 1))[0]));
  for (const key of name.keys()) {
    t[key + ".balanceOf(" + me + ")"] = () => books.has.get(key)!;
    t[key + ".allowance"] = (_: Address, spender: Address) => books.may.get(key + low(spender)) ?? 0n;
  }
  for (const m of tree.markets) if (!m.prices) Object.assign(t, { [market(m.n) + ".marketName"]: m.name ?? "Market " + m.n, [market(m.n) + ".questionsIds"]: Array.from({ length: m.numbers ?? 1 }, (_, i) => hash(m.n * 100 + i)), [market(m.n) + ".templateId"]: BigInt(m.template ?? 2) });
  t[money + ".convertToAssets"] = (shares: bigint) => (shares * 125n) / 100n;
  for (const coin of [asset, WRAPPED_NATIVE[chain]!]) Object.assign(t, { [USD_FEEDS[chain]![low(coin)] + ".decimals"]: 8, [USD_FEEDS[chain]![low(coin)] + ".latestRoundData"]: () => [1n, 100_000_000n, 0n, BigInt(Math.floor(Date.now() / 1000)), 1n] });
  Object.assign(t, { [MULTICALL3 + ".getEthBalance(" + me + ")"]: () => coins(), [MULTICALL3 + ".getChainId()"]: BigInt(chain) });

  // ---- what a transaction does to the books
  type Call = { to: Address; data: Hex; value?: bigint | Hex };
  const abi = [...erc20Abi, ...seerRouterAbi, ...algebraRouterAbi, ...routerExtrasAbi, ...futarchyRouterAbi, ...futarchyProposalAbi, ...wethAbi, ...parseAbi(["function depositXDAI(address receiver) payable returns (uint256)"])] as unknown as Abi, spenders = [router, dex.router, wrapped, SAVINGS_XDAI_ADAPTER, ...Object.values(FUTARCHY[chain]!).map((d) => d.router), ...tree.markets.map((m) => market(m.n))].map(low);
  const wrappedNow = encodeEventTopics({ abi: [{ type: "event", name: "Deposit", inputs: [{ name: "dst", type: "address", indexed: true }, { name: "wad", type: "uint256" }] }], args: { dst: me as Address } }) as Hex[];
  const settled = new Set(tree.markets.filter((m) => m.payouts).map((m) => m.n));
  const moved = (of: string, from: string, to: string, amount: bigint) => ({ address: of as Address, topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: from as Address, to: to as Address } }) as Hex[], data: encodeAbiParameters([{ type: "uint256" }], [amount]) });
  function run({ to, data, value = 0n }: Call, b: Books): { what: string; logs: ReturnType<typeof moved>[]; back: Hex } {
    const { functionName, args } = decodeFunctionData({ abi, data }) as { functionName: string; args: any[] }, logs: ReturnType<typeof moved>[] = [], word = (x: bigint | boolean): Hex => toHex(BigInt(x), { size: 32 });
    const say = (of: string) => name.get(of) ?? of, give = (of: string, amount: bigint) => (b.has.set(of, (b.has.get(of) ?? 0n) + amount), logs.push(moved(of, zeroAddress, me, amount)));
    const take = (of: string, amount: bigint) => {
      const may = b.may.get(of + low(to)) ?? 0n, has = b.has.get(of) ?? 0n;
      if (may < amount || has < amount) throw new Revert(may < amount ? "not allowed to take " + say(of) : "too little " + say(of));
      b.may.set(of + low(to), may - amount);
      b.has.set(of, has - amount);
      logs.push(moved(of, me, to, amount));
    };
    // a purchase of an exact amount: what the router took in, and then the hand-over of all of it
    if (low(to) === low(dex.router) && functionName === "multicall") {
      const all = (args[0] as Hex[]).map((inside) => run({ to, data: inside }, b));
      return { what: all[0].what, logs: all.flatMap((x) => x.logs), back: encodeAbiParameters([{ type: "bytes[]" }], [all.map((x) => x.back)]) };
    }
    if (low(to) === low(dex.router) && functionName === "sweepToken") {
      const at = "router " + low(args[0]), there = b.has.get(at) ?? 0n;
      if (there < args[1] || low(args[2]) !== me) throw new Revert("Insufficient token");
      b.has.set(at, 0n);
      give(low(args[0]), there);
      return { what: "hand over", logs, back: "0x" };
    }
    if (functionName === "approve") {
      b.may.set(low(to) + low(args[0]), args[1]);
      return { what: "approve " + say(low(to)), logs, back: word(true) };
    }
    if (functionName === "deposit" && low(to) === low(wrapped)) {
      const amount = BigInt(value), coin = b.has.get("coin")!;
      if (coin < amount) throw new Revert("too little of the chain's own coin");
      b.has.set("coin", coin - amount);
      b.has.set(low(wrapped), b.has.get(low(wrapped))! + amount);
      return { what: "wrap " + formatUnits(amount, 18), logs: [{ address: wrapped, topics: wrappedNow, data: word(amount) }], back: "0x" };
    }
    // the savings dollar, out of the coin that a person sends
    if (functionName === "depositXDAI" && low(to) === low(SAVINGS_XDAI_ADAPTER)) {
      const amount = BigInt(value), coin = b.has.get("coin")!, shares = (amount * 100n) / 125n;
      if (coin < amount) throw new Revert("too little of the chain's own coin");
      b.has.set("coin", coin - amount);
      give(low(money), shares);
      return { what: "make " + formatUnits(shares, 18) + " money of " + formatUnits(amount, 18) + " coin", logs, back: word(shares) };
    }
    // an ordinary market: anybody tells it the oracle's final answer, and from then on the router pays for its tokens
    const plain = tree.markets.find((x) => !x.prices && low(market(x.n)) === low(functionName === "resolve" ? to : functionName === "redeemPositions" && low(to) === low(router) ? args[1] : zeroAddress));
    if (plain) {
      const pays = (plain.payouts ?? [...plain.outcomes, ""].map((_, i) => Number(i === plain.final))).map(BigInt), known = "settled " + plain.n, over = low(plain.parent ? token(plain.parent, plain.slot ?? 0) : money);
      if (functionName === "resolve") {
        if (plain.payouts || plain.final === undefined || b.may.has(known)) throw new Revert("nothing to record");
        b.may.set(known, 1n);
        if (b === books) for (const [key, said] of Object.entries(t)) if (key.includes(".getMarket(") && low(key).includes(low(to))) Object.assign(said as object, { payoutReported: true, payoutNumerators: pays });
        return { what: "record the answer of " + plain.n, logs, back: "0x" };
      }
      if (low(args[0]) !== low(money) || (!plain.payouts && !b.may.has(known))) throw new Revert("result for condition not received yet");
      const slots = (args[2] as bigint[]).map(Number), amounts = args[3] as bigint[];
      slots.forEach((slot, i) => take(low(token(plain.n, slot)), amounts[i]));
      give(over, slots.reduce((sum, slot, i) => sum + (amounts[i] * pays[slot]) / pays.reduce((x, y) => x + y), 0n));
      return { what: "redeem " + slots.map((slot, i) => formatUnits(amounts[i], 18) + " " + plain.n + "." + slot).join(" and "), logs, back: "0x" };
    }
    const about = functionName === "resolve" ? to : args?.[0], m = typeof about === "string" ? tree.markets.find((x) => x.prices && low(market(x.n)) === low(about)) : undefined;
    if (m && functionName === "resolve") {
      if (typeof m.final !== "number" || settled.has(m.n)) throw new Revert("nothing to record");
      if (b === books) settled.add(m.n);
      return { what: "record the answer of " + m.n, logs, back: "0x" };
    }
    if (m && low(to) === low(FUTARCHY[chain]![m.outcomes.length === 2 ? "binary" : "categorical"]!.router)) {
      const paid = low(args[1]) !== low(gold), over = m.parent ? tokensOf(byNumber(m.parent)!, paid)[m.slot ?? 0] : paid ? paidIn(m) : gold, all = tokensOf(m, paid).map(low), kind = functionName.replace("Positions", "").replace("Position", "");
      if (paid && low(args[1]) !== low(paidIn(m))) throw new Revert("not made of this money");
      if (kind === "redeem") take(all[typeof m.final === "number" ? m.final : m.payouts!.indexOf(1)], args[2]);
      else (kind === "split" ? [low(over)] : all).forEach((x) => take(x, args[2]));
      (kind === "split" ? all : [low(over)]).forEach((x) => give(x, args[2]));
      return { what: kind + " " + formatUnits(args[2], 18) + (paid ? " paid" : " gold") + " of proposal " + m.n, logs, back: "0x" };
    }
    if (low(to) === low(dex.router) && functionName === "exactOutputSingle") {
      const p = args[0] as { tokenIn: Address; tokenOut: Address; recipient: Address; amountOut: bigint; amountInMaximum: bigint };
      const [goes] = (truth[dex.quoter + ".quoteExactOutputSingle"] as (a: Address, b: Address, x: bigint) => bigint[] | undefined)(p.tokenIn, p.tokenOut, p.amountOut) ?? [];
      if (goes === undefined || goes > p.amountInMaximum) throw new Revert("Too much requested");
      take(low(p.tokenIn), goes);
      if (low(p.recipient) !== low(dex.router)) throw new Revert("a purchase that gets less than all of it would go through");
      b.has.set("router " + low(p.tokenOut), p.amountOut);
      return { what: "swap " + formatUnits(goes, 18) + " " + say(low(p.tokenIn)) + " into " + formatUnits(p.amountOut, 18) + " " + say(low(p.tokenOut)), logs, back: word(goes) };
    }
    if (low(to) === low(router) && /^(split|merge)Position/.test(functionName)) {
      const m = tree.markets.find((x) => low(market(x.n)) === low(args[1]));
      if (!m || low(args[0]) !== low(money)) throw new Revert("not a market of this money");
      const paid = low(m.parent ? token(m.parent, m.slot ?? 0) : money), all = Array.from({ length: m.outcomes.length + 1 }, (_, i) => low(token(m.n, i))), split = functionName === "splitPosition";
      (split ? [paid] : all).forEach((x) => take(x, args[2]));
      (split ? all : [paid]).forEach((x) => give(x, args[2]));
      return { what: (split ? "split " : "merge ") + formatUnits(args[2], 18) + " of market " + m.n, logs, back: "0x" };
    }
    if (low(to) === low(dex.router) && functionName === "exactInputSingle") {
      const p = args[0] as { tokenIn: Address; tokenOut: Address; amountIn: bigint; amountOutMinimum: bigint };
      const [out] = (truth[dex.quoter + ".quoteExactInputSingle"] as (a: Address, b: Address, x: bigint) => bigint[] | undefined)(p.tokenIn, p.tokenOut, p.amountIn) ?? [];
      if (out === undefined || out < p.amountOutMinimum) throw new Revert("Too little received");
      take(low(p.tokenIn), p.amountIn);
      give(low(p.tokenOut), out);
      return { what: "swap " + formatUnits(p.amountIn, 18) + " " + say(low(p.tokenIn)) + " into " + say(low(p.tokenOut)), logs, back: word(out) };
    }
    throw new Revert("nothing here does " + functionName);
  }

  // ---- the endpoint
  const hex = (x: number | bigint): Hex => ("0x" + x.toString(16)) as Hex, gasOf = (what: string) => (what.startsWith("approve") ? 50_000 : what.startsWith("swap") ? 230_000 : 500_000);
  const read = async (calls: Array<{ target: Address; callData: Hex }>) => (await seer.client.readContract({ address: MULTICALL3, abi: [], functionName: "aggregate3", args: [calls] } as never)) as unknown as Array<{ success: boolean; returnData: Hex }>;
  const many = [{ type: "function", name: "aggregate3", stateMutability: "view", inputs: [{ name: "calls", type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "allowFailure", type: "bool" }, { name: "callData", type: "bytes" }] }], outputs: [{ type: "tuple[]", components: [{ name: "success", type: "bool" }, { name: "returnData", type: "bytes" }] }] }] as const;
  const end: End = { sent: [], has: {} }, receipts = new Map<Hex, object | null>(), first = 7;
  let block = 1_000_100;
  const called = async (tx: { to: Address; data?: Hex; input?: Hex; from?: Address; value?: bigint | Hex }): Promise<Hex> => {
    const data = (tx.data ?? tx.input)!;
    if (low(tx.to) === low(MULTICALL3) && data.startsWith("0x82ad56cb")) {
      const { args } = decodeFunctionData({ abi: many, data }), said = await read(args[0].map((c) => ({ target: c.target, callData: c.callData })));
      return encodeAbiParameters(many[0].outputs, [said]);
    }
    // a transaction that is only tried
    if ((spenders.includes(low(tx.to)) && tx.from) || data.startsWith("0x095ea7b3")) return run({ to: tx.to, data, value: tx.value }, copyOf(books)).back;
    const [said] = await read([{ target: tx.to, callData: data }]).catch(() => []); // a function that nobody here knows
    if (!said?.success) throw new Revert();
    return said.returnData;
  };
  const fromFirst = async (tx: Call & { input?: Hex }): Promise<Hex> => {
    const said = await called(tx), data = tx.data ?? tx.input!, decimals = toFunctionSelector("decimals()");
    if (tree.counts !== undefined && low(tx.to) === low(money) && data === decimals) return toHex(tree.counts, { size: 32 });
    if (tree.counts === undefined || !data.startsWith("0x82ad56cb")) return it ? (said.replaceAll(it, other) as Hex) : said;
    const [asked] = decodeFunctionData({ abi: many, data }).args as unknown as [Array<{ target: Address; callData: Hex }>], [all] = decodeAbiParameters(many[0].outputs, said) as unknown as [Array<{ success: boolean; returnData: Hex }>];
    return encodeAbiParameters(many[0].outputs, [all.map((r, i) => (low(asked[i].target) === low(money) && asked[i].callData === decimals ? { ...r, returnData: toHex(tree.counts!, { size: 32 }) } : r))]);
  };
  const [it, other] = (tree.mistakes ?? []).map(([n, slot]) => { const m = byNumber(n)!; return low(m.prices ? tokensOf(m, false)[slot] : token(n, slot)).slice(2); }); // prettier-ignore
  Object.assign(node.methods, {
    eth_chainId: () => hex(chain),
    eth_blockNumber: () => hex(block++),
    eth_getBlockByNumber: ({ params: [n] }: { params: unknown[] }) => ({ number: hex(block), baseFeePerGas: hex(1_000_000_000), timestamp: hex(Math.floor(Date.now() / 1000) - (/^0x/.test(String(n)) ? 5 * Math.max(0, block - Number(n)) : 0)), transactions: [] }),
    eth_maxPriorityFeePerGas: () => hex(1_000_000_000),
    eth_gasPrice: () => hex(2_000_000_000),
    eth_getBalance: () => hex(coins()),
    eth_getTransactionCount: ({ params }: { params: unknown[] }) => hex(first + end.sent.length + (params[1] === "pending" ? (tree.waiting ?? 0) : 0)),
    eth_estimateGas: ({ params: [tx] }: { params: [Call] }) => hex(gasOf(run(tx, copyOf(books)).what)),
    eth_call: ({ host, params: [tx] }: { host: string; params: [Call] }) => (host === new URL(PUBLIC_RPC[chain].read[0]).host ? fromFirst(tx) : called(tx)),
    eth_sendRawTransaction: ({ params: [raw] }: { params: [Hex] }) => {
      const tx = parseTransaction(raw), id = keccak256(raw);
      if (receipts.has(id)) throw new NodeError(-32000, "already known");
      if (tx.nonce !== first + end.sent.length) throw new NodeError(-32000, "nonce " + tx.nonce + " is not next");
      const call = { to: tx.to!, data: tx.data!, value: tx.value }, wrong = tree.wrong?.[end.sent.length + 1], { what, logs } = run(call, wrong === "reverts" ? copyOf(books) : books);
      end.sent.push(what + (wrong ? ": " + wrong : ""));
      receipts.set(id, wrong === "no receipt" ? null : { transactionHash: id, status: wrong ? "0x0" : "0x1", blockNumber: hex(block), gasUsed: hex(gasOf(what)), effectiveGasPrice: hex(2_000_000_000), logs: wrong ? [] : logs, type: "0x2" });
      return id;
    },
    eth_getTransactionByHash: () => null,
    eth_getTransactionReceipt: ({ params: [id] }: { params: [Hex] }) => receipts.get(id) ?? null,
    ...(tree.blind ? {} : {
      eth_simulateV1: ({ params }: { params: any[] }) => {
        const b = copyOf(books);
        return [{ calls: params[0].blockStateCalls[0].calls.map((c: Call) => {
          try {
            const { what, logs, back } = run(c, b);
            return { status: "0x1", gasUsed: hex(gasOf(what)), returnData: back, logs };
          } catch (e) {
            return { status: "0x0", gasUsed: hex(60_000), returnData: revertData((e as Revert).reason), logs: [], error: { message: "execution reverted" } };
          }
        }) }]; // prettier-ignore
      },
    }),
  });
  if (tree.indexBehind !== undefined) node.methods.graphql = ({ params: [query] }) => {
    const own = tree.markets.flatMap((m) => (m.prices ? [...tokensOf(m, false), ...tokensOf(m, true)] : Array.from({ length: m.outcomes.length + 1 }, (_, i) => token(m.n, i))).map((t) => ({ t, m: market(m.n) }))).filter(({ t }) => books.has.get(low(t)));
    return query.includes("TokenBalance") ? { TokenBalance: own.map(({ t }) => ({ token: low(t), balance: String(books.has.get(low(t))), account: me, chainId: String(chain) })), _meta: [{ progressBlock: block - tree.indexBehind!, isReady: true }] } : { OutcomeTokenMarket: own.map(({ t, m }) => ({ token: low(t), market: { address: m } })) };
  };
  const others = globalThis.fetch, rows = tree.markets.map((m) => ({ id: market(m.n), chainId: chain, type: "Generic", marketName: m.name ?? "Market " + m.n, wrappedTokens: [], liquidityUSD: 20 }));
  if (tree.listed) globalThis.fetch = (async (...a: Parameters<typeof fetch>) => (/markets-search$/.test(String(a[0])) ? Response.json({ markets: rows, count: rows.length }) : others(...a))) as typeof fetch;
  if (tree.silent) for (const method of Object.keys(node.methods)) if (method !== "graphql") node.methods[method] = () => { throw new Down(503); }; // prettier-ignore
  process.on("exit", () => {
    for (const [key, what] of [...name, ["coin", "coin"]]) if (books.has.get(key) && (what !== "coin" || tree.markets.some((m) => m.prices === "gold in wrapped"))) end.has[what] = Number(formatUnits(books.has.get(key)!, 18));
    if (process.env.FAKE_TREE_END) appendFileSync(process.env.FAKE_TREE_END, JSON.stringify(end) + "\n");
  });
}
