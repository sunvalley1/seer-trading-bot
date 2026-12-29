/**
 * One picture of a market: what it is and what hangs above it, where it stands, every pool of its tokens, and what the wallet holds.
 * Every command that looks, plans, trades or leaves works from this one, so that none of them sees another market than the others.
 *
 * Read in a handful of requests, and for many markets at once in hardly more: what they share is read once. "Could not be asked" is
 * an error for all of them, never an empty pool or an empty wallet. What is wrong with one market is that market's error only.
 */
import { formatUnits, getAddress, parseAbi, type Address, type PublicClient } from "viem";
import { awake } from "./awake.js";
import { getPublicClient, rpcOf } from "./clients.js";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { withRetry } from "./dex.js";
import { after, COIN, fairFor, MOST_LOST, SAVINGS, spareCoin } from "./fund.js";
import { MULTICALL3, noAnswer, readApart, readMany, type Call } from "./many.js";
import { asRecorded, communitySays, judgeState, whyNot, type MarketState } from "./market-state.js";
import { savingsRate } from "./money.js";
import { cleanName } from "./names.js";
import { originsOf } from "./origin.js";
import { pathOf, standingsOf, type Held, type Level, type MarketType, type Path, type Question, type Standing } from "./path.js";
import { readPools, type Pool, type Token, type Wanted } from "./pools.js";
import { readProposals, type Proposal } from "./proposal.js";
import { botMode } from "./settings.js";
import { ROOT, unitOf, type LevelAbove, type Unit } from "./sizing.js";

export interface Coin extends Token {
  symbol: string;
}

/**
 * The pools of a market's tokens against one kind of money. Prices on two boards mean different things and are never mixed: against
 * the token a market is made from, a price is what an outcome is worth IF everything above happens; against the root's money it has
 * the chance of all that in it.
 */
export interface Board {
  /** what is paid with. In a proposal each answer is paid with its own token of this money: that is `quote` in the pool. */
  quote: Coin;
  /** the prices are in the root's money although the market hangs on another one: they are what the whole path is worth, and nothing has to be split to buy here */
  wholePath: boolean;
  /** by slot: every pool there is, the best first. One without liquidity at its price is in it too, at the end. */
  pools: Pool[][];
  /** by slot: the one to trade in. Undefined without a live pool; there may still be a way out (see Pool.live). */
  best: Array<Pool | undefined>;
  /** by slot: what the market thinks, as money per token in `best`, never scaled to add up to 1. Undefined where nothing says it. */
  prices: Array<number | undefined>;
}

export interface Wallet {
  account: Address;
  /** What it holds of a token, in base units. Throws for one that was not read, because unknown is not none. */
  held: Held;
  /** the chain's own coin, for gas */
  native: bigint;
  /**
   * An agent's own wallet, read for a trade: what is there of the coin that a person sends, above what the fees need. A script makes the
   * savings dollar out of it right before a trade that needs it (top-up.ts), at least `brings` of it, and `held` counts that already.
   */
  coin?: { symbol: string; decimals: number; amount: bigint; brings: bigint };
}

/** One level above the market, for unitOf(): what the token that the next level is made from is worth. */
export interface Above extends LevelAbove {
  market: Address;
  slot: number;
  token: Address;
  /** its price in the root's money, where it has such a pool: the chance of everything up to here */
  atRoot?: number;
}

interface Common {
  chainId: ChainId;
  market: Address;
  /** the whole question, safe to print on a line of its own; inside a sentence use quoted() */
  name: string;
  /** by slot. The last is Invalid; only a Yes/No proposal has none, there Invalid pays No. */
  outcomes: string[];
  /** what stands in the way of a new position, and what the oracle says: see whyNoNew() */
  state: MarketState;
  boards: Board[];
  /** only when an account was given */
  wallet?: Wallet;
}

