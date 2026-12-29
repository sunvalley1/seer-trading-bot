/**
 * A market in words, for whoever decides about money in it: a person, or the AI that trades. Every sentence has to be exact for the
 * kind of market it is said of, because the AI knows nothing else about it.
 *
 * What is easily said wrong, and is said here for each kind: a price is a chance only where one answer wins; where several can win,
 * where a number is asked or where a total is shared, it is an expected payout. Against the token of the market above it holds only
 * for the case that the condition comes true, against the root's money it has the chance of the whole path in it. In a proposal it
 * is what the asset costs in the world of one answer. And no price is ever scaled so that all add up to 1.
 */
import { formatUnits } from "viem";
import type { History } from "./activity.js";
import { CHAIN_SHORT, NATIVE_SYMBOL, type ChainId } from "./config.js";
import { getDex } from "./dex.js";
import { SAVINGS } from "./fund.js";
import { fmtAmount, fmtPrice, pctVs } from "./futarchy.js";
import { onlyIf, proposalWords, rangeOf, wordsOf } from "./kinds.js";
import { marketLink } from "./market-ref.js";
import type { SpotVenue } from "./money.js";
import { chancesFromPrices, findNone } from "./multi-select.js";
import { quoted } from "./names.js";
import { DUST, type Asked, type Standing } from "./path.js";
import type { Pool } from "./pools.js";
import { limits } from "./settings.js";
import { cents, tooFew, underLeast } from "./sizing.js";
import { whyNoNew, type Board, type Coin, type MarketSnapshot, type ProposalSnapshot, type Snapshot, type Wallet } from "./snapshot.js";

/** Everything that has to happen above this market for its tokens to pay anything, the nearest first. Each goes after "only if". */
export const conditionsOf = (s: Pick<Standing, "levels">): string[] => s.levels.slice(1).map((l, i) => onlyIf(s.levels[i], l.parentSlot!)).reverse();

/** Where a market hangs, in one line, the root first; undefined for one that hangs on nothing. */
export const pathLine = (s: Pick<Standing, "levels">): string | undefined => (s.levels.length < 2 ? undefined : s.levels.slice(1).map((l, i) => outcomeName(s.levels[i], l.parentSlot!) + " in " + quoted(s.levels[i].name)).join("  >  ") + "  >  this market");

/** The oracle's sentence for a list of markets: undefined where nobody has answered, which is so for most. */
export const answerLine = (s: { state: Pick<MarketSnapshot["state"], "oracle"> }): string | undefined => (/^Nobody /.test(s.state.oracle) ? undefined : s.state.oracle);

/** An outcome inside a sentence, by its slot, with at most `max` letters of its name. */
export const outcomeName = (m: Pick<Asked, "outcomes" | "type">, slot: number, max?: number): string => (slot === m.outcomes.length - 1 && !(m.type === "futarchy" && m.outcomes.length === 2) ? "Invalid" : quoted(m.outcomes[slot] ?? "?", max));
/** So much of a name has room in a table. */
const ROOM = 50;

const count = (x: bigint, decimals: number) => Number(formatUnits(x, decimals));
/** Four digits, and never 0 for something that is there. */
const say = (x: number): string => fmtAmount(x, 4);
export const fixed = (x: number): string => (x >= 0.001 ? x.toFixed(4) : x.toPrecision(2));
const last = <T>(list: readonly T[]): T => list[list.length - 1];

/** What the two slots of a number market are, whatever it calls them. */
const ENDS = ["DOWN", "UP"];

