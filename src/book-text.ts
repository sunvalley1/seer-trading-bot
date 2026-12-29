/** A position in words: what is held in a market, and what it would bring if it were closed now. The numbers are from book.ts. */
import { formatUnits } from "viem";
import type { Position, Row } from "./book.js";
import { answerLine, conditionsOf, outcomeName, pathLine } from "./describe.js";
import { madeFrom } from "./estimate.js";
import { fmtAmount } from "./futarchy.js";
import { marketLink } from "./market-ref.js";
import type { Coin } from "./snapshot.js";
import { count, list } from "./words.js";

export const amount = (x: bigint, c: Pick<Coin, "decimals">, digits = 6): string => fmtAmount(Number(formatUnits(x, c.decimals)), digits);
const tokens = (x: bigint, c: Pick<Coin, "decimals">, digits?: number) => { const n = amount(x, c, digits); return n + (n === "1" ? " token" : " tokens"); }; // prettier-ignore
const me = ({ s }: Position) => s.path.levels[s.path.levels.length - 1];
/** The market's own money by a name that says what it is: the token of a market above has a symbol that nobody knows. */
const coinName = ({ s }: Position, c: Coin): string => (c.address === s.own.address ? madeFrom(s) : c.symbol);
/** what can never pay again: it is said once, not outcome by outcome */
const lost = (p: Position, r: Row) => !r.brings && (!!me(p).payouts || p.s.path.dead !== undefined) && r.rest > 0n;
/** There is nothing to decide about these, and a wallet collects many of them. */
export const isOver = (p: Position): boolean => !p.ofOwn && !p.ofRoot && !p.stuck;

const boardOf = ({ s }: Position, r: Row) => s.boards.find((b) => b.quote.address === r.into.address);
const poolPrice = (p: Position, r: Row): number | undefined => boardOf(p, r)?.prices[r.slot];
/** npm run unwind sells down to so far below a pool's price, unless --max-slippage says otherwise. */
const UNWIND_STOPS = 0.15;
/** Whether selling all of it takes the price, less the pool's fee, further down than that. In a pool the mean of a sale lies half-way there: its square is the first price times the last. */
const tooDeep = (p: Position, r: Row): boolean => {
  const at = poolPrice(p, r), fee = boardOf(p, r)?.best[r.slot]?.fee ?? 0;
  return !me(p).payouts && r.brings > 0n && at !== undefined && (Number(r.brings) / Number(r.goes) / at) ** 2 / (1 - fee) < 1 - UNWIND_STOPS;
};
/** Whether everything that is missing for complete sets has a price. Buying it back can bring more than selling the rest does, and only unwind works that out. */
const canComplete = (p: Position): boolean => {
  const over = p.rows.filter((r) => r.rest).map((r) => r.slot);
  return over.length > 0 && !me(p).payouts && p.s.path.dead === undefined && me(p).tokens.every((_, slot) => over.includes(slot) || p.s.boards.some((b) => b.prices[slot] !== undefined));
};

const head = ({ s }: Position) => ["MARKET   " + s.name, "         " + marketLink(s.chainId, s.market, "market")];
const same = ({ twins }: Position) => (twins.length ? ["         The same tokens also belong to " + list(twins) + ": it is one position, counted here once."] : []);
const brings = (p: Position, digits?: number): string => {
  const { s, ofOwn, ofRoot, stuck } = p;
  return (list([ofOwn ? amount(ofOwn, s.own, digits) + " " + coinName(p, s.own) : "", ofRoot ? amount(ofRoot, s.root, digits) + " " + s.root.symbol : ""].filter(Boolean)) || "nothing") + (stuck ? ". " + tokens(stuck, s.root, digits) + " that nobody buys now " + (amount(stuck, s.root, digits) === "1" ? "is" : "are") + " left over" : "") + (p.rows.some((r) => tooDeep(p, r)) ? ". To sell all of that a price has to fall by more than 15%, and there npm run unwind stops unless --max-slippage says otherwise" : "") + (canComplete(p) ? ". Buying back what is missing for complete sets can bring more: npm run unwind does that where it pays, and with --dry-run it says how much" : "");
};
const redeem = (p: Position) => (me(p).payouts && !isOver(p) ? ["         It is settled: npm run redeem -- " + p.s.market + " --chain " + p.s.chainId] : []);

/** More rows than this that say the same are one row. */
const ALIKE = 3;

