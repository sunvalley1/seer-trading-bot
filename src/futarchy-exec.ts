/**
 * The money commands for a futarchy proposal: trade-run.ts, unwind.ts and redeem.ts hand a proposal over to these.
 *
 *   npm run trade  -- <proposal> --chain 100 --outcome <answer> --route buy|sell --size <amount> [--own ... --price ...] [--allow-add] --dry-run | --yes
 *       buy : --size is the money to spend at that answer. What the wallet lacks of it for that answer is split from the money itself
 *             (made from the chain's own coin where the money is that coin wrapped), and then it is swapped for the asset.
 *       sell: --size is the asset to sell at that answer, the same way round.
 *   npm run unwind -- <proposal> --chain 100 --expect-account 0x.. [--sell-only | --merge-only] [--no-join] --dry-run | --yes
 *       swaps back what was bought or sold in each case, and puts all complete sets together again, with --no-join only those of this
 *       proposal and not those of the one above. What cannot be completed stays, and pays if its answer wins.
 *   npm run redeem -- <proposal> --chain 100 --dry-run | --yes
 *       once the answer is final: records it if nobody has (anybody may), and cashes in what won.
 *
 * The rules of every money command hold here, too: nothing is sent without --yes, the wallet has to be the expected one, the whole
 * sequence is run against the chain as it is now before anything is sent, no swap goes out without a least amount from a fresh quote,
 * and what is done next is counted by what the receipts say, never by the plan. A trade ends like one in an ordinary market: with 0
 * when it is done, 2 for a wrong command, 3 when it was refused and nothing was sent, 7 when it stopped half-way.
 */
import { formatUnits, getAddress, isAddressEqual, parseUnits, zeroAddress, type Address, type PublicClient } from "viem";
import { unpriced } from "./allowance.js";
import { shareArg, walletArg, type Args } from "./args.js";
import { CHAIN_SHORT, NATIVE_SYMBOL, type ChainId } from "./config.js";
import { holdingLines, purseLines } from "./describe.js";
import { getDex } from "./dex.js";
import { again, sizeText, type Left } from "./entry.js";
import { say } from "./entry-text.js";
import { limitsFrom, outcomeArg, toleranceFrom } from "./estimate.js";
import { checkLines, signerFor, Stop, tried, Work, type Step, type Take } from "./exits.js";
import { answersOf, caseCost, caseFill, caseMoney, casePays, caseTakes, caseTitle, caseVerdict, judgeCase, nameOf, readCases, saysSomething, type CaseTakes, type CaseTrade } from "./futarchy-bet.js";
import { beyondSets, caseTrade, notHere, purseOf } from "./futarchy-plan.js";
import { fmtPrice, futarchyBalances, futarchyProposalAbi, futarchyRouterAbi, futarchySnapshot, futarchyUrl, payingSlot, readSpot, sourceToken, swapAt, wethAbi, type FutarchySnapshot } from "./futarchy.js";
import { asRecorded } from "./market-state.js";
import { quoted } from "./names.js";
import { goOn } from "./next-command.js";
import { inDollars, once, short, sizeMeant, stateOf, typed, under, type Kept, type Weighing } from "./one-trade.js";
import type { Held } from "./path.js";
import { usdPerUnit } from "./money.js";
import { feesLine } from "./network-fee.js";
import { quoteAll, swapFor, WHY, type Quote, type Side } from "./pools.js";
import { enter, gasAlone, HALF_DONE, halfDone, lookTwice, refused, rightMarket } from "./send-trade.js";
import { botMode } from "./settings.js";
import { stopReason, type PlannedCall } from "./simulate.js";
import { dust, type Fill, type SizingLimits } from "./sizing.js";
import { whyNoNew, type Coin, type Wallet } from "./snapshot.js";
import { gasCost } from "./tx.js";
import { tidy } from "./view.js";
import { count, list } from "./words.js";

const key = (a: Address) => a.toLowerCase();
const least = (xs: readonly bigint[]): bigint => xs.reduce((a, x) => (x < a ? x : a));
const most = (xs: readonly bigint[]): bigint => xs.reduce((a, x) => (x > a ? x : a));
/** What the futarchy router takes of a token. */
const routed = (s: FutarchySnapshot, token: Address, amount: bigint, what: string): Take => ({ token, amount, spender: s.router, what: what + " -> futarchy router" });

/** A swap in the pool of answer `i`, as it was quoted. */
function swapStep(s: FutarchySnapshot, i: number, label: string, q: Quote, account: Address, tolerance: number): Step & { atLeast: bigint } {
  const { approve, atLeast, ...call } = swapFor(s.chainId, q, account, tolerance), venue = q.order.pool.venue === "univ4" ? "Uniswap v4" : getDex(s.chainId).name;
  return { ...call, label, atLeast, takes: [{ ...approve, what: (q.order.side === "buy" ? s.moneySymbols : s.assetSymbols)[i] + " -> " + venue + " router" }] };
}
/** What has to be made before a trade: the money from the chain's own coin, and complete sets from the root down. */
function splitSteps(s: FutarchySnapshot, t: CaseTakes): Step[] {
  const { coin } = t, last = s.levels.length - 1, amount = (x: bigint) => say(x, coin.decimals) + " " + coin.symbol;
  return [
    ...(t.wrap ? [{ label: "turn " + say(t.wrap, coin.decimals) + " " + NATIVE_SYMBOL[s.chainId] + " into " + coin.symbol, address: coin.address, abi: wethAbi, functionName: "deposit", args: [], value: t.wrap, takes: [] }] : []),
    // the router's second argument is the plain coin on every level, also where it takes a token of the proposal above
    ...t.splits.map(({ level, token, amount: x }): Step => ({ label: "split " + amount(x) + (level ? " tokens of the proposal above" : "") + " into one token for each of " + s.levels[level].moneyTokens.length + " ways" + (level < last ? " that the proposal above can end" : ""), address: s.router, abi: futarchyRouterAbi, functionName: "splitPosition", args: [s.levels[level].proposal, coin.address, x], takes: [routed(s, token, x, coin.symbol + (level ? " of the proposal above" : ""))] })),
  ];
}