/** What a price on this board means. */
export function priceWords(s: MarketSnapshot, b: Board): string {
  const up = s.path.levels[s.path.levels.length - 2];
  const chance = s.type === "categorical", what = chance ? "the chance of the outcome" : s.type === "multi-scalar" ? "the share of the total that the outcome is expected to get" : "what a token of the outcome is expected to pay";
  const more = chance ? ": 0.30 stands for 30%." : s.type === "multi-select" ? ". It is not the chance to win: winners share what is paid, so the chance behind a price is higher." : ", not a chance.";
  if (!up) return "A price is " + what + more;
  const from = outcomeName(up, last(s.path.levels).parentSlot!) + " tokens of the market above";
  // a part of a prize, of a range or of a total above multiplies what is paid here: see onlyIf()
  const part = s.above.every((a) => a.type === "categorical") ? "" : "times the part of its result that it pays then, ";
  if (b.wholePath) return "These pools are against " + b.quote.symbol + " itself, so nothing has to be made before buying here, and a price has everything above in it: it is the chance that all of that comes true, " + part + "times " + what + " then. All prices together are about what " + from + " are worth, not 1.";
  return "These pools are against " + from + ", so a price holds only for the case that what this market depends on comes true. For that case it is " + what + more;
}
/** Against which money a market's pools are and what a price in them means: a sentence or two for each kind of pools that has money at its price. */
export const pricesIn = (s: MarketSnapshot): string[] => s.boards.filter((b) => b.best.some(Boolean)).map((b) => (s.above.length ? "" : "The pools are against " + b.quote.symbol + ". ") + priceWords(s, b));

/** What can be bought from a pool, and the money that is in it. */
function inPool(p: Pool, token: string, quote: string): string {
  if (p.tokenBalance === undefined || p.quoteBalance === undefined) return "not known";
  const tokens = count(p.tokenBalance, p.token.decimals);
  return (tokens < 1e-6 ? "nothing left to buy" : say(tokens) + " " + token) + ", " + say(count(p.quoteBalance, p.quote.decimals)) + " " + quote;
}
const exchange = (s: Snapshot, p: Pool) => (p.venue === "univ4" ? "Uniswap v4" : getDex(s.chainId).name);

/** Columns as wide as what stands in them; a row that is only a sentence after its first cells does not widen them. */
function columns(rows: Array<{ cells: string[]; rest?: string }>): string[] {
  const wide = Math.max(...rows.map((r) => r.cells.length)), widths = Array.from({ length: wide }, (_, i) => Math.max(...rows.map((r) => r.cells[i]?.length ?? 0)));
  return rows.map((r) => [...r.cells.map((c, i) => (i ? c.padEnd(widths[i]) : c.padStart(widths[i]))), r.rest ?? ""].join("  ").trimEnd());
}

/** Whoever takes all that a pool has drives its price to the end of its curve, such as 3.4e+38: that is no price that anybody has paid. */
const ofACurve = (price: number | undefined): price is number => price !== undefined && price > 1e-9 && price < 1e9;

/** One row per outcome that has a pool here, or per outcome at all: its price, for several winners the chance behind it, what is in its pool. */
function table(s: Snapshot, b: Board, all: boolean, o: { names: string[]; price: (x: number) => string; token: string; quote: string; extra?: { head: string; cell: (slot: number) => string } }): string[] {
  const rows: Array<{ cells: string[]; rest?: string }> = [{ cells: ["#", s.kind === "futarchy" ? "answer" : "outcome", "price", ...(o.extra ? [o.extra.head] : []), "in the pool", "fee", "exchange"] }], without: number[] = [];
  b.pools.forEach((list, i) => {
    const p = b.best[i];
    if (!list.length && !all) without.push(i);
    else if (!p) rows.push({ cells: [String(i), o.names[i], "-"], rest: !list.length ? "no pool" : "no money at its price any more" + (ofACurve(list[0].price) ? " (the last one was " + o.price(list[0].price) + ")" : "") });
    else {
      const others = list.filter((x) => x.live).length - 1;
      rows.push({ cells: [String(i), o.names[i], o.price(p.price!), ...(o.extra ? [o.extra.cell(i)] : []), inPool(p, o.token, o.quote), Number((100 * p.fee).toFixed(3)) + "%", exchange(s, p) + (others ? ", and " + others + " more pool" + (others > 1 ? "s" : "") : "")] });
    }
  });
  return [...columns(rows), ...(without.length ? ["The other " + (without.length === 1 ? "one has" : without.length + " have") + " no pool here."] : [])];
}

