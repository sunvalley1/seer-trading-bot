/** Seer's contracts with made-up markets in them, for tests: what each market says of itself, the oracle and the payouts, all from one description. */
import { zeroAddress, type Address, type Hex } from "viem";
import { FUTARCHY, SEER_ADDRESSES, type ChainId } from "../src/config.js";
import { getDex } from "../src/dex.js";
import { MULTICALL3 } from "../src/many.js";
import { FACTORIES, forgetFactoryLists } from "../src/origin.js";
import { v4PoolId } from "../src/pools.js";
import { addr, fakeChain, hash, type FakeChain, type Table } from "./fake-chain.js";

export interface FakeQuestion {
  opens?: number;
  /** what stands at the oracle; nobody has answered without it */
  answer?: bigint;
  bond?: bigint;
  /** the smallest bond the oracle takes, in the chain's own coin */
  least?: bigint;
  finalAt?: number;
  disputed?: boolean;
  /** it was asked again: the market still names the first one */
  again?: boolean;
}
export interface FakeMarket {
  n: number;
  /** a factory of the table in origin.ts, by a part of its name; false: no factory lists it */
  from?: RegExp | false;
  parent?: number;
  slot?: number;
  name?: string;
  /** without Invalid */
  outcomes: string[];
  template?: number;
  /** one unless a list is given */
  questions?: FakeQuestion[];
  /** the category and the language as the market's maker wrote them; the factory puts them behind the title and the options for the oracle */
  behind?: [category: string, language: string];
  low?: bigint;
  high?: bigint;
  /** one for each slot, Invalid included; not reported without them */
  payouts?: number[];
  /** a proposal's two kinds of money; numbers 501 and 502 without it */
  money?: [Address, Address];
}

/** The token of a slot of market number n. */
export const token = (n: number, slot: number): Address => addr(1_000_000 + n * 1000 + slot);
export const market = (n: number): Address => addr(n);
export const INVALID = (1n << 256n) - 1n;
export const TOO_SOON = INVALID - 1n;
export const E18 = 10n ** 18n;
const word = (n: bigint): Hex => ("0x" + n.toString(16).padStart(64, "0")) as Hex;