/** `native` is left out after a trade that broke off: it was read before that, and wrapping it and the fees have changed it since. */
const wallet = (s: FutarchySnapshot, w: Pick<Wallet, "held" | "coin"> & { native?: bigint }): string[] => {
  const holds = holdingLines({ ...s, wallet: { account: zeroAddress, native: 0n, held: w.held } }); // neither whose it is nor the coin for fees is in these lines
  return [...purseLines(s.chainId, w, [s.money, s.asset]), ...holds.map((l) => "holds " + l)];
};
const block = (head: string, lines: readonly string[]) => lines.forEach((l, i) => console.log((i ? "" : head).padEnd(9) + l));
function header(s: FutarchySnapshot): void {
  console.log("PROPOSAL " + quoted(s.name, 300).slice(1, -1));
  console.log("         " + futarchyUrl(s.proposal) + "   (" + CHAIN_SHORT[s.chainId] + ")");
}

// ---------------------------------------------------------------- trade

/** Which answer and which way somebody means. Throws a Stop with the reason when it does not fit the proposal, or when nobody may trade there now. */
function caseMeant(s: FutarchySnapshot, args: Args, unattended: boolean): { i: number; side: Side; coin: Coin; got: Coin; plain: string; size: bigint } {
  const { asset: A, money: M } = s, { route } = args;
  if (route !== "buy" && route !== "sell") throw new Stop("This is a futarchy proposal: it takes --route buy (--size " + M.symbol + " is paid for " + A.symbol + ") or --route sell (--size " + A.symbol + " is sold for " + M.symbol + ").\nNothing was sent.", 2);
  const i = typed(() => outcomeArg(String(args.outcome), [...s.answers, "Invalid"])), [coin, got] = route === "buy" ? [M, A] : [A, M];
  if (i === s.answers.length) throw new Stop("Nothing trades Invalid here, because everything comes back then. The answers are " + answersOf(s) + ".\nNothing was sent.", 2);
  const no = whyNoNew(s, unattended);
  if (no) throw refused(no, "");
  return { i, side: route, coin, got, ...sizeMeant(args, coin) };
}
/** What of these options is not for a proposal ends the command. */
function foreign(args: Args): void {
  const odd = notHere(args) ?? (args["use-held"] ? "--use-held is for ordinary markets, and this is a futarchy proposal: leave it out." : undefined);
  if (odd) throw new Stop(odd + "\nNothing was sent.", 2);
}

interface Weighed {
  t: CaseTakes;
  q: Quote;
  purse: Awaited<ReturnType<typeof purseOf>>;
  limits: SizingLimits;
  fill: Fill;
  /** all that goes into it, in money, also what is there for this answer already */
  puts: number;
  /** what judgeCase() counts with; only when numbers came with it */
  trade?: CaseTrade;
}
/**
 * Of a fill that is so much better than the pool's price, one of the two is wrong or old. A coin without a price in dollars counts for the
 * limits as what the pools of the proposal pay for it and 5% (purseOf), so a price that is too low by more than that would make them wide.
 */