/** The number that the prices of a number market stand for, by the price of UP and by that of DOWN. Empty where no pool says it. */
export function numberBehind(s: Pick<MarketSnapshot, "type" | "path">, b: Board): Array<{ by: "UP" | "DOWN"; part: number; text: string }> {
  const [low, high] = rangeOf(last(s.path.levels)).map(Number), [down, up] = b.prices;
  if (s.type !== "scalar" || b.wholePath || !(high > low)) return [];
  return ([["UP", up], ["DOWN", down === undefined ? undefined : 1 - down]] as const).flatMap(([by, part]) => (part === undefined ? [] : [{ by, part, text: say(low + part * (high - low)) }])); // prettier-ignore
}

/** The prices of an ordinary market on one board, with what they say together. */
function board(s: MarketSnapshot, b: Board, all: boolean): string[] {
  const several = s.type === "multi-select" && !b.wholePath, chances = several ? chancesFromPrices(b.prices, { none: findNone(s.outcomes) }) : undefined;
  const names = s.outcomes.map((o, i) => outcomeName(s, i, ROOM) + (s.type === "scalar" && i < 2 && o.trim().toUpperCase() !== ENDS[i] ? " (" + ENDS[i] + ")" : ""));
  const lines = table(s, b, all, { names, price: fixed, token: "tokens", quote: b.wholePath || !s.above.length ? b.quote.symbol : "of those above", ...(chances ? { extra: { head: "chance", cell: (i: number) => (chances[i] === undefined ? "" : (100 * chances[i]!).toFixed(1) + "%") } } : {}) });
  const priced = b.prices.filter((x): x is number => x !== undefined), sum = priced.reduce((a, x) => a + x, 0), invalid = last(b.prices);
  const why = b.wholePath || priced.length < s.outcomes.length - 1 || Math.abs(sum - 1) < 0.02 ? "" : sum < 1 && invalid === undefined
    ? " One of every outcome pays exactly 1 together, so either Invalid is worth the missing " + fixed(1 - sum) + ", or these prices are out of line with each other."
    : " One of every outcome is made from exactly 1 and pays exactly 1 together, so these prices are out of line with each other.";
  if (chances) lines.push("chance: how likely the outcome is one of the right answers, worked out from all prices together.");
  if (priced.length > 1) lines.push("All prices together: " + sum.toFixed(4) + "." + why);
  if (priced.some((x) => x > 1)) lines.push("A price over 1 is more than such a token can ever pay.");
  if (several && priced.length && !chances) lines.push('The prices of this market do not say how likely each outcome is, because nothing shows the price of "none of these".');
  const says = numberBehind(s, b);
  if (says.length) lines.push("The number these prices stand for: about " + (says[0].text === says[1]?.text ? says[0].text : says.map((x) => x.text + " by the price of " + x.by).join(", about ")) + ".");
  return lines;
}

/** What the wallet holds of the market and of everything above it, the market first. */
export function holdingLines(s: Snapshot): string[] {
  if (!s.wallet) return [];
  const { held } = s.wallet, where = (up: number) => (up === 0 ? "" : up === 1 ? "in the market above: " : "in the market " + up + " levels up: ");
  const some = (token: `0x${string}`, decimals: number, name: string) => (held(token) > (decimals === 18 ? DUST : 0n) ? [say(count(held(token), decimals)) + " " + name] : []);
  const levels = s.kind === "market"
    ? s.path.levels.map((l) => l.tokens.flatMap((t, i) => some(t, s.root.decimals, outcomeName(l, i) + " (outcome " + i + ")")))
    : s.levels.map((l, k) => l.assetTokens.flatMap((_, i) => {
        const name = "if " + (k === s.levels.length - 1 ? s.slotNames[i] === "Invalid" ? "Invalid" : quoted(s.slotNames[i]) : outcomeName(s.path.levels[k], i)) + " wins";
        return [...some(l.assetTokens[i], s.asset.decimals, s.asset.symbol + " " + name), ...some(l.moneyTokens[i], s.money.decimals, s.money.symbol + " " + name)];
      }));
  return levels.reverse().flatMap((has, up) => (has.length ? [where(up) + has.join(", ")] : []));
}