/** All there is to say. `all`: also of the outcomes that can never pay again. */
export function inFull(p: Position, all = false): string[] {
  const { s, rows, sets } = p, wide = 12;
  const line = (r: Row) => {
    const at = poolPrice(p, r), each = Number(r.brings) / Number(r.goes), coin = coinName(p, r.into);
    const gets = me(p).payouts ? "pay " + amount(r.brings, r.into) + " " + coin : "sell for " + amount(r.brings, r.into) + " " + coin + ", " + fmtAmount(each, 4) + " each" + (at === undefined ? "" : " (the pool's price is " + fmtAmount(at, 4) + ")");
    const some = (r.goes && r.goes < r.rest ? amount(r.goes, s.root) + " of " : "") + amount(r.rest, s.root) + " ";
    const text = !r.rest ? "all in complete sets" : r.brings ? some + gets + (r.why ? "; the rest: " + r.why : "") : some + "bring nothing" + (r.why ? ", because " + r.why : "");
    return "  " + amount(r.held, s.root).padStart(wide) + "  " + (r.fromBelow ? amount(r.fromBelow, s.root) : "").padStart(wide) + "  " + r.slot + " " + outcomeName(s, r.slot) + ": " + text;
  };
  const gone = all ? [] : rows.filter((r) => lost(p, r)), blank = "  " + "".padStart(2 * wide + 2) + "  ";
  // Where complete sets go back, a speck of every outcome without a pool can stay: in a market with a hundred of them that is one line, too.
  const says = (r: Row) => (!r.rest ? "all in complete sets" : amount(r.rest, s.root) + " of each bring nothing" + (r.why ? ", because " + r.why.replace(/^it has/, "they have").replace(/^its pool is/, "their pools are") : ""));
  const alike = new Map<string, Row[]>();
  for (const r of all ? [] : rows.filter((r) => !gone.includes(r) && !(r.rest && r.brings))) alike.set(says(r), [...(alike.get(says(r)) ?? []), r]);
  const folded = [...alike].filter(([, l]) => l.length > ALIKE), own = rows.filter((r) => !gone.includes(r) && !folded.some(([, l]) => l.includes(r)));
  return [
    ...head(p),
    ...conditionsOf(s.path).map((c, i) => (i ? "         and only if " : "ONLY IF  ") + c),
    ...same(p),
    ...(s.state.oracle ? ["         " + s.state.oracle] : []),
    "  " + "tokens".padStart(wide) + "  " + "from below".padStart(wide) + "  outcome",
    ...own.map(line),
    ...folded.map(([text, l], i) => blank + count(l.length, own.length || i ? "more outcome" : "outcome") + ": " + text),
    ...(gone.length ? [blank + (gone.length === 1 ? gone[0].slot + " " + outcomeName(s, gone[0].slot) : count(gone.length, "outcome")) + ": worth nothing" + (gone[0].why ? ", because " + (gone.length === 1 ? gone[0].why : gone[0].why.replace("pays it nothing", "pays them nothing")) : "")] : []),
    ...(sets ? ["  " + amount(sets, s.root) + " complete sets go back into " + amount(sets, s.own) + " " + coinName(p, s.own)] : []),
    "  CLOSED NOW it brings " + brings(p),
    ...redeem(p),
  ];
}

/** So many outcomes are named in a short form, those with the most first. */
const NAMED = 5;

/** The same in a few lines, for a wallet with many positions: what is held beyond complete sets, and what closing all of it brings. */
export function inShort(p: Position): string[] {
  const { s, rows, sets } = p, path = pathLine(s.path), open = rows.filter((r) => r.rest && !lost(p, r)).sort((a, b) => (b.brings === a.brings ? (b.rest > a.rest ? 1 : -1) : b.brings > a.brings ? 1 : -1));
  const more = open.slice(NAMED), others = more.reduce((sum, r) => sum + r.rest, 0n);
  const has = [
    ...open.slice(0, NAMED).map((r) => amount(r.rest, s.root, 4) + " " + outcomeName(s, r.slot, 60) + (r.brings && !me(p).payouts ? " (" + fmtAmount(Number(r.brings) / Number(r.goes), 4) + " each" + (r.goes < r.rest ? " for " + amount(r.goes, s.root, 4) + " of them" : "") + ")" : "")),
    ...(more.length ? [tokens(others, s.root, 4) + " of " + count(more.length, "more outcome")] : []),
    ...(sets ? [amount(sets, s.root, 4) + " complete sets"] : []),
  ];
  return [
    ...head(p),
    ...(path ? ["ONLY IF  " + path.replace(/ {2}> {2}this market$/, "")] : []),
    ...same(p),
    ...(answerLine(s) ? ["         " + answerLine(s)] : []),
    "HOLDS    " + (list(has) || "nothing that can still pay") + (rows.some((r) => r.fromBelow) ? ", with what comes back from below" : ""),
    "         Closed now it brings " + brings(p, 4),
    ...redeem(p),
  ];
}