const BETTER_THAN_PRICE = 0.05;
/** weigh() for a proposal: all that can be said about a trade before its transactions are tried. Ends in a Stop with the reason when it is not to be made. */
async function weighCase(client: PublicClient, s: FutarchySnapshot, { i, side, coin, got, size }: ReturnType<typeof caseMeant>, args: Args, unattended: boolean, o: Weighing): Promise<Weighed> {
  const { asset: A, money: M, chainId } = s, buy = side === "buy", pool = s.pools[i], price = s.boards[0].prices[i], units = (x: bigint, c = coin) => Number(formatUnits(x, c.decimals)), print = o.say ?? (() => {}), lines = (head: string, all: readonly string[]) => all.forEach((l, k) => print((k ? "" : head).padEnd(9) + l));
  if (!pool || price === undefined) throw refused(nameOf(s, i) + " (outcome " + i + ") has no pool with money at its price, so nothing can be traded there.", "");
  // The same command typed twice makes the trade twice, and the second time at a worse price, because the first one has moved the pool, which may have nothing left for it.
  const adds = beyondSets(s, i, side);
  if (adds > 10n ** BigInt(Math.max(0, got.decimals - 6)) && !args["allow-add"]) throw refused("ALREADY HOLDING " + say(adds, got.decimals) + " " + got.symbol + " for the case that " + nameOf(s, i) + " wins, from such a trade. This would add to that. If the command was only repeated, it is done already.", "To add on purpose: --allow-add");
  const [spots, [q]] = await Promise.all([readSpot(client, chainId, A, M).catch(() => undefined), quoteAll(client, chainId, [swapAt(s, i, side, { amountIn: size })])]), spot = spots?.reference?.price, purse = await purseOf(client, s, args, unattended, spot, side);
  if (!q.fills) throw refused("The pool gives no quote for this size: " + WHY[q.why ?? "size"] + ".", "Try a smaller --size.");
  const has = s.wallet ?? { held: (): bigint => 0n, native: 0n }, t = caseTakes(s, side, i, size, { native: has.native, held: (token) => has.held(token) + (o.later?.more(token) ?? 0n) }), own = buy ? purse.money : purse.asset!, given = again(limitsFrom(args, 1, unattended)), limits = o.anySize ? { ...given, minTradeUsd: 0 } : given;
  const inMoney = buy ? 1 : (spot ?? price), puts = units(size) * inMoney, fill: Fill = { size: units(size), bought: units(q.amountOut, got), spends: units(t.plain) * inMoney }, cost = caseFill({ side, price, fee: pool.fee }, fill);
  print("");
  print(caseCost(s, side, cost, price, pool.fee, spot));
  if (cost.slippage > limits.maxSlippage) throw refused("the fill is " + (100 * cost.slippage).toFixed(1) + "% worse than the pool's price, over the " + tidy(100 * limits.maxSlippage) + "% cap (--max-slippage " + limits.maxSlippage + ").", "Try a smaller --size, or npm run plan for one that fits.");
  if (cost.slippage < -BETTER_THAN_PRICE) throw refused("the fill is " + (-100 * cost.slippage).toFixed(1) + "% better than the pool's price allows, so one of the two is wrong or old.", "Try again in a few minutes.");
  lines("MONEY", caseMoney(s, side, i, size, t, own.limitUsd));
  lines("NOTE", [...purse.money.notes, ...(purse.asset?.notes ?? [])]);
  if (t.missing && !o.later) throw short(refused("This takes " + say(t.plain, coin.decimals) + " " + coin.symbol + ", and the wallet is " + say(t.missing, coin.decimals) + " short of that.", "Send it more, or take a smaller --size."));

  // ---- whether it is worth it, by the numbers that came with it
  const { usd } = purse.money;
  if (!saysSomething(args)) {
    const small = usd === undefined ? undefined : dust(puts * usd, limits.minTradeUsd);
    if (small) throw refused(small, "");
    return { t, q, purse, limits, fill, puts };
  }
  const c = typed(() => readCases(s, args, spot));
  if (c.own[i] === undefined || c.chance[i] === undefined) throw new Stop("Your numbers say nothing about outcome " + i + ": give its chance (--own) and what one " + A.symbol + " is worth then (--price).\nNothing was sent.", 2);
  const lacks = unpriced(purse.money, M.symbol);
  if (lacks) throw refused(lacks.why, "");
  if (c.mixed[i]! > price !== buy) throw refused("Your number and the pool's together say that one " + A.symbol + " is worth " + fmtPrice(c.mixed[i]) + " " + M.symbol + " then, and the pool says " + fmtPrice(price) + ": that speaks against this trade.");
  const all = caseTrade(s, c, i, side, purse, args, unattended, t.splits.length, spot), trade = { ...all, limits: { ...again(all.limits), minTradeUsd: limits.minTradeUsd } }, verdict = judgeCase(trade, fill);
  if (!verdict.ok) throw refused(verdict.why);
  caseVerdict(s, side, i, verdict, c, usd!).forEach((l) => print(l));
  return { t, q, purse, limits, fill, puts, trade };
}
/** leftOf() for a proposal: of every set that is made one token pays for the trade, or for the proposal below, and all others stay. */
function leftOfCase(s: FutarchySnapshot, side: Side, i: number, size: bigint, t: CaseTakes): Left[] {
  const buy = side === "buy", last = s.levels.length - 1, own = (buy ? s.moneyTokens : s.assetTokens)[i], before = size - (t.splits[t.splits.length - 1]?.amount ?? 0n);
  return [
    ...t.splits.flatMap(({ level, amount }) => (buy ? s.levels[level].moneyTokens : s.levels[level].assetTokens).filter((token) => key(token) !== key(level === last ? own : sourceToken(s, level + 1, buy))).map((token) => ({ token, amount }))),
    ...(before ? [{ token: own, amount: -before }] : []),
    // what is taken of a token of the proposal above, beyond what is made of it here
    ...t.splits.filter(({ level }) => level > 0).map(({ level, token, amount }) => ({ token, amount: (t.splits.find((x) => x.level === level - 1)?.amount ?? 0n) - amount })).filter((x) => x.amount),
  ];
}