const block = (head: string, lines: readonly string[]): string[] => lines.map((l, i) => (i ? "" : head).padEnd(9) + l);

/** What a market that hangs on others is bought with, and what happens when its condition does not come true. */
function about(s: MarketSnapshot): string[] {
  const above = outcomeName(s.path.levels[s.path.levels.length - 2], last(s.path.levels).parentSlot!), more = s.path.levels.length > 2;
  return [
    "Otherwise its tokens pay nothing." + (s.boards[0].pools.some((l) => l.length) ? " To buy them for " + above + " tokens, the bot makes a full set of " + (more ? "each market above" : "the market above") + " from " + s.root.symbol + ", and the rest of " + (more ? "those sets" : "that set") + " stays in the wallet and pays its own part." : ""),
    s.unit.now === undefined ? "The pools above do not say what a token of " + above + " is worth." : "A token of " + above + " is worth about " + say(s.unit.now) + " " + s.root.symbol + " now.",
  ];
}

/** What a token of the market pays, and only if what. */
export function paysLines(s: MarketSnapshot): string[] {
  const conditions = conditionsOf(s.path), me = last(s.path.levels), paidIn = conditions.length ? outcomeName(s.path.levels[s.path.levels.length - 2], me.parentSlot!) + " tokens of the market above" : s.root.symbol;
  return [...block("PAYS", [wordsOf(me).pays + ". Paid in " + paidIn + "."]), ...(conditions.length ? block("ONLY IF", [...conditions.map((c, i) => (i ? "and only if " : "") + c), ...about(s)]) : [])];
}
function describeMarket(s: MarketSnapshot): string[] {
  const has = s.boards.filter((b) => b.pools.some((l) => l.length));
  return [
    ...paysLines(s),
    ...(has.length ? has.flatMap((b, i) => ["", ...block("PRICES", [priceWords(s, b)]), ...board(s, b, !i).map((l) => "  " + l)]) : ["", ...block("PRICES", ["No outcome has a pool: " + s.outcomes.map((_, i) => i + " " + outcomeName(s, i)).join(", ") + "."])]),
  ];
}

/** The asset's plain price, without any condition, and where it is from. */
export interface Spot {
  venues: SpotVenue[];
  reference?: SpotVenue;
}

function describeProposal(s: ProposalSnapshot, spot?: Spot): string[] {
  const asset = s.asset.symbol, money = s.money.symbol, [b] = s.boards, plain = spot?.reference?.price, conditions = conditionsOf(s.path);
  const priced = b.prices.filter((x): x is number => x !== undefined), over = plain === undefined ? 0 : priced.filter((x) => x > plain).length;
  return [
    ...block("PAYS", [
      proposalWords(s).pays + ".",
      "Buying at an answer: " + money + " is paid, and " + asset + " is what you have if that answer wins. If another one wins, the " + money + " comes back in full. Selling is the reverse and needs " + asset + ".",
      s.hasInvalidSlot ? "If the oracle's answer is Invalid, everybody gets back what they put in." : "If the oracle's answer is Invalid, that counts as No.",
      asset + " is " + s.asset.address + ", " + money + " is " + s.money.address + ".",
    ]),
    ...(conditions.length ? block("ONLY IF", [...conditions.map((c, i) => (i ? "and only if " : "") + c), "Otherwise everything that was put in here comes back."]) : []),
    "",
    ...block("PRICES", ["A price is what one " + asset + " costs in " + money + " in the case that this answer wins." + (plain !== undefined ? " Without any condition one costs about " + fmtPrice(plain) + " " + money + " now (" + spot!.reference!.name + ")." : spot ? " Nothing says reliably what one costs without any condition." : "")]),
    ...table(s, b, true, { names: s.answers.map((_, i) => quoted(s.slotNames[i], ROOM)), price: (x) => fmtPrice(x), token: asset, quote: money, ...(plain === undefined ? {} : { extra: { head: "against that", cell: (i: number) => pctVs(b.prices[i], plain) } }) }).map((l) => "  " + l),
    ...(priced.length === s.answers.length && plain !== undefined && (over === priced.length || !over) ? ["  Every price is " + (over ? "above" : "below") + " the plain one, although that should lie between them: at least one of these pools is out of date."] : []),
  ];
}

