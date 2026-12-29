/**
 * One item of the queue, held against its market as it is now: when it comes in, at the gate of the cloud (queue-import.ts), before a
 * person is asked about it, and before it is sent. All of them ask here, and here it is judged with the functions of `plan` and `trade`
 * (one-trade.ts). So none of them lets something pass that the next one refuses, and none has a rule of its own.
 */
import { formatUnits, getAddress, isAddress, type Address, type PublicClient } from "viem";
import type { Args } from "./args.js";
import { getPublicClient } from "./clients.js";
import { CHAINS, CHAIN_SHORT, parseChainId } from "./config.js";
import { fixed, holdingLines } from "./describe.js";
import { readCommand } from "./estimate.js";
import { feeOf, MOST_CONFIRMATIONS, Stop } from "./exits.js";
import { fmtPrice } from "./futarchy.js";
import { dollars } from "./limits.js";
import { marketLink } from "./market-ref.js";
import { unitsFor, usdPerToken } from "./money.js";
import { isShort, keptTrade, meant, once, stateOf, under, type Kept, type Later, type Weighing } from "./one-trade.js";
import type { Item } from "./queue-file.js";
import { giveNumbers, oddReasons, REASONS } from "./reasons.js";
import { PASS_FOLDER } from "./records.js";
import { botMode, limits } from "./settings.js";
import { underLeast } from "./sizing.js";
import { mainBoard, readSnapshot, type MarketSnapshot, type Snapshot } from "./snapshot.js";
import { thenOf } from "./together.js";
import { addressOf, isNotNow, reasonIn } from "./unfinished.js";
import { tidy } from "./view.js";
import { setsOf, USUAL, wayOut } from "./ways-out.js";

const unattended = (): boolean => botMode() === "budget";

// ---------------------------------------------------------------- the item itself

/** An amount as the trading commands take it: "5", "0.25" or ".5", above zero. They cannot read "1e3". */
export const isAmount = (v: unknown): v is string => typeof v === "string" && /^(\d+\.?\d*|\.\d+)$/.test(v) && Number(v) > 0;

/**
 * What is wrong with an item as it stands in the file, in a few words; undefined when nothing is. `queue add` writes only good
 * ones, but the file lies where an AI can write too, and what is in it moves money: whoever takes an item from there asks first.
 */
export function malformed(item: Item): string | undefined {
  const none = (v: unknown) => v === undefined || v === null;
  if (typeof item.id !== "string" || !item.id.trim()) return "it has no id";
  if (!none(item.kind) && !["trade", "unwind"].includes(item.kind!)) return "its kind is neither trade nor unwind";
  if (!/^\d+$/.test(String(item.chain)) || !(Number(item.chain) in CHAINS)) return "its chain is not one that the bot trades on";
  if (typeof item.market !== "string" || !item.market) return "it names no market";
  if (item.kind !== "unwind") {
    if (!Number.isInteger(item.outcome) || item.outcome < 0) return "its outcome is not a whole number";
    if (!(item.futarchy ? ["buy", "sell"] : ["direct", "split", "fade"]).includes(item.route)) return "its route is not one for this kind of market";
    if (!isAmount(item.size)) return "its size is not a number above 0";
    const odd = none(item.reasons) ? undefined : oddReasons(item.reasons);
    if (odd) return odd;
  }
  if (!none(item.sets) && !isAmount(item.sets)) return "its number of sets is not a number above 0";
  if (!none(item.pass) && !(typeof item.pass === "string" && PASS_FOLDER.test(item.pass))) return "the pass it names is none";
  // without that nobody can ask the chain what became of it, and it would wait for ever
  if (!none(item.startedAt) && !Number.isFinite(Date.parse(String(item.startedAt)))) return "the time at which it was started cannot be read";
  const address = (v: unknown) => typeof v === "string" && isAddress(v, { strict: false });
  const all = <T>(list: T[] | undefined, fine: (x: T) => boolean) => Array.isArray(list) && list.every((x) => typeof x === "object" && x !== null && fine(x)), wallet = (list?: NonNullable<Item["leaves"]>["alone"]) => all(list, (x) => address(x.token) && /^-?\d+$/.test(x.amount));
  if ((!none(item.root) && !address(item.root)) || (!none(item.leaves) && !(wallet(item.leaves!.alone) && wallet(item.leaves!.sales) && all(item.leaves!.asks, (x) => address(x.token) && address(x.quote) && Number.isFinite(x.price) && x.price > 0)))) return "what it says about the trades after it cannot be read";
  if (!none(item.prices) && !(Array.isArray(item.prices) && item.prices.every((p) => p === null || typeof p === "number"))) return "its prices are not a list of numbers";
  return undefined;
}