/** keptTrade() for a proposal. `lines`: where `o.say` writes. */
export async function keptCase(client: PublicClient, chainId: ChainId, proposal: Address, args: Args, account: Address | undefined, o: Weighing, lines: string[]): Promise<Kept> {
  foreign(args);
  const unattended = botMode() === "budget", s = await once(o.seen, "market " + chainId + " " + proposal + " " + account, () => futarchySnapshot(client, chainId, proposal, account ? { account } : {})), c = caseMeant(s, args, unattended), { i, side, coin, size } = c, { t, purse } = await weighCase(client, s, c, args, unattended, o);
  const { limitUsd, source } = side === "buy" ? purse.money : purse.asset!, amount = Number(formatUnits(t.plain, coin.decimals)), left = leftOfCase(s, side, i, size, t);
  return { name: s.name, title: caseTitle(s, side, i), pays: casePays(s, side, i), money: under(lines, "MONEY").map((l) => l.slice(9)), amount, symbol: coin.symbol, ...inDollars(amount, limitUsd, source), prices: s.boards[0].prices, root: s.levels[0].proposal, leaves: { alone: left, sales: left, asks: [] }, state: stateOf(s.state), lines };
}

export async function futarchyTrade(client: PublicClient, chainId: ChainId, proposal: Address, args: Args): Promise<void> {
  const dryRun = args["dry-run"] === true, unattended = botMode() === "budget", slippage = typed(() => toleranceFrom(args, unattended));
  foreign(args);
  const said = walletArg(args);
  let s = await futarchySnapshot(client, chainId, proposal, said ? { account: getAddress(said) } : {});
  const { money: M } = s, meant = caseMeant(s, args, unattended), { i, side, coin, got, plain } = meant, buy = side === "buy";
  header(s);
  block("STATE", stateOf(s.state));
  console.log("TRADE    " + caseTitle(s, side, i));
  block("PAYS", casePays(s, side, i));
  console.log("");

  const signer = await signerFor(chainId, args, false), account = getAddress(signer.address), byKey = signer.mode === "key";
  try {
    // somebody may have taken minutes to connect a wallet, and it may be another one
    if ((!byKey && !dryRun) || !s.wallet || !isAddressEqual(s.wallet.account, account)) s = await futarchySnapshot(client, chainId, proposal, { account, leaving: true });
    await one();
  } catch (e) {
    if (!(e instanceof Stop)) console.error("\nNothing was sent, because something did not work:");
    throw e;
  } finally {
    signer.close();
  }

  async function one(): Promise<void> {
    const w = s.wallet!, units = (x: bigint) => Number(formatUnits(x, coin.decimals));
    block("WALLET", wallet(s, w));
    const { t, q, purse, limits, fill, puts, trade } = await weighCase(client, s, meant, args, unattended, {
      anySize: !unattended,
      say(line) {
        console.log(line);
        if (line.startsWith("COSTS")) console.log("         The swap fails when it would bring over " + tidy(100 * slippage) + "% less than its quote (--slippage " + slippage + ").");
      },
    }), own = buy ? purse.money : purse.asset!;
    if (!trade) console.log("NOTE     No numbers came with this trade, so nobody judges whether it is worth it: only its price, the gas and the limits are checked. With the numbers that npm run plan takes it is judged, too.");

    // ---- and then as for every trade
    const work = new Work(client, chainId, signer, w), steps = [...splitSteps(s, t), swapStep(s, i, (buy ? "buy " : "sell ") + s.assetSymbols[i], q, account, slippage)], { usd, gasUsd } = purse.money;
    const tooDear = (gas: bigint): string | undefined => {
      const all = gasUsd === undefined ? undefined : (Number(gas) + 301_000 * s.levels.length) * gasUsd;
      if (!trade || all === undefined) return gasAlone(all, usd === undefined ? undefined : puts * usd, limits.maxGasShare, unattended);
      const v = judgeCase({ ...trade, gasUsd: all }, fill);
      return v.ok ? undefined : v.why;
    };
    const token = (buy ? s.assetTokens : s.moneyTokens)[i], paid = (buy ? s.moneyTokens : s.assetTokens)[i], after = goOn(chainId, signer);
    const sent = await enter({
      work, steps, dryRun, tooDear,
      out: { token: coin.address, symbol: coin.symbol, decimals: coin.decimals, amount: t.plain, usd: t.plain ? units(t.plain) * (own.limitUsd ?? NaN) : 0, ...(own.source ? { one: { usd: own.limitUsd!, source: own.source } } : {}), priced: M.symbol },
      record: { market: proposal, route: side, size: Number(plain) },
      gate: () => lookTwice(s, args.rpc as string | undefined, unattended),
      broken: (e, calls) => halfDone(e, work, calls, {
        holds: wallet(s, { held: work.held }),
        next: work.change(paid) > 0n ? "The same command goes on with what was split, if that is still worth it at the prices of then, and takes no new money for it. To turn it into " + coin.symbol + " again instead: npm run unwind -- " + proposal + after + " --merge-only --dry-run" : "Nothing was " + (buy ? "bought" : "sold") + ". The same command tries it again, at the prices of then.",
      }),
    }); // prettier-ignore
    if (!sent) return;
    const plainOut = t.wrap - work.change(coin.address), there = [{ token: paid, is: " for the case that " + nameOf(s, i) + " wins" }, ...s.levels.slice(1).map((_, k) => ({ token: sourceToken(s, k + 1, buy), is: " tokens of the proposal above" }))].map((x) => ({ ...x, used: -work.change(x.token) })).filter(({ used }) => used > 0n);
    const went = [...(plainOut > 0n || !there.length ? [say(plainOut, coin.decimals) + " " + coin.symbol] : []), ...there.map(({ used, is }) => say(used, coin.decimals) + " " + coin.symbol + is)];
    console.log("");
    console.log("DONE     " + say(work.change(token), got.decimals) + " " + got.symbol + " for the case that " + nameOf(s, i) + " wins came in, and " + list(went) + " went out." + (t.splits.length ? " If another answer wins, that comes back." : ""));
    console.log("NEXT     When it is settled: npm run redeem -- " + proposal + after);
    console.log("         To get out before that: npm run unwind -- " + proposal + after + " --dry-run");
  }
}

