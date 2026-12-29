/**
 * Where a market comes from, and what may be done with it.
 *
 * Anyone can put up a contract that answers like a Seer market. And anyone can make a real Seer market that hangs on such a
 * contract, because Seer's factory does not check the market above: that contract then decides which tokens come back for the
 * money. So a market and every market above it have to be in the list of one of Seer's factories. The lists and the markets
 * above are read from the chain, never from Seer's website, which shows a market with a made-up parent as one without any.
 *
 * "Could not be asked" is an error here, never a yes and never a no.
 */
import { getAddress, parseAbi, toFunctionSelector, zeroAddress, type Address, type PublicClient } from "viem";
import { CHAIN_SHORT, FUTARCHY, SEER_ADDRESSES, WRAPPED_1155_FACTORY, type ChainId } from "./config.js";
import { withRetry } from "./dex.js";
import { readMany, type Call } from "./many.js";
import type { MarketKind } from "./market-ref.js";

/** "trade": everything. "leave": sell, merge and redeem what is held, open nothing. "never": nothing at all. */
export type May = "trade" | "leave" | "never";

export interface Factory {
  address: Address;
  name: string;
  kind: MarketKind;
  may: May;
  /** what a person is told, after "This market "; only where a position may not be opened */
  why?: string;
  /** the money its markets are made from, when nothing on the chain says what that is worth in dollars */
  unpriced?: string;
}

const futarchy = (chainId: ChainId): Factory[] => Object.entries(FUTARCHY[chainId] ?? {}).map(([family, { factory }]) => ({ address: factory, name: "futarchy, " + family, kind: "futarchy", may: "trade" }));
const ordinary = (chainId: ChainId): Factory => ({ address: SEER_ADDRESSES[chainId].MarketFactory, name: "ordinary", kind: "market", may: "trade" });

/** Every factory Seer is known to have, by chain: the same address is another contract on another chain. Read live on 2026-12-23. */
export const FACTORIES: Record<ChainId, Factory[]> = {
  100: [
    ordinary(100),
    // the same contracts, but its markets are made from s-gCRC instead of sDAI
    { address: "0x2e3937cefF8e0AC5563B5D212Bbe8f6CB8ECB68E", name: "Circles", kind: "market", may: "trade", unpriced: "s-gCRC (Circles)" },
    ...futarchy(100),
    // real sDAI and real tokens, but its questions close 60 seconds after an answer instead of 84 hours: whoever answers last takes all
    { address: "0x1246C7E5Ac59BA73A45a62E3081b548F02F58e90", name: "test", kind: "market", may: "leave", why: "comes from Seer's test site, where any answer is final after a minute. This bot opens nothing there. What you hold can still be sold, merged and redeemed." },
    { address: "0xe789e4A240d153AC55e32106821e785E71f6b792", name: "futarchy, first version", kind: "futarchy", may: "leave", why: "comes from a futarchy factory that Seer no longer uses. This bot opens nothing there. What you hold can still be sold, merged and redeemed." },
    // one market from before the present contracts: it has no outcome tokens the router could handle
    { address: "0xf9369c0F7a84CAC3b7Ef78c837cF7313309D3678", name: "prototype", kind: "market", may: "never", why: "is a first try from before Seer's present contracts. This bot can do nothing with it." },
  ],
  10: [ordinary(10)],
  8453: [ordinary(8453), ...futarchy(8453)],
  1: [ordinary(1), ...futarchy(1)],
};

export interface Origin {
  market: Address;
  /** the factory that lists it; undefined when none of Seer's does */
  factory?: Factory;
  /** the markets above it, the nearest first. It ends at the first one that is not Seer's: nothing that one says counts. */
  parents: Array<{ market: Address; /** the outcome of this market that the one below hangs on */ slot: number; factory?: Factory }>;
  /** the least that the market or any market above it allows */
  may: May;
  /** why not everything, in one sentence */
  why?: string;
}