export function fakeSeer(chain: ChainId, markets: FakeMarket[]): FakeChain {
  forgetFactoryLists();
  const s = SEER_ADDRESSES[chain], table: Table = {}, by = new Map(markets.map((m) => [m.n, m]));
  const factoryOf = ({ from = /^ordinary$/ }: FakeMarket) => (from === false ? undefined : FACTORIES[chain].find((f) => from.test(f.name)));
  for (const f of FACTORIES[chain]) table[f.address + ".allMarkets"] = markets.filter((m) => factoryOf(m) === f).map((m) => market(m.n));
  const rootMoney = (m: FakeMarket): Address => (m.parent ? rootMoney(by.get(m.parent)!) : factoryOf(m)?.name === "Circles" ? addr(777) : s.Collateral);
  for (const m of markets) {
    const me = market(m.n), f = factoryOf(m), proposal = f?.kind === "futarchy";
    const slots = m.outcomes.length + (proposal && m.outcomes.length === 2 ? 0 : 1);
    const questions = (m.questions ?? [{}]).map((q, i) => ({ asked: hash(m.n * 100 + i), id: hash(m.n * 100 + i + (q.again ? 50 : 0)), opens: q.opens ?? 1_700_000_000, answer: word(q.answer ?? 0n), bond: q.bond ?? (q.answer === undefined ? 0n : 10n * E18), final: q.answer === undefined ? 0 : (q.finalAt ?? 1_700_000_000), disputed: q.disputed ?? false, minBond: q.least ?? (chain === 100 ? 10n * E18 : E18 / 200n), timeout: 302_400 }));
    const title = m.name ?? (proposal ? "Proposal " : "Market ") + m.n, options = m.template === 1 ? [] : [m.outcomes.map((o) => '"' + o + '"').join()];
    const encoded = [title, ...options, ...(m.behind ?? ["misc", "en_US"])].join("\u241f");
    table[me + ".parentMarket"] = m.parent ? market(m.parent) : zeroAddress;
    table[me + ".parentOutcome"] = BigInt(m.slot ?? 0);
    if (!proposal) {
      table[s.MarketView + ".getMarket(" + (f?.address ?? s.MarketFactory) + "," + me + ")"] = {
        id: me,
        marketName: title,
        outcomes: [...m.outcomes, "Invalid result"],
        parentMarket: { id: m.parent ? market(m.parent) : zeroAddress, marketName: "", outcomes: [], wrappedTokens: [], conditionId: hash(0), payoutReported: false, payoutNumerators: [] },
        parentOutcome: BigInt(m.slot ?? 0),
        collateralToken: m.parent ? token(m.parent, m.slot ?? 0) : rootMoney(m),
        wrappedTokens: Array.from({ length: slots }, (_, i) => token(m.n, i)),
        outcomesSupply: 0n,
        lowerBound: m.low ?? 0n,
        upperBound: m.high ?? 0n,
        parentCollectionId: hash(0),
        collateralToken1: zeroAddress,
        collateralToken2: zeroAddress,
        conditionId: hash(m.n),
        questionId: questions[0].asked,
        templateId: BigInt(m.template ?? 2),
        questions: questions.map((q) => ({ content_hash: hash(0), arbitrator: zeroAddress, opening_ts: q.opens, timeout: q.timeout, finalize_ts: q.final, is_pending_arbitration: q.disputed, bounty: 0n, best_answer: q.answer, history_hash: hash(0), bond: q.bond, min_bond: q.minBond })),
        questionsIds: questions.map((q) => q.id),
        baseQuestionsIds: questions.map((q) => q.asked),
        encodedQuestions: questions.map(() => encoded),
        payoutReported: Boolean(m.payouts),
        payoutNumerators: (m.payouts ?? Array(slots).fill(0)).map(BigInt),
      };
    } else {
      const [q] = questions, oracle = s.Reality;
      Object.assign(table, {
        [me + ".marketName"]: title,
        [me + ".encodedQuestion"]: encoded,
        [me + ".numOutcomes"]: slots === 2 ? 4n : BigInt(m.outcomes.length),
        [me + ".conditionId"]: hash(m.n),
        [me + ".questionId"]: q.asked,
        [me + ".collateralToken1"]: m.money?.[0] ?? addr(501),
        [me + ".collateralToken2"]: m.money?.[1] ?? addr(502),
        [me + ".realityProxy"]: addr(601),
        [addr(601) + ".conditionalTokens"]: s.ConditionalTokens,
        [s.ConditionalTokens + ".getOutcomeSlotCount(" + hash(m.n) + ")"]: BigInt(slots),
        [s.ConditionalTokens + ".payoutDenominator(" + hash(m.n) + ")"]: BigInt((m.payouts ?? []).reduce((a, b) => a + b, 0)),
        [oracle + ".reopened_questions(" + q.asked + ")"]: q.id === q.asked ? hash(0) : q.id,
        [oracle + ".getOpeningTS(" + q.id + ")"]: q.opens,
        [oracle + ".getTimeout(" + q.id + ")"]: q.timeout,
        [oracle + ".getMinBond(" + q.id + ")"]: q.minBond,
        [oracle + ".getBestAnswer(" + q.id + ")"]: q.answer,
        [oracle + ".getBond(" + q.id + ")"]: q.bond,
        [oracle + ".getFinalizeTS(" + q.id + ")"]: q.final,
        [oracle + ".isPendingArbitration(" + q.id + ")"]: q.disputed,
      });
      m.outcomes.forEach((o, i) => (table[me + ".outcomes(" + i + ")"] = o));
      // the contract's own order: see proposal.ts
      for (let k = 0; k < 2 * slots; k++) table[me + ".wrappedOutcome(" + k + ")"] = [token(m.n, k), "0x"];
      (m.payouts ?? []).forEach((p, i) => (table[s.ConditionalTokens + ".payoutNumerators(" + hash(m.n) + "," + i + ")"] = BigInt(p)));
    }
  }
  for (const d of Object.values(FUTARCHY[chain] ?? {})) table[d.router + ".conditionalTokens"] = s.ConditionalTokens;
  return fakeChain(table);
}