// ---------------------------------------------------------------- unwind

/** A swap that brings the case of one answer back to where the others are. */
export interface Back {
  at: number;
  side: Side;
  /** how much of the asset: to sell, or to buy back */
  amount: bigint;
  /** the most money that a buy may cost: what is there beyond complete sets */
  spare: bigint;
}
/**
 * What the trade that this swap takes back had paid or brought, if nobody has traded in the pool since: the pool gives the same again,
 * less its fee for both ways.
 */
export function undone(q: Pick<Quote, "order" | "amountIn" | "amountOut" | "fee">): bigint {
  const one = 10n ** 12n, kept = BigInt(Math.round((1 - q.fee) ** 2 * 1e12));
  return q.order.side === "sell" ? (q.amountOut * one) / kept : (q.amountIn * kept) / one;
}
/** Yes or No: two trades can have left these tokens. A purchase is taken back at the answer with more of the asset, a sale at the other one. */
const eitherWay = (asset: readonly bigint[]): Array<Omit<Back, "spare">> => {
  const at = asset[0] > asset[1] ? 0 : 1, amount = asset[at] - asset[1 - at];
  return [{ at, side: "sell", amount }, { at: 1 - at, side: "buy", amount }]; // prettier-ignore
};
/**
 * Which swaps make complete sets out of what the wallet has in each case. `worth`: what so much of the asset was traded for in the pool
 * of an answer, undefined without one.
 *
 * Nothing trades Invalid, so what is there of it says how many sets were made, and every other case is brought to that. A Yes/No proposal
 * has no such token, and there a purchase at one answer leaves the very same two tokens as a sale at the other. Only their amounts tell
 * the two apart: what somebody has paid comes back by selling at the first, what he has sold by buying it back at the second. So the one
 * is taken back that would have moved the money that is there.
 */
export function swapsBack(asset: readonly bigint[], money: readonly bigint[], worth: (at: number, amount: bigint) => bigint | undefined, invalid?: number): Back[] {
  const sell = (at: number, amount: bigint): Back => ({ at, side: "sell", amount, spare: 0n }), buy = (at: number, amount: bigint, spare: bigint): Back => ({ at, side: "buy", amount, spare });
  if (invalid !== undefined)
    return asset.flatMap((a, at) => {
      const more = a - asset[invalid], spare = money[at] - money[invalid];
      return !more || worth(at, 0n) === undefined ? [] : more > 0n ? [sell(at, more)] : spare > 0n ? [buy(at, -more, spare)] : [];
    });
  const [{ at, amount }, { at: other }] = eitherWay(asset), spare = money[other] - money[at], paid = worth(at, amount), brought = spare > 0n ? worth(other, amount) : undefined;
  const off = (x: bigint) => (x > spare ? x - spare : spare - x);
  if (!amount || (paid === undefined && brought === undefined)) return [];
  return brought === undefined || (paid !== undefined && off(paid) <= off(brought)) ? [sell(at, amount)] : [buy(other, amount, spare)];
}

/** The least that is worth putting together, by what the gas for it costs. Where nobody says that, only a speck is left. */
async function worthJoining(client: PublicClient, s: FutarchySnapshot): Promise<{ asset: bigint; money: bigint }> {
  // with the permission for each token, which it needs as well
  const gas = await gasCost(client, s.chainId, BigInt(100_000 + 180_000 * s.slots)).catch(() => undefined);
  const from = async ({ address, decimals }: Coin) => {
    const one = await usdPerUnit(client, s.chainId, address).catch(() => undefined), x = gas?.usd !== undefined && one ? parseUnits(sizeText(gas.usd / one.usd, decimals), decimals) : 0n;
    return most([x, 10n ** BigInt(Math.max(0, decimals - 6))]);
  };
  const [asset, money] = await Promise.all([from(s.asset), from(s.money)]);
  return { asset, money };
}
/** Puts together all complete sets of both coins, from this proposal up to the level `top`: what a set of one level gives is a token of the level above. */
function joins(s: FutarchySnapshot, held: Held, from: { asset: bigint; money: bigint }, top: number): { steps: Step[]; lines: string[] } {
  const now = new Map<string, bigint>(), get: Held = (t) => now.get(key(t)) ?? held(t), add = (t: Address, x: bigint) => void now.set(key(t), get(t) + x), steps: Step[] = [], lines: string[] = [], last = s.levels.length - 1;
  for (const isMoney of [false, true]) {
    const coin = isMoney ? s.money : s.asset;
    for (let l = last; l >= top; l--) {
      const tokens = isMoney ? s.levels[l].moneyTokens : s.levels[l].assetTokens, amount = least(tokens.map(get)), of = l === last ? "" : " of the proposal above", into = l === 0 ? coin.symbol : coin.symbol + " tokens of the proposal above";
      if (amount <= 0n) continue;
      if (amount < (isMoney ? from.money : from.asset)) {
        lines.push(say(amount, coin.decimals) + " complete sets of " + coin.symbol + of + " stay: to put them together costs more than they are worth.");
        continue;
      }
      steps.push({ label: "merge " + say(amount, coin.decimals) + " complete sets" + of + " into " + into, address: s.router, abi: futarchyRouterAbi, functionName: "mergePositions", args: [s.levels[l].proposal, coin.address, amount], takes: tokens.map((t, k) => routed(s, t, amount, l === last ? (isMoney ? s.moneySymbols : s.assetSymbols)[k] : coin.symbol + " " + k + of)) });
      lines.push("put " + say(amount, coin.decimals) + " complete sets" + of + " together again: " + say(amount, coin.decimals) + " " + into);
      tokens.forEach((t) => add(t, -amount));
      add(sourceToken(s, l, isMoney), amount);
    }
  }
  return { steps, lines };
}