/** What `trade` is told about it after the market, word by word. */
export const wordsOf = (item: Item): string[] => ["--outcome", String(item.outcome), "--route", item.route, "--size", item.size, ...(item.reasons ?? []), ...(item.allowAdd === true ? ["--allow-add"] : [])];
/** The same as the options that `trade` makes of these words. */
const argsOf = (item: Item): Args => ({ ...readCommand(item.reasons ?? [], REASONS), outcome: String(item.outcome), route: item.route, size: item.size, ...(item.allowAdd === true ? { "allow-add": true } : {}) });

const at = async (item: Pick<Item, "market" | "chain">): Promise<{ chainId: ReturnType<typeof parseChainId>; address: Address; client: PublicClient }> => {
  const chainId = parseChainId(item.chain);
  return { chainId, address: await addressOf(item), client: getPublicClient(chainId) as PublicClient };
};

// ---------------------------------------------------------------- a new trade

/** What was found out about a new trade: it can be sent, or why not. `wrong`: what it says cannot be read, or does not fit its market. `notNow`: something did not answer, and that says nothing about the trade. `over`: it is more than one trade may be. `short`: the wallet has too little money for it. */
export type Look = ({ kept: Kept; why?: undefined } & Partial<Record<Not, undefined>>) | ({ kept?: undefined; why: string } & Partial<Record<Not, true>>);
type Not = "wrong" | "notNow" | "over" | "short";

/** Why a trade that nobody looks at is not sent without the numbers it was decided by. */
export const NO_NUMBERS = "nothing says what the agent thinks of this market, so nobody can judge whether the trade is worth it at the prices of now";

/** What those of a plan which come first leave for the ones after them: the wallet, and the prices. */
export function leftBy(items: ReadonlyArray<Pick<Item, "chain" | "market" | "root" | "leaves">>, chain: number): Later {
  const here = items.filter((i) => Number(i.chain) === chain && i.leaves && i.root && isAddress(i.market, { strict: false })), asks = here.flatMap((i) => i.leaves!.asks.map((x) => ({ token: getAddress(x.token), quote: getAddress(x.quote), price: x.price })));
  const of = (way: "alone" | "sales") => thenOf(here.flatMap((i) => i.leaves![way].map((x) => ({ token: getAddress(x.token), amount: BigInt(x.amount) }))), asks), { then, more } = of("alone");
  return { then, more, sales: of("sales").then, markets: here.map((i) => ({ market: getAddress(i.market), root: getAddress(i.root!) })) };
}
/** The same as an item keeps it. */
export const leavesOf = ({ leaves: { alone, sales, asks } }: Kept): Item["leaves"] => ((plain: (list: Kept["leaves"]["alone"]) => NonNullable<Item["leaves"]>["alone"]) => ({ alone: plain(alone), sales: plain(sales), asks }))((list) => list.map((x) => ({ token: x.token, amount: String(x.amount) })));

/** MAX_TRADE is dollars, and what counts is the new money that leaves the wallet. */
function overTrade(kept: Kept, size: number): string | undefined {
  const { maxTrade } = limits();
  if (maxTrade === undefined || kept.usd === undefined || kept.usd <= maxTrade * (1 + 1e-9)) return undefined;
  const fits = Math.max(0, size - kept.amount + unitsFor(maxTrade, kept.one!.usd));
  return "this trade takes " + dollars(kept.usd) + " of new money (one " + kept.symbol + " counts as $" + tidy(kept.one!.usd) + ", " + kept.one!.source + "), and this bot's limit is $" + maxTrade + " a trade (MAX_TRADE)" + (fits > 0 ? ": " + Number(fits.toFixed(6)) + " or less would fit" : "");
}

/**
 * Judges a new trade as `trade` would do it now, and counts its money. `wallet`: without one nothing is there, and all of it is new money.
 * `o.later`: what the trades before it leave, while they still wait themselves. With it nobody asks here whether the money is there.
 */
export async function lookAt(item: Item, wallet: Address | undefined, o: Omit<Weighing, "say" | "anySize"> = {}): Promise<Look> {
  try {
    if (unattended() && !giveNumbers(item.reasons, item.futarchy)) return { why: NO_NUMBERS, wrong: true };
    const { chainId, address, client } = await at(item), kept = await keptTrade(client, { chainId, address, kind: item.futarchy ? "futarchy" : "market" }, argsOf(item), wallet, o), over = overTrade(kept, Number(item.size)), { maxTrade } = limits();
    if (over) return { why: over, over: true };
    if (kept.usd === undefined && maxTrade !== undefined) return { why: "the limit is $" + maxTrade + " a trade (MAX_TRADE), and nothing says now what one " + kept.symbol + " is worth in dollars", notNow: true };
    return { kept };
  } catch (e) {
    const why = (reasonIn((e as Error).message) ?? "it could not be looked at").replace(/\.$/, "");
    if (!(e instanceof Stop) || isNotNow(e.message)) return { why, notNow: true };
    return { why, ...(e.code === 2 ? { wrong: true } : {}), ...(isShort(e) ? { short: true } : {}) };
  }
}