/** What a wallet has of the money that a market is traded in, and for fees; those are left out where `native` was not read. With `usd`, what one of each money is worth, it stands there in dollars, too. */
export function purseLines(chainId: ChainId, { native, held, coin }: Pick<Wallet, "held" | "coin"> & { native?: bigint }, money: ReadonlyArray<Pick<Coin, "address" | "symbol" | "decimals">>, digits = 4, usd: ReadonlyArray<number | undefined> = []): string[] {
  // what a person sent counts as what a script makes of it before a trade; on Gnosis it is the coin that pays the fees, too
  const own = NATIVE_SYMBOL[chainId], fees = native === undefined ? undefined : native - (coin?.symbol === own ? coin.amount : 0n), amount = (x: bigint, decimals: number, symbol: string) => fmtAmount(count(x, decimals), digits) + " " + symbol;
  return [
    [...money.map((c, i) => amount(held(c.address), c.decimals, c.symbol) + (usd[i] && held(c.address) ? " ($" + (count(held(c.address), c.decimals) * usd[i]).toFixed(2) + ")" : "")), ...(fees === undefined ? [] : [amount(fees, 18, own) + " for fees"])].join(", "),
    ...(coin ? ["of that, " + amount(coin.brings, 18, SAVINGS[chainId].symbol) + " are still " + amount(coin.amount, coin.decimals, coin.symbol) + ": a script changes them right before a trade needs them"] : []),
  ];
}

/** Why no trade at all fits into the pools of a market that takes new positions; undefined when one does. `most`: the dollars that one trade can put in, from mostInOne(). */
export function tooSmall(most: number): string | undefined {
  const least = limits().minTrade;
  return underLeast(most, least) ? "Its pools are too small now: at most " + (most >= 0.01 ? cents(most) : "a cent") + " can go into one trade, and " + tooFew(least) : undefined;
}

/**
 * Everything about a market that a decision needs. `unattended`: nobody looks at a trade before it is sent. `spot`: for a proposal, see
 * readSpot(). `most`: see tooSmall(); without it nobody has measured the pools, and then nothing is said of what fits into them.
 */
export function describe(s: Snapshot, { unattended = false, spot, most }: { unattended?: boolean; spot?: Spot; most?: number } = {}): string {
  const closed = whyNoNew(s, unattended), why = closed ?? (most === undefined ? undefined : tooSmall(most)), notes = s.state.notes.filter((n) => n.text !== s.state.oracle && !closed?.includes(n.text)).map((n) => n.text);
  const [pays, prices] = splitAt(s.kind === "market" ? describeMarket(s) : describeProposal(s, spot)), holds = holdingLines(s);
  return [
    ...block("MARKET", [s.name, marketLink(s.chainId, s.market, s.kind) + "   (" + CHAIN_SHORT[s.chainId] + ")"]),
    ...pays,
    ...block("STATE", [s.state.oracle, ...notes].filter(Boolean)),
    ...prices,
    ...(s.wallet ? ["", ...block("WALLET", [...purseLines(s.chainId, s.wallet, s.kind === "market" ? [s.root] : [s.money, s.asset]), ...(holds.length ? holds.map((l) => "holds " + l) : ["holds nothing of this market" + (s.path.levels.length > 1 ? " or of what is above it" : "")])])] : []),
    "",
    ...block("NEW", [why ? "No new position can be opened here. " + why : most === undefined ? "New positions are allowed here. How large one can be depends on the pools." : "A position can be opened here."]),
  ].join("\n");
}