/** Runs the steps against the chain as it is now and ends the command when one would fail. In a dry run it is enough to say that nobody could do that. */
async function checked(work: Work, steps: readonly Step[], dryRun: boolean): Promise<void> {
  const { sim, calls } = await work.check(steps), no = stopReason(sim), { chainId } = work;
  console.log("");
  if (!sim.supported && dryRun) return void console.log("CHECK    nobody could check it just now, so with --yes nothing would be sent. Asked: " + sim.unsupportedReason + ".");
  if (sim.supported) block("CHECK", [count(calls.length, "transaction") + " in this order against the chain as it is now, nothing sent yet:"]), checkLines(sim).forEach((l) => console.log(l));
  if (no && work.sent) throw new Stop("STOPPED  The swaps went through, and the complete sets that are there now were not put together. " + no.replace(/, so nothing was sent\b| Nothing was sent\.$/, "") + "\nNEXT     The same command goes on from there.", HALF_DONE);
  if (no) throw new Stop("REFUSED  " + no + " Run the same command again: it looks at the wallet and the prices anew.", 3);
  const fee = await gasCost(work.client, chainId, sim.gasUsed).catch(() => undefined);
  if (fee) console.log(feesLine(fee, chainId, work.asksForEach ? calls.length : 0));
}
/** What the wallet has more or less of than before: of the two coins, and more of the tokens of the proposals above that the levels below are made from. */
const changes = (s: FutarchySnapshot, work: Work): string => {
  const all = s.levels.flatMap((_, l) => [s.money, s.asset].map((c) => ({ c, x: work.change(sourceToken(s, l, c === s.money)), of: l ? " tokens of the proposal above" : "" }))).filter(({ x, of }) => (of ? x > 0n : x !== 0n));
  return all.length ? list(all.map(({ c, x, of }) => say(x < 0n ? -x : x, c.decimals) + " " + c.symbol + of + (x < 0n ? " went out" : " came in"))) : "no " + s.money.symbol + " and no " + s.asset.symbol + " came in";
};