// ---------------------------------------------------------------- the prices it was decided at

/** Prices as an item keeps them: what one token of each outcome costs, null where nothing says it. In a proposal it is money per asset, and six digits of it, because some cost a few millionths. */
export type Prices = NonNullable<Item["prices"]>;
export const pricesOf = (prices: ReadonlyArray<number | undefined>, futarchy?: boolean): Prices => prices.map((p) => (p === undefined ? null : Number(futarchy ? p.toPrecision(6) : p.toFixed(6))));

/** The prices of now in the pools that an item is about; undefined when they cannot be read. */
export async function pricesNow(item: Item, seen?: Weighing["seen"]): Promise<Prices | undefined> {
  try {
    const { chainId, address, client } = await at(item), s = await once(seen, "prices " + chainId + " " + address, () => readSnapshot(client, chainId, address));
    return pricesOf(boardOf(item, s).prices, item.futarchy);
  } catch {
    return undefined;
  }
}
/** A market that hangs on another one can have pools against two tokens, and a price means something else in each. */
function boardOf(item: Item, s: Snapshot): { prices: ReadonlyArray<number | undefined> } {
  if (item.kind === "unwind" || s.kind === "futarchy") return mainBoard(s);
  try {
    return meant(s, argsOf(item), unattended()).board;
  } catch {
    return mainBoard(s); // nothing can be traded there now, and whoever looks at it next says why
  }
}

/**
 * Why the prices are not those any more at which something was decided; undefined when they are. The only place where that is decided.
 * For a new trade a price that is not known at one of the two times counts as another one. Only where no outcome had a price then and none
 * has one now nothing can have moved. The end of a position is held back by a move that is known, because somebody can have pushed the price
 * of a small pool, and never by what could not be read: nobody has to stay in a market because an endpoint gave no answer for a moment.
 */
export function otherPrices({ kind, outcome, futarchy }: Pick<Item, "kind" | "outcome" | "futarchy">, then: Item["prices"], now: Item["prices"], most: number): string | undefined {
  const unsure = (why: string) => (kind === "unwind" ? undefined : why);
  if (!then) return unsure("no prices were recorded when it was decided");
  if (!now) return unsure("its prices could not be read again");
  if (then.length !== now.length) return "it was decided at the prices of something else";
  const known = (p: unknown): p is number => typeof p === "number", both = then.flatMap((p, i): Array<[number, number]> => (known(p) && known(now[i]) ? [[p, now[i] as number]] : []));
  if (both.length ? known(then[outcome]) !== known(now[outcome]) : [...then, ...now].some(known)) return unsure("the price of what it trades was not known then, or is not known now");
  // a price of money per asset is no part of 1, so there it is a part of the old price
  const moved = Math.max(0, ...both.map(([was, is]) => Math.abs(is - was) / (futarchy ? was : 1)));
  return moved > most ? (futarchy ? "an answer's price moved by " : "its market moved by ") + (100 * moved).toFixed(1) + (futarchy ? "%" : " points") + " after it was decided" : undefined;
}

// ---------------------------------------------------------------- the end of a position

/** Whether there is nothing that the end of a position in this market could turn into money: no token of the market in the wallet, and none of those above it. */
export async function holdsNothing(item: Item, wallet: Address): Promise<boolean> {
  const { chainId, address, client } = await at(item), s = await readSnapshot(client, chainId, address, { account: wallet, leaving: true });
  return (s.kind === "market" ? s.path.levels.flatMap((l) => l.tokens) : s.levels.flatMap((l) => [...l.assetTokens, ...l.moneyTokens])).every((t) => s.wallet!.held(t) === 0n);
}

/**
 * Why a part of a position is not sold where nobody looks at it: it is worth less than a trade has to be (MIN_TRADE), and the fees and the
 * place in the record are the same. All that is left can always be sold, whatever it is worth. Undefined when it may go.
 */