export interface MarketSnapshot extends Common {
  kind: "market";
  type?: MarketType;
  /** what the market and everything above it say of themselves, where they come from (path.origin), and the standing answers */
  path: Path;
  /** what this market is made from: the root's money, or the token of an outcome above */
  own: Coin;
  /** the root's money, in which limits are counted */
  root: Coin;
  /** the root first; empty for a market that hangs on nothing */
  above: Above[];
  /** what one `own` is worth in the root's money; unknown where the pools above do not say it */
  unit: Unit;
  // boards: [against own] or [against own, against root]
}

export interface ProposalSnapshot extends Common, Omit<Proposal, "asset" | "money"> {
  kind: "futarchy";
  path: Standing;
  /** what is priced */
  asset: Coin;
  /** what it is priced in */
  money: Coin;
  assetSymbols: string[];
  moneySymbols: string[];
  /** the one question, as the oracle has it now */
  question: Question;
  /** the answer can no longer change; the payout may still have to be recorded */
  finalized: boolean;
  /** the slot that pays, once the answer was recorded */
  winningSlot?: number;
  /** by answer: the pool of its asset against its money. The best one, or one without liquidity when there is no other. */
  pools: Array<Pool | undefined>;
  // boards: one, of these pools. A price is money per asset in the world of that answer, not a chance.
}

export type Snapshot = MarketSnapshot | ProposalSnapshot;

export interface ReadOptions {
  /** what this wallet holds is read too: every token on every level, the root's money and the coin for gas */
  account?: Address;
  /** To sell, merge or redeem, or to count what that brings. A final answer then counts also before somebody has recorded it (path.unrecorded), and Seer's site is not asked what its community thinks, because that never stands in the way of leaving. */
  leaving?: boolean;
}

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function symbol() view returns (string)", "function decimals() view returns (uint8)", "function getEthBalance(address) view returns (uint256)"]);
const key = (a: Address) => a.toLowerCase();
const READS = 300;

/** What a wallet holds of these tokens, and of the chain's own coin. */
export async function readWallet(client: PublicClient, chainId: ChainId, account: Address, tokens: readonly Address[]): Promise<Wallet> {
  const all = [...new Set(tokens.map(key))] as Address[];
  const calls: Call[] = [{ address: MULTICALL3, abi: erc20, functionName: "getEthBalance", args: [account] }, ...all.map((address) => ({ address, abi: erc20, functionName: "balanceOf", args: [account] }))];
  const [native, ...got] = await readMany<bigint>(client, calls, "the wallet's balances on " + CHAIN_SHORT[chainId], READS);
  if (native === undefined) throw new Error("The chain did not say how much of its own coin the wallet holds on " + CHAIN_SHORT[chainId] + ".");
  const has = new Map(all.map((t, i) => [t as string, got[i]]));
  return {
    account,
    native,
    held: (token) => {
      const amount = has.get(key(token));
      if (amount === undefined) throw new Error(has.has(key(token)) ? "The token " + token + " on " + CHAIN_SHORT[chainId] + " does not say how much of it the wallet holds." : "Nobody asked how much of " + token + " the wallet holds.");
      return amount;
    },
  };
}

/**
 * The same for whoever says next that there is nothing to get out or to collect. When none of `tokens` is there, another endpoint is asked,
 * too: the first one may be wrong, and the person would take a position that is open for one that is closed. It may also be a block behind,
 * right after a trade, and that is over in a moment. `money`: what else is needed of the wallet.
 */
export async function readHoldings(client: PublicClient, chainId: ChainId, account: Address, tokens: readonly Address[], money: readonly Address[] = []): Promise<Wallet> {
  const read = (from: PublicClient) => readWallet(from, chainId, account, [...tokens, ...money]);
  const something = (w: Wallet) => tokens.some((t) => {
    try {
      return w.held(t) > 0n;
    } catch {
      return true; // that one does not say
    }
  });
  for (const began = awake(); ; await new Promise((r) => setTimeout(r, 1_500))) {
    const w = await read(client);
    if (!tokens.length || something(w)) return w;
    const other = await read(getPublicClient(chainId, rpcOf(client), "simulate") as PublicClient).catch(() => undefined);
    if (!other || !something(other)) return w;
    if (awake() - began > 15_000) throw new Error("Two endpoints of " + CHAIN_SHORT[chainId] + " do not say the same about what this wallet holds, so one of them is wrong. Try again in a few minutes.");
  }
}