export async function futarchyUnwind(client: PublicClient, chainId: ChainId, proposal: Address, args: Args): Promise<void> {
  if (args.sets !== undefined) throw new Stop("--sets is for ordinary markets. Here every case is brought back whole. --merge-only only puts together what already makes complete sets.\nNothing was sent.", 2);
  const dryRun = !!args["dry-run"], sell = !args["merge-only"], join = !args["sell-only"], slippage = shareArg(args, "slippage", 0.02, 0.5), maxSlippage = shareArg(args, "max-slippage", 0.15);
  const s = await futarchySnapshot(client, chainId, proposal, { leaving: true }), { asset: A, money: M } = s, top = args["no-join"] ? s.levels.length - 1 : 0;
  // as with an ordinary market: what is settled is cashed in, here or above, and not swapped any more
  if (payingSlot(s) !== undefined || asRecorded(s.path).path.dead !== undefined) return futarchyRedeem(client, chainId, proposal, args, true);
  header(s);
  console.log("STATE    " + s.state.oracle);
  const right = dryRun ? undefined : rightMarket(s, args.rpc as string | undefined);
  right?.catch(() => {}); // it is heard below, when something is to be sent
  const signer = await signerFor(chainId, args, true), account = getAddress(signer.address);
  try {
    const w = await futarchyBalances(client, s, account), work = new Work(client, chainId, signer, w), units = (x: bigint, c: { decimals: number }) => Number(formatUnits(x, c.decimals)), stays: string[] = [], swaps: Array<Step & { atLeast: bigint }> = [], cases: string[] = [], plan: string[] = [], change = new Map<string, bigint>(), add = (t: Address, x: bigint) => void change.set(key(t), (change.get(key(t)) ?? 0n) + x);
    block("WALLET", wallet(s, w));

    // ---- back in each case, as far as its pool lets it
    const ask = async (orders: Array<Parameters<typeof quoteAll>[2][number]>) => quoteAll(client, chainId, orders), order = ({ at, side, amount }: Omit<Back, "spare">) => swapAt(s, at, side, side === "sell" ? { amountIn: amount } : { amountOut: amount });
    const byPrice = (i: number, amount: bigint) => (s.pools[i]?.price === undefined ? undefined : parseUnits((units(amount, A) * s.pools[i]!.price!).toFixed(M.decimals), M.decimals));
    // Yes or No: a trade has moved the price of its own pool, so a price can point to the wrong one, and both pools are asked
    const both = !sell || s.hasInvalidSlot ? [] : (await ask(eitherWay(w.assetSlots).filter((b) => b.amount && s.pools[b.at]?.price !== undefined).map(order))).filter((q) => q.fills);
    const asked = (i: number) => both.filter((q) => q.order.pool === s.pools[i]).map(undone)[0], worth = both.length ? asked : byPrice;
    const speck = 10n ** BigInt(Math.max(0, A.decimals - 6)), back = sell ? swapsBack(w.assetSlots, w.moneySlots, worth, s.hasInvalidSlot ? s.invalidPays : undefined).filter((b) => b.amount > speck) : [];
    const first = await ask(back.map(order));
    for (const [k, b] of back.entries()) {
      const name = nameOf(s, b.at), price = s.pools[b.at]!.price, buys = b.side === "buy";
      let q = first[k], tolerance = slippage;
      if (buys) {
        // How much more than quoted it may cost before the money that is there is used up. With next to nothing left for a price that moves,
        // all of that money goes in, and what it brings may be a little more or less than what is missing.
        const room = q.fills ? Number(((b.spare - 1n) * 1_000_000n) / q.amountIn) / 1e6 - 1 : -1;
        if (room >= slippage / 4) tolerance = Math.min(slippage, room);
        else [q] = await ask([swapAt(s, b.at, "buy", { amountIn: b.spare })]);
      }
      if (!q.fills) {
        stays.push(name + ": " + WHY[q.why ?? "size"] + ", so what is there stays.");
        continue;
      }
      const [money, asset] = buys ? [units(q.amountIn, M), units(q.amountOut, A)] : [units(q.amountOut, M), units(q.amountIn, A)], worse = price === undefined ? 0 : buys ? money / asset / price - 1 : 1 - money / asset / price;
      if (worse > maxSlippage) {
        stays.push(name + ": the swap back would be " + (100 * worse).toFixed(1) + "% worse than the pool's price, over the " + tidy(100 * maxSlippage) + "% cap (--max-slippage), so what is there stays.");
        continue;
      }
      const step = swapStep(s, b.at, (buys ? "buy back " : "sell back ") + s.assetSymbols[b.at], q, account, tolerance), [take] = step.takes;
      swaps.push(step);
      cases.push(name);
      add(take.token, -take.amount);
      add((buys ? s.assetTokens : s.moneyTokens)[b.at], step.atLeast);
      plan.push(name + ": " + (buys ? "buy back " + say(q.amountOut, A.decimals) + " " + A.symbol + " for about " + say(q.amountIn, M.decimals) + " " + M.symbol : "sell " + say(q.amountIn, A.decimals) + " " + A.symbol + " for about " + say(q.amountOut, M.decimals) + " " + M.symbol));
    }
    const after: Held = (t) => w.held(t) + (change.get(key(t)) ?? 0n), from = await worthJoining(client, s);
    // Only complete sets bring something back. A swap that completes none turns one coin into the other for one case, and costs its fee.
    const full = (held: Held) => [s.assetTokens, s.moneyTokens].map((tokens) => least(tokens.map(held))), [had, has] = [full(w.held), full(after)];
    if (join && swaps.length && has[0] - had[0] < from.asset && has[1] - had[1] < from.money) {
      stays.push(...cases.map((name) => name + ": a swap back completes no set, because another case has too little for one. It would only cost its fee, so what is there stays. --sell-only does it all the same."));
      swaps.length = plan.length = 0;
      change.clear();
    }
    const sets = join ? joins(s, after, from, top) : { steps: [], lines: [] };
    if (!swaps.length && !sets.steps.length) {
      console.log("");
      block("STAYS", [...stays, ...sets.lines]);
      if (!holdingLines({ ...s, wallet: w }).length) return void console.log("Nothing to unwind: the wallet holds nothing of this proposal.");
      // complete sets and nothing else, and still nothing to do: they are worth less than the gas for them
      const inSets = new Map(s.levels.slice(top).flatMap((l) => [l.assetTokens, l.moneyTokens]).flatMap((tokens) => tokens.map((t) => [key(t), least(tokens.map(w.held))] as const)));
      if (join && !holdingLines({ ...s, wallet: { ...w, held: (t) => w.held(t) - (inSets.get(key(t)) ?? 0n) } }).length) return void console.log("Nothing to unwind: what there is would bring less than its own fee.");
      throw new Stop("NO WAY OUT " + (!sell ? "with --merge-only. Without it what can be swapped back is, too." : !join ? "with --sell-only. Without it complete sets are put together, too." : top ? "with --no-join. Without it complete sets of the proposal above are put together, too." : "now" + (sets.lines.length ? " that is worth its fee. What is there" : ". No complete set can be made of what is there. It") + " pays when the proposal is settled, if its answer wins. Then: npm run redeem -- " + proposal + goOn(chainId, signer)), 3);
    }
    console.log("");
    block("PLAN", [...plan, ...sets.lines]);
    block("STAYS", stays);
    await checked(work, [...swaps, ...sets.steps], dryRun);
    if (dryRun) return void console.log(tried(args, signer));
    await right;

    // ---- the swaps, and then the sets that there really are
    console.log("");
    const calls: PlannedCall[] = [...(await work.approvals(swaps)), ...swaps];
    try {
      await work.send(swaps);
      const real = join ? joins(s, work.held, from, top).steps : [];
      if (swaps.length && real.length) await checked(work, real, false), console.log("");
      calls.push(...(await work.approvals(real)), ...real);
      await work.send(real);
    } catch (e) {
      if (e instanceof Stop) throw e;
      throw halfDone(e, work, calls, { holds: wallet(s, { held: work.held }), next: "The same command goes on from there." });
    }
    console.log("");
    const left = holdingLines({ ...s, wallet: { account, native: 0n, held: work.held } });
    console.log("DONE     " + changes(s, work) + ".");
    if (left.length) block("STAYS", [...left, "It pays if its answer wins: npm run redeem -- " + proposal + goOn(chainId, signer)]);
  } finally {
    signer.close();
  }
}