export async function smallPart(item: Item, wallet: Address): Promise<string | undefined> {
  if (!unattended() || !item.sets || item.futarchy) return undefined;
  const { chainId, address, client } = await at(item), s = await readSnapshot(client, chainId, address, { account: wallet, leaving: true });
  if (s.kind !== "market") return undefined;
  const each = Number(item.sets), has = s.path.levels[s.path.levels.length - 1].tokens.map((t) => Number(formatUnits(s.wallet!.held(t), s.root.decimals))), go = has.map((x) => Math.min(x, each)), b = mainBoard(s), unit = b.wholePath ? 1 : s.unit.now;
  if (!has.some((x) => x > each)) return undefined;
  const usd = await usdPerToken(client, chainId, s.root.address).then((p) => p.usd, () => undefined), sold = go.reduce((a, x, i) => a + x * (b.prices[i] ?? 0), 0), sets = Math.min(...go), least = limits().minTrade;
  // a price that nobody says is no reason to keep something
  if (usd === undefined || unit === undefined || go.some((x, i) => x > 0 && b.prices[i] === undefined)) return undefined;
  const worth = Math.max(sold, sets) * unit * usd;
  return underLeast(worth, least) ? item.sets + " of each outcome are worth about " + dollars(worth) + ", and a part of a position is only sold from $" + least.toFixed(2) + " on (MIN_TRADE). Without --sets all of it goes" : undefined;
}

// ---------------------------------------------------------------- for a person

const block = (head: string, lines: readonly string[]): string[] => lines.map((l, i) => (i ? "" : head).padEnd(9) + l);
/** What the end of a position does, for a list and for a question. */
export const capped = (item: Pick<Item, "sets">): string => (item.sets ? " (this time at most " + item.sets + " of each outcome)" : "");

/** What the end of a position brings now, by the reckoning of `unwind`, which then does it. A market that is settled pays by its answer, and that is another line. */
async function brings(client: PublicClient, s: MarketSnapshot, item: Pick<Item, "sets">): Promise<string[]> {
  if (s.path.levels[s.path.levels.length - 1].payouts) return [];
  try {
    const cap = item.sets === undefined ? undefined : setsOf(Number(item.sets));
    const fee = await feeOf(client, s.chainId, s.root.address), way = await wayOut(client, s.chainId, s, s.wallet!.held, { ...USUAL, cap, fee, prices: new Map(), mostCalls: MOST_CONFIRMATIONS });
    if (!way.sells.length && !way.sets) return ["Nothing now: " + (way.tooDear ? "the pools take it only for more than " + 100 * USUAL.maxSlippage + "% less than their price." : "nobody buys what the wallet holds.")];
    return [way.value === undefined ? "Nobody puts a price now on what comes back." : "About " + way.value.toFixed(2) + " " + s.root.symbol + (fee ? " after fees" : "") + ", at the prices of now."];
  } catch {
    return ["That could not be found out now."];
  }
}

/** What is about to happen, in the words of `plan` and `trade`, for whoever approves or declines it. `look`: for a new trade, what was found out about it. */
export async function inWords(item: Item, wallet: Address, look?: Look): Promise<string[]> {
  const { chainId, address, client } = await at(item), market = (name: string) => block("MARKET", [name, marketLink(chainId, address, item.futarchy ? "futarchy" : "market") + "   (" + CHAIN_SHORT[chainId] + ")"]);
  if (look?.kept) {
    const { kept } = look, price = (p: number | null | undefined) => (typeof p !== "number" ? "none" : item.futarchy ? fmtPrice(p) : fixed(p));
    return [
      ...market(kept.name),
      ...block("TRADE", [kept.title]),
      ...block("PAYS", kept.pays),
      // whoever is asked has given no numbers
      ...under(kept.lines, "COSTS", "MONEY", "NOTE", "WORTH", "GAINS", "LOSES").map((l) => l.replace(/\byour (numbers?)\b/g, "the agent's $1")),
      ...(giveNumbers(item.reasons, item.futarchy) ? [] : ["NOTE     No numbers came with this trade, so nobody has judged whether it is worth it."]),
      ...block("PRICE", ["Of outcome " + item.outcome + " now: " + price(kept.prices[item.outcome]) + ". When it was decided: " + price(item.prices?.[item.outcome]) + "."]),
      ...block("STATE", kept.state),
    ];
  }
  const s = await readSnapshot(client, chainId, address, { account: getAddress(wallet), leaving: true });
  if (item.kind !== "unwind") return [...market(s.name), ...block("TRADE", [item.route + " outcome " + item.outcome + ", size " + item.size]), ...block("NOT NOW", [(look?.why ?? "it was not looked at") + "."])];
  const holds = holdingLines(s);
  return [
    ...market(s.name),
    ...block("TRADE", ["Leave this " + (item.futarchy ? "proposal" : "market") + capped(item) + ": what the wallet holds there is sold or put together to complete sets again, whichever brings more, and becomes money."]),
    ...block("HOLDS", holds.length ? holds : ["nothing of this market any more"]),
    ...(holds.length && s.kind === "market" ? block("BRINGS", await brings(client, s, item)) : []),
    ...block("STATE", stateOf(s.state)),
  ];
}