const isRoot = (chainId: ChainId, token: Address) => key(token) === key(SAVINGS[chainId].address);
/** Whether the bot may change what is in this wallet: an agent's own. In approve mode it is the person's, and then nothing in it is touched. */
export const agentsOwn = (account: Address) => botMode() === "budget" && process.env.LIQUIDITY_WALLET?.trim().toLowerCase() === key(account);
/** Counts the coin that a person sent as what the bot makes of it. */
async function withCoin(client: PublicClient, chainId: ChainId, w: Wallet): Promise<Wallet> {
  const { symbol, decimals, address } = COIN[chainId], price = await withRetry(() => client.getGasPrice(), "gas price").catch(() => 0n);
  const amount = spareCoin(chainId, address ? w.held(address) : w.native, price);
  if (!amount) return w;
  const brings = after(fairFor(chainId, "in", amount, await savingsRate(client, chainId)), MOST_LOST);
  return { ...w, coin: { symbol, decimals, amount, brings }, held: (t) => w.held(t) + (isRoot(chainId, t) ? brings : 0n) };
}
/** A wallet for a trade: as it is, and with what the bot makes of the coin that a person sent. Only what is paid for with the savings dollar can use the second. */
async function readBoth(client: PublicClient, chainId: ChainId, account: Address, tokens: readonly Address[]): Promise<{ bare: Wallet; counted: Wallet }> {
  const own = agentsOwn(account), { address } = COIN[chainId];
  const bare = await readWallet(client, chainId, account, own && address ? [...tokens, address] : tokens);
  return { bare, counted: own ? await withCoin(client, chainId, bare) : bare };
}
/** What a wallet can pay for an ordinary market with: readWallet(), and in an agent's own wallet also what the bot makes of the coin that a person sent. */
export const readPurse = async (client: PublicClient, chainId: ChainId, account: Address, tokens: readonly Address[]): Promise<Wallet> => (await readBoth(client, chainId, account, tokens)).counted;

/** Name and decimals of tokens. Only what `money` names has to say its decimals; the rest are outcome tokens, which count like the money they are made from. */
async function readCoins(client: PublicClient, chainId: ChainId, money: readonly Address[], tokens: readonly Address[]) {
  const moneys = [...new Set(money.map(key))] as Address[], rest = [...new Set(tokens.map(key))].filter((t) => !moneys.includes(t as Address)) as Address[];
  const got = await readMany<string | number>(client, [...[...moneys, ...rest].map((address) => ({ address, abi: erc20, functionName: "symbol" })), ...moneys.map((address) => ({ address, abi: erc20, functionName: "decimals" }))], "the names of the tokens on " + CHAIN_SHORT[chainId], READS);
  const symbols = new Map([...moneys, ...rest].map((t, i) => [t as string, cleanName(String(got[i] ?? "?"), 40) || "?"]));
  const decimals = new Map(moneys.map((t, i) => [t as string, got[moneys.length + rest.length + i] as number | undefined]));
  return {
    symbol: (t: Address) => symbols.get(key(t)) ?? "?",
    money(t: Address): Coin {
      const d = decimals.get(key(t));
      if (d === undefined) throw new Error("The token " + t + " on " + CHAIN_SHORT[chainId] + " does not say in what it counts, so nothing can be paid with it.");
      return { address: getAddress(t), symbol: symbols.get(key(t))!, decimals: Number(d) };
    },
  };
}

/** Pools asked for one by one and read together, each pair once however many markets need it. */
function poolsOf(client: PublicClient, chainId: ChainId) {
  const pairs = new Map<string, Wanted>(), id = (token: Address, quote: Address) => key(token) + "|" + key(quote);
  let found: Map<string, Pool[]>;
  return {
    want: (token: Token, quote: Token) => void pairs.set(id(token.address, quote.address), { token, quotes: [quote] }),
    async read() {
      const lists = await readPools(client, chainId, [...pairs.values()]);
      found = new Map([...pairs.keys()].map((k, i) => [k, lists[i]]));
    },
    get: (token: Address, quote: Address): Pool[] => {
      const list = found.get(id(token, quote));
      if (!list) throw new Error("nobody asked for the pools of " + token);
      return list;
    },
  };
}