// ---------------------------------------------------------------- redeem

const NO_MORE = "This proposal pays nothing any more, because the one above it ended another way.";

/**
 * Cashes in what a proposal pays. One that hangs on another pays in that one's tokens, so this goes on upwards as long as the one above
 * is settled as well. It does so from one without anything to pay, too: when the one above ended another way, the money is up there.
 * `must`: nothing is sent without --expect-account, which is the rule of `unwind`.
 */
export async function futarchyRedeem(client: PublicClient, chainId: ChainId, proposal: Address, args: Args, must = false): Promise<void> {
  for (let p: Address | undefined = proposal; p; ) p = await redeemOne(client, chainId, p, args, must);
}
/** One proposal. Returns the one where it goes on. */
async function redeemOne(client: PublicClient, chainId: ChainId, proposal: Address, args: Args, must: boolean): Promise<Address | undefined> {
  const dryRun = !!args["dry-run"], s = await futarchySnapshot(client, chainId, proposal, { leaving: true }), slot = payingSlot(s), last = s.levels.length - 1, up = last ? " tokens of the proposal above" : "";
  const { dead, levels } = asRecorded(s.path).path, next = dead !== undefined ? s.levels[dead - 1].proposal : last && levels[last - 1].payouts ? s.levels[last - 1].proposal : undefined;
  const ON = "The proposal above is settled, so this goes on there.", nothing = (why: string) => (console.log("\n" + why + (next ? " " + ON + "\n" : "")), next);
  header(s);
  console.log("STATE    " + s.state.oracle);
  if (dead !== undefined) return nothing(NO_MORE);
  if (slot === undefined) return nothing("Nothing to redeem yet.");
  const signer = await signerFor(chainId, args, must), account = getAddress(signer.address);
  try {
    const w = await futarchyBalances(client, s, account), work = new Work(client, chainId, signer, w);
    const won = [{ c: s.asset, token: s.assetTokens[slot], symbol: s.assetSymbols[slot] }, { c: s.money, token: s.moneyTokens[slot], symbol: s.moneySymbols[slot] }].map((x) => ({ ...x, amount: w.held(x.token) })).filter((x) => x.amount > 0n);
    block("WALLET", wallet(s, w));
    const above = last && !next ? s.levels[last - 1] : undefined, later = (what: string) => {
      const there = " -- " + above!.proposal + goOn(chainId, signer);
      console.log("NEXT     " + what + " is settled: npm run redeem" + there);
      console.log("         To get out before that: npm run unwind" + there + " --dry-run");
    };
    if (!won.length) {
      nothing("Nothing to redeem: " + nameOf(s, slot) + " won, and the wallet holds nothing that pays then.");
      if (above && [...above.assetTokens, ...above.moneyTokens].some((t) => w.held(t) > 0n)) later("What it holds of the proposal above pays once that one");
      return next;
    }
    const steps: Step[] = [
      ...(s.payoutReported ? [] : [{ label: "record the final answer", address: proposal, abi: futarchyProposalAbi, functionName: "resolve", args: [], takes: [] }]),
      ...won.map((x): Step => ({ label: "redeem " + say(x.amount, x.c.decimals) + " " + x.c.symbol + up, address: s.router, abi: futarchyRouterAbi, functionName: "redeemPositions", args: [proposal, x.c.address, x.amount], takes: [routed(s, x.token, x.amount, x.symbol)] })),
    ];
    console.log("");
    block("PLAN", [nameOf(s, slot) + " won: " + list(won.map((x) => say(x.amount, x.c.decimals) + " " + x.c.symbol + up)) + " can be cashed in." + (s.payoutReported ? "" : " Its answer is final and nobody has recorded it yet, so that is done first.")]);
    await checked(work, steps, dryRun);
    if (dryRun) return void console.log("\nDRY RUN  Nothing was sent. With --yes instead of --dry-run it is." + (next ? " The proposal above is settled as well, so what comes in is cashed in there right after that." : ""));
    console.log("");
    const calls = [...(await work.approvals(steps)), ...steps];
    try {
      await work.send(steps);
    } catch (e) {
      throw halfDone(e, work, calls, { holds: wallet(s, { held: work.held }), next: "The same command goes on from there." });
    }
    console.log("");
    console.log("DONE     " + (last ? list(won.map((x) => say(work.change(sourceToken(s, last, x.c === s.money)), x.c.decimals) + " " + x.c.symbol + up)) + " came in." : changes(s, work) + "."));
    if (next) console.log("\n" + ON + "\n");
    else if (above) later("Those pay once the proposal above");
    return next;
  } finally {
    signer.close();
  }
}