/** By which rules an answer becomes final, for whoever has to judge whether the standing one holds. */
export function oracleTerms(s: Snapshot): string[] {
  const { questions } = last(s.path.levels), [q] = questions;
  // 3.5 days as a rule, and one minute on Seer's test site
  const [n, unit] = q.timeout >= 86_400 ? [q.timeout / 86_400, "day"] : q.timeout >= 3600 ? [q.timeout / 3600, "hour"] : [q.timeout / 60, "minute"];
  return block("ORACLE", [
    "Reality.eth, question " + q.id + (questions.length > 1 ? " and " + (questions.length - 1) + " more, one for each outcome" : "") + ".",
    "The first answer needs a bond of at least " + say(count(q.minBond, 18)) + " " + NATIVE_SYMBOL[s.chainId] + ". Anybody can give another answer for at least twice the last bond, and one that nobody answers for " + say(n) + " " + unit + (n === 1 ? "" : "s") + " is final.",
  ]);
}

/** Who has traded in a market's pools and how much: whether a price is anybody's opinion but that of whoever made the pool. `h` is the history of poolsIn(s). */
export function tradedLines(s: Snapshot, h: History): string[] {
  const swaps = h.perPool.reduce((n, a) => n + a.swaps, 0), wallets = new Set(h.perPool.flatMap((a) => [...a.traders])).size, from = "   (" + h.source + ")";
  if (!swaps) return block("TRADED", ["Nobody has traded here yet: every price is the one its maker chose, and says no more than that." + from]);
  const hours = h.lastSwapAt === undefined ? undefined : (Date.now() / 1000 - h.lastSwapAt) / 3600, price = (x: number | undefined) => (x === undefined ? "?" : s.kind === "futarchy" ? fmtPrice(x) : fixed(x));
  let k = 0;
  const money = (b: Board) => (s.kind === "futarchy" || b.wholePath || !s.above.length ? b.quote.symbol : "tokens of the market above");
  const rows = s.boards.flatMap((b) => b.pools.flatMap((list, i) => list.map((p) => {
    const a = h.perPool[k++], name = s.kind === "futarchy" ? quoted(s.slotNames[i], 44) : outcomeName(s, i, 44);
    return { cells: [String(i), name, price(a.seedPrice), p.live ? price(p.price) : "-", String(a.swaps), a.buys + " / " + a.sells, say(count(a.volume, p.quote.decimals)) + " " + money(b), String(a.traders.size)] };
  })));
  return [
    ...block("TRADED", [swaps + (swaps === 1 ? " swap by " : " swaps by ") + wallets + (wallets === 1 ? " wallet" : " wallets") + (hours === undefined ? "" : ", the last one " + (hours < 48 ? hours.toFixed(1) + " hours" : Math.round(hours / 24) + " days") + " ago") + from]),
    ...columns([{ cells: ["#", s.kind === "futarchy" ? "answer" : "outcome", "at first", "now", "swaps", "bought / sold", "money moved", "wallets"] }, ...rows]).map((l) => "  " + l),
  ];
}

/** What a market is, and what it costs: where it stands belongs between the two. */
const splitAt = (lines: string[]): [string[], string[]] => [lines.slice(0, lines.indexOf("")), lines.slice(lines.indexOf(""))];