/** The tokens of all levels, by slot, with what each level is made from: everything a position in this market can consist of. */
export const tokensOf = (path: Path): Address[] => [path.collateral, ...path.levels.flatMap((l) => l.tokens)];
/** Where a level hangs in the one above it. */
const slotAbove = (l: Level) => l.parentSlot!;

function boardOf(quote: Coin, wholePath: boolean, pools: Pool[][]): Board {
  const best = pools.map((list) => list.find((p) => p.live));
  return { quote, wholePath, pools, best, prices: best.map((p) => p?.price) };
}

/** What the levels above are worth. A level that was settled is worth what it pays, whatever its old pools still say. */
function worthAbove(path: Path, priceOf: (token: Address, quote: Address) => number | undefined): { above: Above[]; unit: Unit } {
  const above = path.levels.slice(1).map((below, i): Above => {
    const l = path.levels[i], slot = slotAbove(below), token = l.tokens[slot], whole = l.payouts?.reduce((a, b) => a + b, 0n);
    const share = whole ? Number((l.payouts![slot] * 10n ** 15n) / whole) / 1e15 : undefined;
    const atRoot = priceOf(token, path.collateral);
    return { market: l.market, slot, token, type: l.type as Above["type"], pays: l.type && (share ?? priceOf(token, l.own)), ...(share !== undefined && l.type === "multi-select" ? { winners: l.payouts!.filter((p) => p > 0n).length } : {}), ...(atRoot === undefined ? {} : { atRoot }) };
  });
  if (!above.length) return { above, unit: ROOT };
  const unit = unitOf(above);
  // on a dead path nothing is worth anything; and the token itself may be traded for the root's money, although a level further up has no price
  return { above, unit: { ...unit, now: path.dead ? 0 : (unit.now ?? above[above.length - 1].atRoot) } };
}

/**
 * The market as it will be read once trades that are only planned are made: so much `more` of each token is in the wallet, and in the
 * pools that they use a token has another `price`, in money per token. Undefined is a price that stays as it is.
 */
export function asItWillBe(s: MarketSnapshot, more: Held, price: (token: Address, quote: Address) => number | undefined): MarketSnapshot {
  const { levels, collateral } = s.path, { tokens } = levels[levels.length - 1], then = { ...s, wallet: { ...s.wallet!, held: (token: Address) => (s.wallet?.held(token) ?? 0n) + more(token) } };
  const boards = s.boards.map((b) => ({ ...b, prices: b.prices.map((p, slot) => price(tokens[slot], b.quote.address) ?? p) }));
  // whoever compares sees at once that nothing has moved
  if (boards.every((b, i) => b.prices.every((p, slot) => p === s.boards[i].prices[slot])) && s.above.every((a, i) => [levels[i].own, collateral].every((quote) => price(a.token, quote) === undefined))) return then;
  const was = (token: Address, quote: Address) => ((a) => (key(quote) === key(collateral) ? a.atRoot : a.pays))(s.above.find((a) => a.token === token)!);
  return { ...then, boards, ...worthAbove(s.path, (token, quote) => price(token, quote) ?? was(token, quote)) };
}

/**
 * Each of these markets as it is now, in the same order: ordinary ones at any depth, and proposals. In place of one that is not
 * Seer's, or that makes no sense, stands an error with the reason as a sentence. Throws when the chain could not be asked.
 */