const abi = parseAbi([
  "function allMarkets() view returns (address[])",
  "function parentMarket() view returns (address)",
  "function parentOutcome() view returns (uint256)",
  "function conditionalTokens() view returns (address)",
  "function realitio() view returns (address)",
  "function realityProxy() view returns (address)",
  "function wrapped1155Factory() view returns (address)",
  "function collateralToken() view returns (address)",
  "function questionTimeout() view returns (uint32)",
  "function market() view returns (address)",
  "function proposal() view returns (address)",
  "function collateralToken1() view returns (address)",
  "function collateralToken2() view returns (address)",
]);
/**
 * Money that Seer's futarchy router cannot take in: this token's transfers give no answer, and the router waits for one, so
 * a split fails with the balance and the allowance in place (simulated on 2026-12-23). The USDT on Gnosis does answer.
 */
const NO_SPLIT: Partial<Record<ChainId, { token: Address; symbol: string }>> = { 1: { token: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT" } };
/** More levels than any market has (three on 2026-12-23), so that a hostile one cannot keep us reading. */
export const DEEPEST = 12;

type Lists = Map<string, Factory>;
const lists = new Map<ChainId, { readAt: number; list: Promise<Lists> }>();
/** What each of these markets depends on, undefined for nothing. It was made with that, and it never changes. Only markets of Seer's factories are in here. */
const above = new Map<ChainId, Map<string, { market: Address; slot: number } | undefined>>();
/** For tests: both are kept for the life of the program, whatever client reads them. */
export const forgetFactoryLists = (): void => (lists.clear(), above.clear());

async function readLists(client: PublicClient, chainId: ChainId): Promise<Lists> {
  const known = FACTORIES[chainId];
  const all = await readMany<readonly Address[]>(client, known.map((f) => ({ address: f.address, abi, functionName: "allMarkets" })), "the lists of Seer's factories on " + CHAIN_SHORT[chainId], 10);
  const out: Lists = new Map();
  known.forEach((f, i) => {
    const made = all[i];
    if (!made) throw new Error("Seer's " + f.name + " factory on " + CHAIN_SHORT[chainId] + " (" + f.address + ") gave no list of its markets, so nothing can be checked against it.");
    for (const m of made) out.set(m.toLowerCase(), f);
  });
  return out;
}

/** A factory never takes a market back, so a hit holds for good. A miss counts only in a list that was read after the question was asked: a market can be new. */
async function listing(client: PublicClient, chainId: ChainId, markets: readonly Address[]): Promise<Lists> {
  const asked = Date.now();
  for (;;) {
    let have = lists.get(chainId);
    if (!have) {
      const mine = { readAt: Date.now(), list: readLists(client, chainId) };
      lists.set(chainId, (have = mine));
      mine.list.catch(() => lists.get(chainId) === mine && lists.delete(chainId));
    }
    const got = await have.list;
    if (have.readAt >= asked || markets.every((m) => got.has(m.toLowerCase()))) return got;
    if (lists.get(chainId) === have) lists.delete(chainId);
  }
}

/** Every ordinary market that people can trade, as the chain has them at this moment: Seer's site can be behind. */
export async function allMarkets(client: PublicClient, chainId: ChainId): Promise<Address[]> {
  const known = await listing(client, chainId, [zeroAddress]); // this one is in no list, so that they are read again now
  return [...known].filter(([, f]) => f.kind === "market" && f.may === "trade").map(([m]) => getAddress(m));
}

const RANK: May[] = ["never", "leave", "trade"];

function judge(chainId: ChainId, o: Omit<Origin, "may" | "why">, stuck: ReadonlySet<string>): Origin {
  const on = " on " + CHAIN_SHORT[chainId];
  if (!o.factory) return { ...o, may: "never", why: "None of Seer's factories" + on + " made " + o.market + ". A contract can be built to look like a Seer market, so this bot does not touch it." };
  const stranger = o.parents.find((p) => !p.factory);
  if (stranger) return { ...o, may: "never", why: "This market depends on another one, " + stranger.market + ", that none of Seer's factories" + on + " made. Whoever made that one decides what comes back for the money, so this bot does not touch either." };
  const above = o.parents.map((p) => p.factory!), mine = o.factory;
  // Seer's factories do not look at the market above. Its tokens are then of other money than the ones this market is made of, and
  // whoever leaves some of those with Seer's router beforehand can take out what somebody else puts in (simulated on 2026-12-23).
  if (above.some((f) => f !== mine && (f.kind === "futarchy" || mine.kind === "futarchy" || f.unpriced !== mine.unpriced))) return { ...o, may: "never", why: "This market depends on one from another of Seer's factories, of another kind or made from other money. In such a pair somebody else can take what is put in, so this bot does not touch it." };
  const least = [o.factory, ...above].reduce((a, b) => (RANK.indexOf(b.may) < RANK.indexOf(a.may) ? b : a));
  if (least.may === "trade" && stuck.has(o.market.toLowerCase())) return { ...o, may: "leave", why: "This proposal is made from " + NO_SPLIT[chainId]!.symbol + ", and" + on + " Seer's futarchy contract cannot take that in. So nothing can be opened here." };
  const thing = least.kind === "futarchy" ? "proposal " : "market ";
  return { ...o, may: least.may, ...(least.may === "trade" ? {} : { why: (least === o.factory ? "This " + thing : "The " + thing + "above this one ") + least.why }) };
}

/** Where each of these markets comes from, with everything above it. One answer per market, in the same order; throws when the chain could not be asked. */
export async function originsOf(client: PublicClient, chainId: ChainId, markets: readonly Address[]): Promise<Origin[]> {
  if (!markets.length) return [];
  const known = await listing(client, chainId, markets);
  const from = (m: Address) => known.get(m.toLowerCase());
  const up = above.get(chainId) ?? new Map<string, { market: Address; slot: number } | undefined>();
  above.set(chainId, up);
  let next = markets.filter(from);
  for (let depth = 0; next.length && depth <= DEEPEST; depth++) {
    const here = [...new Map(next.map((m) => [m.toLowerCase(), m])).values()], ask = here.filter((m) => !up.has(m.toLowerCase()));
    const got = await readMany<Address | bigint>(client, ask.flatMap((address) => [{ address, abi, functionName: "parentMarket" }, { address, abi, functionName: "parentOutcome" }] satisfies Call[]), "the markets above, on " + CHAIN_SHORT[chainId], 200);
    ask.forEach((m, i) => {
      const [parent, slot] = [got[2 * i] as Address | undefined, got[2 * i + 1] as bigint | undefined];
      // the prototype has no such function, and nothing is done with it anyway
      if (parent === undefined && from(m)!.may !== "never") throw new Error(m + " on " + CHAIN_SHORT[chainId] + " does not say which market it depends on, so it cannot be checked.");
      if (parent === undefined || parent === zeroAddress) return void up.set(m.toLowerCase(), undefined);
      if (slot === undefined) throw new Error(m + " on " + CHAIN_SHORT[chainId] + " does not say which outcome it depends on, so it cannot be checked.");
      up.set(m.toLowerCase(), { market: parent, slot: Number(slot) });
    });
    // also from those that were known: an earlier walk can have ended half-way
    next = here.flatMap((m) => up.get(m.toLowerCase())?.market ?? []).filter(from);
  }
  const stuck = new Set<string>();
  const cannot = NO_SPLIT[chainId]?.token.toLowerCase();
  const proposals = cannot ? ([...new Set(markets.map((m) => m.toLowerCase()))].filter((m) => known.get(m)?.kind === "futarchy") as Address[]) : [];
  const made = await readMany<Address>(client, proposals.flatMap((address) => [{ address, abi, functionName: "collateralToken1" }, { address, abi, functionName: "collateralToken2" }] satisfies Call[]), "what the proposals on " + CHAIN_SHORT[chainId] + " are made from", 200);
  proposals.forEach((m, i) => {
    const pair = made.slice(2 * i, 2 * i + 2);
    if (pair.includes(undefined)) throw new Error(m + " on " + CHAIN_SHORT[chainId] + " does not say what it is made from, so it cannot be checked.");
    if (pair.some((t) => t!.toLowerCase() === cannot)) stuck.add(m);
  });
  return markets.map((market) => {
    const parents: Origin["parents"] = [];
    for (let p = up.get(market.toLowerCase()); p; p = up.get(p.market.toLowerCase())) {
      parents.push({ ...p, factory: from(p.market) });
      if (parents.length > DEEPEST) return { market, factory: from(market), parents, may: "never", why: "This market depends on more than " + DEEPEST + " others, one above the other, which no real one does. So this bot does not touch it." };
    }
    return judge(chainId, { market, factory: from(market), parents }, stuck);
  });
}

export const originOf = async (client: PublicClient, chainId: ChainId, market: Address): Promise<Origin> => (await originsOf(client, chainId, [market]))[0];

/**
 * Whether Seer's contracts on this chain are still what config.ts and the table above say: what is wrong, one line each, and
 * nothing when all is well. For verify-dex. Throws when the chain could not be asked.
 */
export async function checkSeerContracts(client: PublicClient, chainId: ChainId): Promise<string[]> {
  const seer = SEER_ADDRESSES[chainId];
  const wrong: string[] = [];
  const same = (what: string, is: unknown, should: Address) => {
    if (typeof is !== "string") wrong.push(what + " did not answer");
    else if (is.toLowerCase() !== should.toLowerCase()) wrong.push(what + " is " + is + ", and " + should + " is configured");
  };
  const wanted: Array<[string, Call, Address]> = [
    ["the factory's conditionalTokens()", { address: seer.MarketFactory, abi, functionName: "conditionalTokens" }, seer.ConditionalTokens],
    ["the factory's realitio()", { address: seer.MarketFactory, abi, functionName: "realitio" }, seer.Reality],
    ["the factory's realityProxy()", { address: seer.MarketFactory, abi, functionName: "realityProxy" }, seer.RealityProxy],
    ["the factory's wrapped1155Factory()", { address: seer.MarketFactory, abi, functionName: "wrapped1155Factory" }, WRAPPED_1155_FACTORY],
    ["the factory's collateralToken()", { address: seer.MarketFactory, abi, functionName: "collateralToken" }, seer.Collateral],
    ["the factory's market()", { address: seer.MarketFactory, abi, functionName: "market" }, seer.MarketImplementation],
    ["the router's conditionalTokens()", { address: seer.Router, abi, functionName: "conditionalTokens" }, seer.ConditionalTokens],
    ...Object.values(FUTARCHY[chainId] ?? {}).flatMap((d): typeof wanted => [
      ["the futarchy factory's proposal() at " + d.factory, { address: d.factory, abi, functionName: "proposal" }, d.implementation],
      ["the futarchy router's conditionalTokens() at " + d.router, { address: d.router, abi, functionName: "conditionalTokens" }, seer.ConditionalTokens],
    ]),
    // whatever a factory's markets are made of, their tokens are held and their questions are asked in the same place
    ...FACTORIES[chainId].filter((f) => f.address !== seer.MarketFactory).flatMap((f): typeof wanted => [
      ["the " + f.name + " factory's conditionalTokens()", { address: f.address, abi, functionName: "conditionalTokens" }, seer.ConditionalTokens],
      ["the " + f.name + " factory's realitio()", { address: f.address, abi, functionName: "realitio" }, seer.Reality],
    ]),
  ];
  const what = "Seer's contracts on " + CHAIN_SHORT[chainId];
  const [got, timeouts] = await Promise.all([readMany<unknown>(client, wanted.map(([, call]) => call), what), readMany<number>(client, FACTORIES[chainId].map((f) => ({ address: f.address, abi, functionName: "questionTimeout" })), what)]);
  wanted.forEach(([label, , should], i) => same(label, got[i], should));
  FACTORIES[chainId].forEach((f, i) => {
    // the time everybody has to correct a wrong answer
    if (f.may === "trade" && Number(timeouts[i] ?? 0) < 86_400) wrong.push("answers in the " + f.name + " factory's markets are final after " + (timeouts[i] ?? "an unknown number of") + " seconds, which is too short to trade them");
  });
  const code = await withRetry(() => client.getCode({ address: seer.Router }), what);
  for (const f of ["splitPosition(address,address,uint256)", "mergePositions(address,address,uint256)", "redeemPositions(address,address,uint256[],uint256[])"]) if (!code?.includes(toFunctionSelector("function " + f).slice(2))) wrong.push("the router at " + seer.Router + " has no " + f.split("(")[0] + "()");
  await readLists(client, chainId).catch((e: Error) => {
    if (/RPC failed after/.test(e.message)) throw e;
    wrong.push(e.message);
  });
  return wrong;
}