export interface FakePool {
  token: Address;
  quote: Address;
  /** money per token */
  price: number;
  /** what is in it: tokens and money, in base units */
  holds?: [tokens: bigint, money: bigint];
  /** 0: nobody has money at this price any more */
  liquidity?: bigint;
  /** Uniswap: 100, 500, 3000 or 10000 */
  tier?: number;
  /** a Uniswap v4 pool with Seer's hook: what it holds cannot be read */
  v4?: true;
  decimals?: [token: number, quote: number];
  /** the most tokens that can be sold into it or bought from it, in base units; any number without this */
  takes?: bigint;
}
/**
 * The exchange of this chain with these pools, the names of all tokens, and what a wallet holds (token -> amount; "" is the chain's own coin).
 * Their quoters fill every size at the pool's price, without a fee, up to what the pool `takes`. For what a size does to a price see
 * fake-pools.ts.
 */
export function withPools(seer: FakeChain, chain: ChainId, pools: FakePool[], purse: { of: Address; has: Record<string, bigint> } | undefined = undefined, coins: Record<string, [symbol: string, decimals: number]> = {}): FakeChain {
  const t = seer.table, dex = getDex(chain), all = new Set<string>(), swapr = dex.kind === "algebra";
  t[dex.factory + (swapr ? ".poolByPair" : ".getPool")] = zeroAddress;
  if (dex.v4) Object.assign(t, { [dex.v4.stateView + ".getLiquidity"]: 0n, [dex.v4.stateView + ".getSlot0"]: [0n, 0, 0, 0] });
  for (const [key, value] of Object.entries(t)) {
    if (key.includes(".getMarket(")) for (const a of [...(value as { wrappedTokens: Address[] }).wrappedTokens, (value as { collateralToken: Address }).collateralToken]) all.add(a.toLowerCase());
    if (key.includes(".wrappedOutcome(")) all.add((value as [Address])[0].toLowerCase());
    if (/\.collateralToken[12]$/.test(key)) all.add((value as Address).toLowerCase());
  }
  for (const a of all) {
    const n = Number(BigInt(a) - 1_000_000n), [symbol, decimals] = coins[a] ?? [a === SEER_ADDRESSES[chain].Collateral.toLowerCase() ? "sMONEY" : n > 0 && n < 1e9 ? "T" + Math.floor(n / 1000) + "_" + (n % 1000) : "COIN", 18];
    Object.assign(t, { [a + ".symbol"]: symbol, [a + ".decimals"]: decimals, [a + ".balanceOf"]: 0n });
  }
  t[MULTICALL3 + ".getEthBalance"] = 0n;
  /** what comes out for `amount` in, or what goes in for `amount` out; undefined, a refusal, for a v4 pool that does not take it */
  const swap = (tokenIn: Address, tokenOut: Address, exact: "in" | "out", amount: bigint, tier?: number, v4 = false) => {
    const is = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();
    const p = pools.find((x) => Boolean(x.v4) === v4 && (v4 || swapr || (x.tier ?? 100) === tier) && ((is(x.token, tokenIn) && is(x.quote, tokenOut)) || (is(x.token, tokenOut) && is(x.quote, tokenIn))));
    if (!p || p.liquidity === 0n) return undefined;
    const [td, qd] = p.decimals ?? [18, 18], known = is(p.token, exact === "in" ? tokenIn : tokenOut), rate = p.price * 10 ** (qd - td), E = 10n ** 24n, r = BigInt(Math.round(rate * 1e24));
    const tokens = known ? amount : (amount * E) / r, most = p.takes ?? 10n ** 27n, goes = tokens < most ? tokens : most;
    if (v4 && goes < tokens) return undefined;
    return { amount: known ? (goes * r) / E : goes, cut: goes < tokens };
  };
  const fee = swapr ? [100] : [];
  for (const exact of ["in", "out"] as const) {
    const name = ".quoteExact" + (exact === "in" ? "Input" : "Output") + "Single";
    type Q = { tokenIn: Address; tokenOut: Address; fee: number; amountIn?: bigint; amount?: bigint; sqrtPriceLimitX96: bigint };
    t[dex.quoter + name] = swapr
      ? (a: Address, b: Address, amount: bigint) => { const s = swap(a, b, exact, amount); return s && [s.amount, ...fee]; } // prettier-ignore
      : (q: Q) => { const s = swap(q.tokenIn, q.tokenOut, exact, (q.amountIn ?? q.amount)!, Number(q.fee)); return s && [s.amount, s.cut ? q.sqrtPriceLimitX96 : 1n, 0, 0n]; }; // prettier-ignore
    if (dex.v4) t[dex.v4.quoter + name] = (q: { poolKey: { currency0: Address; currency1: Address }; zeroForOne: boolean; exactAmount: bigint }) => { const { currency0: a, currency1: b } = q.poolKey, s = swap(q.zeroForOne ? a : b, q.zeroForOne ? b : a, exact, q.exactAmount, undefined, true); return s && [s.amount, 0n]; }; // prettier-ignore
  }
  for (const [a, amount] of Object.entries(purse?.has ?? {})) t[a ? a + ".balanceOf(" + purse!.of + ")" : MULTICALL3 + ".getEthBalance(" + purse!.of + ")"] = amount;
  pools.forEach((p, i) => {
    const at = addr(2_000_000 + i), liquidity = p.liquidity ?? E18, [tokens, money] = p.holds ?? [E18, E18], [td, qd] = p.decimals ?? [18, 18];
    const raw = p.price * 10 ** (qd - td), sqrt = p.price ? BigInt(Math.round(Math.sqrt(p.token.toLowerCase() < p.quote.toLowerCase() ? raw : 1 / raw) * 2 ** 96)) : 0n;
    if (p.v4) {
      const id = v4PoolId(chain, p.token, p.quote);
      return void Object.assign(t, { [dex.v4!.stateView + ".getLiquidity(" + id + ")"]: liquidity, [dex.v4!.stateView + ".getSlot0(" + id + ")"]: [sqrt, 0, 0, 100] });
    }
    for (const pair of [[p.token, p.quote], [p.quote, p.token]]) t[dex.factory + (swapr ? ".poolByPair(" + pair : ".getPool(" + [...pair, p.tier ?? 100]) + ")"] = at;
    Object.assign(t, { [at + ".liquidity"]: liquidity, [at + (swapr ? ".globalState" : ".slot0")]: swapr ? [sqrt, 0, 100, 0, 0, 0, true] : [sqrt, 0, 0, 0, 0, 0, true], [p.token + ".balanceOf(" + at + ")"]: tokens, [p.quote + ".balanceOf(" + at + ")"]: money });
  });
  return seer;
}

/** A wallet for the planners: market number and slot -> amount; anything else 0. `money` is the root's. */
export function purse(what: Array<[n: number, slot: number, amount: bigint]>, money: [Address, bigint] = [zeroAddress, 0n]) {
  const has = new Map(what.map(([n, slot, amount]) => [token(n, slot).toLowerCase(), amount]));
  has.set(money[0].toLowerCase(), money[1]);
  const held = (t: Address) => has.get(t.toLowerCase()) ?? 0n;
  const add = (t: Address, amount: bigint) => {
    const now = held(t) + amount;
    if (now < 0n) throw new Error("the wallet has too little of " + t + ": " + now);
    has.set(t.toLowerCase(), now);
  };
  return { held, add };
}