export async function readSnapshots(client: PublicClient, chainId: ChainId, markets: readonly Address[], o: ReadOptions = {}): Promise<Array<Snapshot | Error>> {
  const origins = await originsOf(client, chainId, markets), real = origins.filter((x) => x.may !== "never");
  if (!real.length) return origins.map((x) => new Error(x.why));
  // the site takes longer than the chain, so it is asked at the same time
  const said = o.leaving ? undefined : communitySays(chainId, real.map((x) => x.market));
  const standings = await readApart(real, (some) => standingsOf(client, chainId, some));
  const fine = standings.filter((s): s is Standing => !(s instanceof Error));
  const isProposal = (s: Standing) => s.levels[s.levels.length - 1].kind === "futarchy";
  const asked = fine.filter(isProposal), made = await readApart(asked, (some) => readProposals(client, chainId, some));
  const paths = new Map(fine.filter((s) => !isProposal(s)).map((s) => [s, o.leaving ? asRecorded(pathOf(s)).path : pathOf(s)])), proposals = new Map(asked.map((s, i) => [s, made[i]]));
  const both = [...proposals.values()].filter((p): p is Proposal => !(p instanceof Error));

  const coins = await readCoins(client, chainId, [...[...paths.values()].map((p) => p.collateral), ...both.flatMap((p) => [p.asset, p.money])], [...[...paths.values()].map((p) => p.levels[p.levels.length - 1].own), ...both.flatMap((p) => [...p.assetTokens, ...p.moneyTokens])]);
  const pools = poolsOf(client, chainId);
  const apart = <T>(work: () => T): T | Error => {
    try {
      return work();
    } catch (e) {
      if (noAnswer(e)) throw e;
      return e as Error;
    }
  };
  /** First what each one needs, then, when it was read, what it looks like. An error in a market's own answers stays with that market. */
  const build = [...fine].map((s) => apart((): (() => Omit<MarketSnapshot, "state" | "wallet"> | Omit<ProposalSnapshot, "state" | "wallet">) => {
    const me = s.levels[s.levels.length - 1], common = { chainId, market: me.market, name: me.name, outcomes: me.outcomes };
    const path = paths.get(s);
    if (path) {
      const root = coins.money(path.collateral), last = path.levels[path.levels.length - 1], deep = path.levels.length > 1;
      const token = (address: Address): Coin => (key(address) === key(root.address) ? root : { address, decimals: root.decimals, symbol: coins.symbol(address) });
      const own = token(last.own);
      for (const t of last.tokens) for (const quote of deep ? [own, root] : [root]) pools.want(token(t), quote);
      path.levels.slice(0, -1).forEach((l, i) => [l.own, root.address].forEach((quote) => pools.want(token(l.tokens[slotAbove(path.levels[i + 1])]), token(quote))));
      return () => {
        const board = (quote: Coin) => boardOf(quote, quote !== own, last.tokens.map((t) => pools.get(t, quote.address)));
        const live = (t: Address, quote: Address) => pools.get(t, quote).find((p) => p.live)?.price;
        return { kind: "market", ...common, ...(me.type ? { type: me.type } : {}), path, own, root, boards: deep ? [board(own), board(root)] : [board(own)], ...worthAbove(path, live) };
      };
    }
    const p = proposals.get(s)!;
    if (p instanceof Error) throw p;
    const asset = coins.money(p.asset), money = coins.money(p.money);
    const pair = p.answers.map((_, i) => [{ address: p.assetTokens[i], decimals: asset.decimals }, { address: p.moneyTokens[i], decimals: money.decimals }] as const);
    for (const [a, m] of pair) pools.want(a, m);
    const [question] = me.questions, winningSlot = me.payouts?.findIndex((x) => x > 0n);
    return () => {
      const board = boardOf(money, false, pair.map(([a, m]) => pools.get(a.address, m.address)));
      return { kind: "futarchy", ...common, path: s, ...p, asset, money, assetSymbols: p.assetTokens.map(coins.symbol), moneySymbols: p.moneyTokens.map(coins.symbol), question, finalized: !question.disputed && question.finalAt !== undefined && question.finalAt <= s.at, ...(winningSlot === undefined || winningSlot < 0 ? {} : { winningSlot }), pools: board.pools.map((list) => list[0]), boards: [board] };
    };
  }));
  const purse = [...[...paths.values()].flatMap(tokensOf), ...both.flatMap((p) => [p.asset, p.money, ...p.levels.flatMap((l) => [...l.assetTokens, ...l.moneyTokens])])];
  // to leave, nothing has to be paid, and what could be is not to be mistaken for what was brought back
  const wallets = async (account: Address) => (o.leaving ? { bare: await readWallet(client, chainId, account, purse) } : readBoth(client, chainId, account, purse));
  const [, wallet, listed] = await Promise.all([pools.read(), o.account ? wallets(o.account) : undefined, said]);

  const by = new Map(fine.map((s, i) => [s, apart(() => {
    const make = build[i];
    if (make instanceof Error) throw make;
    const made = make() as Snapshot, inRoot = made.kind === "market" || isRoot(chainId, made.money.address);
    return { ...made, state: judgeState(s, o.leaving ? "nothing" : listed && (listed.get(key(s.levels[s.levels.length - 1].market)) ?? "nothing")), ...(wallet ? { wallet: (inRoot && "counted" in wallet ? wallet.counted : undefined) ?? wallet.bare } : {}) } as Snapshot;
  })]));
  const at = new Map(real.map((x, i) => [x, standings[i]]));
  return origins.map((x) => {
    const s = at.get(x);
    return s === undefined ? new Error(x.why) : s instanceof Error ? s : by.get(s)!;
  });
}

/** One market. Ends in a sentence when it is not Seer's or makes no sense. */
export async function readSnapshot(client: PublicClient, chainId: ChainId, market: Address, o: ReadOptions = {}): Promise<Snapshot> {
  const [s] = await readSnapshots(client, chainId, [market], o);
  if (s instanceof Error) throw s;
  return s;
}

/** The same for a command that has another way for proposals, and has taken it already. */
export async function readMarketSnapshot(client: PublicClient, chainId: ChainId, market: Address, o: ReadOptions = {}): Promise<MarketSnapshot> {
  const s = await readSnapshot(client, chainId, market, o);
  if (s.kind !== "market") throw new Error(market + " on " + CHAIN_SHORT[chainId] + " is a futarchy proposal, not an ordinary market.");
  return s;
}

// ---------------------------------------------------------------- whether a position may be opened

/** Less than this of the money in a pool is what others left behind, not a pool to sell into: 14 markets on Base have 0.05 in all of theirs together. */
const LEFTOVER = 0.1;
/** The same for the tokens themselves, and for both sides of a proposal's pool, whose money can be worth thousands. */
const SPECK = 1e-6;
const much = (amount: bigint | undefined, t: Token) => (amount === undefined ? Infinity : Number(formatUnits(amount, t.decimals)));

/** Why nothing can be bought or sold in these pools now; undefined when something can. What a v4 pool holds is not known, so there its liquidity counts. */
export function whyNoPool(pools: readonly Pool[], leftover = LEFTOVER): string | undefined {
  if (!pools.length) return "Nobody has made a pool for this market, so nothing can be traded there.";
  const live = pools.filter((p) => p.live);
  if (!live.length) return "There is no money in this market's pools now, so nothing can be traded there.";
  if (live.some((p) => much(p.tokenBalance, p.token) >= SPECK || much(p.quoteBalance, p.quote) >= leftover)) return undefined;
  return "There is nothing left to buy in this market's pools and next to no money in them, so nothing can be traded there now.";
}

/**
 * Why no NEW position may be opened in this market now, in sentences for a person; undefined when one may. Where it comes from, where
 * it stands and whether its pools hold anything are all in here. `unattended`: nobody looks at the trade before it is sent.
 * Never ask this before selling, merging or redeeming: nothing of it stands in the way of leaving.
 */
export function whyNoNew(s: Snapshot, unattended: boolean): string | undefined {
  const priceless = unattended ? s.state.notes.find((n) => n.code === "no-dollar-price")?.text : undefined;
  return whyNot(s.state, unattended) ?? priceless ?? whyNoPool(poolsIn(s), s.kind === "futarchy" ? SPECK : LEFTOVER);
}

/** Every pool of a market. */
export const poolsIn = (s: Pick<Snapshot, "boards">): Pool[] => s.boards.flatMap((b) => b.pools.flat());

/** The board to look at first: the one in the market's own money, unless only the other one has pools with liquidity. */
export const mainBoard = (s: Snapshot): Board => s.boards.find((b) => b.best.some(Boolean)) ?? s.boards[0];
