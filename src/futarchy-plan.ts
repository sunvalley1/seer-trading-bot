/**
 * `npm run plan -- <proposal> --chain 100 --own "0=0.4,1=0.55" --price "0=120,1=95" [--weight 0.25] [--bankroll 20]`
 *
 * What trade-plan.ts does for a market, for a futarchy proposal: from what somebody expects to the trades that are worth making, with
 * real quotes from its pools. Sends nothing.
 *
 *   --own               the chance of each answer, which only weighs what a trade can gain
 *   --price             what one of the asset is worth in its money if that answer wins: this is what the pools trade
 *   --impact            the same in percent against the asset's price without any condition: "0=8,1=-3"
 *   --bankroll          how much of the money the agent works with; buys take it
 *   --asset-bankroll    how much of the asset it may sell; without it nothing is sold
 *   --vol, --horizon-days  how far the asset moves in a year as a part of its price (1), and how long it is held (30): what a trade
 *                       can lose is the asset's own fall, so its size depends on that
 *
 * How the numbers are read and a size is judged is in futarchy-bet.ts, and `trade` does the same again before it sends anything.
 */
import { formatUnits, getAddress, isAddress, parseUnits, zeroAddress, type Address, type PublicClient } from "viem";
import { allowanceOf, meansOf, meansTyped, unpriced, type Allowance } from "./allowance.js";
import { walletArg, type Args } from "./args.js";
import type { ChainId } from "./config.js";
import { describe } from "./describe.js";
import { sizeText } from "./entry.js";
import { purseLine } from "./entry-text.js";
import { limitsFrom, SIZING, TYPED } from "./estimate.js";
import { caseCost, caseFunds, caseGas, caseMoney, casePays, caseSizes, caseTakes, caseTitle, caseVerdict, judgeCase, noGain, readCases, sameCases, saysSomething, whatToGive, type CaseTrade, type Cases } from "./futarchy-bet.js";
import { fmtAmount, fmtPrice, futarchySnapshot, pctVs, readSpot, swapAt, type FutarchySnapshot } from "./futarchy.js";
import { quoted } from "./names.js";
import { forAccount, planned } from "./next-command.js";
import { noPrice, quoteAll, roomFor, worstAt, type Pool, type Side } from "./pools.js";
import { botMode } from "./settings.js";
import { bestSize, closerSizes, whyNone, type Verdict } from "./sizing.js";
import { whyNoNew, type Wallet } from "./snapshot.js";
import { tidy } from "./view.js";

/** A ladder of trade sizes in money units for a report: the same dollars whether the money is a dollar or a coin. It starts at cents, and on Ethereum, where a trade costs more to send, at a dollar. */
export function defaultSizes(usdPerMoney: number | undefined, chainId?: ChainId): number[] {
  if (!usdPerMoney) return [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10];
  return [...(chainId === 1 ? [] : [0.05, 0.1, 0.25, 0.5]), 1, 2.5, 5, 10, 25, 50, 100, 250, 500, 1000, 2500].map((d) => Number((d / usdPerMoney).toPrecision(2)));
}

function stop(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}
function typed<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    return stop((e as Error).message, 2);
  }
}

/** The option of an ordinary market that has no meaning in a proposal; left alone it would look as if it had been taken into account. */
export function notHere(args: Args): string | undefined {
  const odd = [...TYPED.lists, ...TYPED.values, ...TYPED.flags].find((name) => !["own", "weight"].includes(name) && args[name] !== undefined);
  return odd && "--" + odd + " is for ordinary markets, and this is a futarchy proposal: leave it out.";
}

/** What the wallet can use here, of the money and of the asset. `stock`: how much of the asset may be sold. That is only looked at when it was said and is not 0, or for a `side` that sells. */
export async function purseOf(client: PublicClient, s: FutarchySnapshot, args: Args, unattended: boolean, spot?: number, side?: Side): Promise<{ money: Allowance; asset?: Allowance; stock: number }> {
  const { asset: A, money: M, wallet: w, chainId } = s, stock = args["asset-bankroll"], sells = side === "sell" || Number(stock) > 0, funds = (coin: Address, all: bigint) => (w ? { ...w, held: () => all } : undefined);
  // the coin itself and what can be made into it; what a case has of it already is looked at for each answer
  const money = await allowanceOf(client, { chainId, root: M, wallet: w && funds(M.address, caseFunds(s, "buy", 0, { ...w, held: (t) => (t === M.address ? w.held(t) : 0n) })) }, args, unattended);
  // --usd is the price of the money. An asset without a price in dollars has one in that money, and for a limit the highest one counts.
  const dear = Math.max(spot ?? 0, ...s.boards[0].prices.map((x) => x ?? 0)), instead = money.limitUsd && dear > 0 ? { usd: 1.05 * dear * money.limitUsd, source: "its price in " + M.symbol + " + 5%" } : undefined;
  const asset = !sells ? undefined : await allowanceOf(client, { chainId, root: A, wallet: w && funds(A.address, w.held(A.address)) }, { _: [], ...(stock === undefined ? {} : { bankroll: stock, "asset-bankroll": stock }) }, unattended, instead);
  return { money, ...(asset ? { asset } : {}), stock: asset?.bankroll ?? 0 };
}

/** One trade in one case, ready to be judged at any size. `splits`: how many complete sets have to be made for it. */
export function caseTrade(s: FutarchySnapshot, c: Cases, i: number, side: Side, purse: { money: Allowance; stock: number }, args: Args, unattended: boolean, splits: number, spot?: number): CaseTrade {
  const { gasIn, gasOut } = caseGas(s, splits), { usd, usdPerGas } = meansOf(purse.money, { root: s.money }, () => 0n), price = s.boards[0].prices[i]!, worth = purse.money.bankroll + purse.stock * (spot ?? price);
  return { side, price, mixed: c.mixed[i]!, fee: s.pools[i]!.fee, chance: c.chance[i] ?? 0, sigma: c.sigma, limits: limitsFrom(args, worth, unattended), atRisk: atStake(s, i, side), usd, gasUsd: (gasIn + gasOut) * usdPerGas, asset: s.asset.symbol, money: s.money.symbol };
}
/** What the wallet has at stake in this case already, in money, by the same kind of trade: what it has there of the token beyond complete sets. */
export function atStake(s: FutarchySnapshot, i: number, side: Side): number {
  const extra = beyondSets(s, i, side), price = s.boards[0].prices[i] ?? 0;
  return side === "buy" ? Number(formatUnits(extra, s.asset.decimals)) * price : Number(formatUnits(extra, s.money.decimals));
}
/**
 * So many tokens of what a trade brings are there already and belong to no complete set. A sale in one case leaves the rest of its sets
 * in all others, and that is no trade there: as many are left for Invalid, which nothing trades. Only a Yes/No proposal cannot tell.
 */
export function beyondSets(s: Pick<FutarchySnapshot, "wallet" | "assetTokens" | "moneyTokens" | "hasInvalidSlot" | "invalidPays">, i: number, side: Side): bigint {
  if (!s.wallet) return 0n;
  const all = (side === "buy" ? s.assetTokens : s.moneyTokens).map(s.wallet.held), sets = s.hasInvalidSlot ? all[s.invalidPays] : all.reduce((a, b) => (b < a ? b : a));
  return all[i] > sets ? all[i] - sets : 0n;
}

/** The wallet after a trade, for the next one of the same plan. `brings`: what comes for it. */
export function afterCase(s: FutarchySnapshot, w: Wallet, side: Side, i: number, size: bigint, brings: bigint): Wallet {
  const buy = side === "buy", change = new Map<string, bigint>(), add = (t: Address, x: bigint) => change.set(t.toLowerCase(), (change.get(t.toLowerCase()) ?? 0n) + x), t = caseTakes(s, side, i, size, w);
  add(t.coin.address, t.wrap);
  for (const { level, token, amount } of t.splits) {
    add(token, -amount);
    for (const each of buy ? s.levels[level].moneyTokens : s.levels[level].assetTokens) add(each, amount);
  }
  add((buy ? s.moneyTokens : s.assetTokens)[i], -size);
  add((buy ? s.assetTokens : s.moneyTokens)[i], brings);
  return { ...w, native: w.native - t.wrap, held: (token) => w.held(token) + (change.get(token.toLowerCase()) ?? 0n) };
}

export async function futarchyPlan(client: PublicClient, chainId: ChainId, proposal: Address, args: Args): Promise<void> {
  const odd = notHere(args) ?? (args["use-held"] ? "--use-held is for ordinary markets, and this is a futarchy proposal: leave it out." : args["max-per-root"] !== undefined ? "--max-per-root is for ordinary markets: here --max-per-market is the limit for one answer." : undefined);
  if (odd) stop(odd, 2);
  const whose = walletArg(args), unattended = botMode() === "budget";
  if (whose && !isAddress(whose, { strict: false })) stop("--account needs the address of a wallet, 0x and 40 characters, not " + JSON.stringify(whose) + ".", 2);
  const s = await futarchySnapshot(client, chainId, proposal, whose ? { account: getAddress(whose) } : {}), { asset: A, money: M } = s, { prices } = s.boards[0];
  const spots = await readSpot(client, chainId, A, M).catch(() => ({ venues: [], reference: undefined })), spot = spots.reference?.price;
  console.log(describe(s, { unattended, spot: spots }) + "\n");
  const no = whyNoNew(s, unattended), none = (why: string) => console.log("PLAN: no trade. " + why);
  if (no) return none(no);
  if (!saysSomething(args)) stop("No numbers were given, so nothing was planned. " + whatToGive(s, spot), 2);
  const c = typed(() => (meansTyped(args, unattended), limitsFrom(args, 1, unattended), readCases(s, args, spot))), purse = await purseOf(client, s, args, unattended, spot), { money } = purse, lacks = unpriced(money, M.symbol);
  if (lacks) stop("Nothing was planned. " + lacks.why, lacks.code);

  // ---- the numbers and the limits
  [...money.notes, ...(purse.asset?.notes ?? [])].forEach((n, i) => console.log((i ? "" : "NOTE").padEnd(9) + n));
  const show = (x: number | undefined) => (x === undefined ? "" : fmtPrice(x) + (spot === undefined ? "" : " (" + pctVs(x, spot) + ")"));
  const rows = [["#", "answer", "chance", "price", "yours", "both together"], ...s.answers.map((a, i) => [String(i), quoted(a, 40), c.chance[i] === undefined ? "" : tidy(c.chance[i]!), show(prices[i]) || noPrice(s.boards[0].pools[i]), show(c.own[i]), show(c.mixed[i])])];
  const wide = rows[0].map((_, k) => Math.max(...rows.map((r) => r[k].length)));
  console.log("NUMBERS  Yours were taken for what one " + A.symbol + " is worth in " + M.symbol + " if that answer wins" + (spot === undefined ? "" : ", in brackets against its plain price of " + fmtPrice(spot)) + ". They count " + tidy(100 * c.weight) + "%, the pools' prices the rest.");
  for (const r of rows) console.log("  " + r.map((x, k) => (k === 1 ? x.padEnd(wide[k]) : x.padStart(wide[k]))).join("  ").trimEnd());
  const all = s.answers.every((_, i) => c.chance[i] !== undefined && c.own[i] !== undefined), left = Math.max(0, 1 - c.chance.reduce<number>((a, x) => a + (x ?? 0), 0));
  const implied = all && spot !== undefined ? s.answers.reduce((a, _, i) => a + c.chance[i]! * c.own[i]!, left * spot) : undefined;
  if (implied !== undefined && Math.abs(implied / spot! - 1) > 0.05) console.log("  All of that together says that one " + A.symbol + " should cost " + fmtPrice(implied) + " now, " + pctVs(implied, spot) + " against what it does cost. Either the plain price is wrong, or your numbers are: say which in your report.");
  const limits = limitsFrom(args, money.bankroll + purse.stock * (spot ?? prices.find((x) => x !== undefined) ?? 0), unattended);
  console.log("LIMITS   " + purseLine(M.symbol, money, unattended));
  if (purse.asset) console.log("         " + purseLine(A.symbol, purse.asset, unattended));
  console.log("         At most " + tidy(limits.maxPerMarket * limits.bankroll) + " " + M.symbol + " (" + tidy(100 * limits.maxPerMarket) + "%) may be at stake for one answer. A trade has to be " + tidy(100 * limits.minEdge) + "% better than what one " + A.symbol + " is worth then, and a fill may be " + tidy(100 * limits.maxSlippage) + "% worse than the pool's price. " + tidy(100 * limits.kellyFraction) + "% of the Kelly stake is used.");
  console.log("");
  if (!(money.bankroll > 0) && !(purse.stock > 0)) return none(money.cash === undefined ? "Say with how much " + M.symbol + " the agent works: --bankroll 20." : "The wallet has no " + M.symbol + " to trade with.");

  // ---- what each pool offers
  const wallet: Wallet = s.wallet ?? { account: zeroAddress, held: () => 0n, native: 0n }, units = (x: bigint, side: Side) => Number(formatUnits(x, (side === "buy" ? M : A).decimals)), base = (x: number, side: Side) => parseUnits(sizeText(x, (side === "buy" ? M : A).decimals), (side === "buy" ? M : A).decimals);
  // `fair`: the lines that say that a price is right by the numbers. The others are about a trade that would be worth it
  const out: string[] = [], fair = new Set<string>(), open = s.answers.flatMap((_, i) => {
    const name = "outcome " + i, mixed = c.mixed[i], price = prices[i];
    if (c.own[i] === undefined) return [];
    if (price === undefined || mixed === undefined) return (out.push(name + ": it has no pool with money at its price."), []);
    if (c.chance[i] === undefined) return (out.push(name + ": you did not say how likely it is, so nobody can tell what a trade there would gain (--own)."), []);
    const side: Side = mixed > price ? "buy" : "sell", buy = side === "buy", allowance = buy ? money : purse.asset, there = wallet.held((buy ? s.moneyTokens : s.assetTokens)[i]);
    const t = caseTrade(s, c, i, side, purse, args, unattended, there > 0n ? 0 : s.levels.length, spot), no = noGain(t);
    if (no) return (fair.add(name + ": " + no), out.push(name + ": " + no), []);
    if (!allowance || !(allowance.bankroll > 0)) return (out.push(name + ": " + (buy ? "the agent has no " + M.symbol + " to buy with." : "its pool pays more for " + A.symbol + " than it is worth, but to sell it the wallet needs some, and --asset-bankroll says how much may be sold.")), []);
    // what a case has of it already is no new money, so no limit in dollars stands in its way
    const funds = units(there, side) + Math.min(allowance.one, allowance.bankroll);
    return [{ i, side, t, name, funds, pool: s.pools[i]! }];
  });
  const far = (p: Pool, side: Side, t: CaseTrade) => { const w = worstAt(p, side, Math.min(0.9, 2 * t.limits.maxSlippage + p.fee)); return side === "buy" ? Math.min(w, Math.max(t.mixed, t.price)) : Math.max(w, Math.min(t.mixed, t.price)); }; // prettier-ignore
  const rooms = await roomFor(client, chainId, open.map(({ pool, side, t }) => ({ pool, side, worst: far(pool, side, t) })));
  // one size against every rule, with the wallet as it is when the trade is made
  const judged = (i: number, side: Side, size: number, bought: number | undefined, w: Wallet): Verdict => {
    const amount = base(size, side), t = caseTakes(s, side, i, amount, w);
    return { ...judgeCase(caseTrade({ ...s, wallet: w }, c, i, side, purse, args, unattended, t.splits.length, spot), { size: units(amount, side), bought, spends: units(t.plain, side) * (side === "buy" ? 1 : (spot ?? prices[i]!)) }), size };
  };
  const quote = async (wanted: number[][]): Promise<Verdict[][]> => {
    const asks = open.flatMap((o, n) => wanted[n].map((size) => ({ ...o, n, size, amount: base(size, o.side) }))), got = await quoteAll(client, chainId, asks.map(({ i, side, amount }) => swapAt(s, i, side, { amountIn: amount })));
    const verdicts: Verdict[][] = open.map(() => []);
    asks.forEach(({ n, i, side, size }, k) => verdicts[n].push(judged(i, side, size, got[k].fills ? Number(formatUnits(got[k].amountOut, (side === "buy" ? A : M).decimals)) : undefined, wallet)));
    return verdicts;
  };
  const ladders = open.map((o, n) => caseSizes(o.t, { funds: o.funds, depth: units(rooms[n].amountIn, o.side) }));
  ladders.forEach((l, n) => l.why && out.push(open[n].name + ": " + l.why));
  const rough = await quote(ladders.map((l) => l.sizes)), fine = await quote(rough.map((v) => (v.length ? closerSizes(v) : [])));
  const found = open.map((o, n) => ({ ...o, all: [...rough[n], ...fine[n]] })).map((o) => ({ ...o, best: bestSize(o.all) }));
  found.forEach((o) => o.all.length && !o.best && out.push(o.name + ": " + whyNone(o.all)));
  // One after the other, and each with what those before it leave: trade looks at the wallet of its own moment. A purchase leaves its money for
  // every other answer. Where there are only Yes and No the same tokens can come from a sale at the other one, so they count as at stake there.
  let then = wallet;
  const taken = found.flatMap((o) => (o.best ? [{ ...o, best: o.best }] : [])).sort((a, b) => b.best.gainUsd - a.best.gainUsd).flatMap((o) => {
    const { i, side } = o, before = then, all = before === wallet ? o.all : o.all.map((v) => judged(i, side, v.size, v.tokens, before)), best = bestSize(all);
    // of the sizes that were fine by themselves, not of one that was too large from the beginning
    if (!best) return (out.push(o.name + ": " + whyNone(all.filter((_, k) => o.all[k].ok)) + " That counts what the trades above leave in the wallet."), []);
    then = afterCase(s, before, side, i, base(best.size, side), parseUnits(sizeText(best.tokens, (side === "buy" ? A : M).decimals), (side === "buy" ? A : M).decimals));
    return [{ ...o, all, best, before }];
  });

  // ---- the plan
  const reasons = () => out.length && console.log("NOT TAKEN\n" + out.map((l) => "  " + l).join("\n") + "\n");
  if (!taken.length) {
    if (out.length > 1) reasons();
    // where the numbers do make a trade worth it, what stands in its way is the reason, an empty wallet for instance
    const good = out.filter((l) => !fair.has(l)), whys = [...new Set((good.length ? good : out).map((l) => l.slice(l.indexOf(": ") + 2)))], first = (l: string) => l.slice(0, 1).toUpperCase() + l.slice(1);
    return none(out.length === 1 ? first(out[0]) : whys.length === 1 ? first(whys[0]) : out.length ? "Nothing here is worth it with your numbers. The reasons are above." : "Your numbers say no more than the prices do.");
  }
  const most = (side: Side) => Math.max(0, ...taken.filter((x) => x.side === side).map((x) => x.best.size)), needs = [...(most("buy") ? [tidy(most("buy")) + " " + M.symbol] : []), ...(most("sell") ? [tidy(most("sell")) + " " + A.symbol] : [])];
  console.log("PLAN     " + (taken.length === 1 ? "one trade" : taken.length + " trades") + ", expected to gain $" + tidy(taken.reduce((a, x) => a + x.best.gainUsd, 0)) + " after gas" + (taken.length > 1 ? ". Only one answer can win, so they share the same money: together they take at most " + needs.join(" and ") + " out of the wallet" : ""));
  taken.forEach(({ i, side, best: v, all: sizes, before }, n) => {
    const amount = base(v.size, side), coin = side === "buy" ? M : A, limit = side === "buy" ? money : purse.asset!, has = (w: Wallet) => beyondSets({ ...s, wallet: w }, i, side) > 10n ** BigInt(Math.max(0, (side === "buy" ? A : M).decimals - 6)), there = has(wallet), adds = has(before);
    const takes = caseTakes(s, side, i, amount, before);
    console.log("\n" + (n + 1) + ". " + caseTitle(s, side, i));
    casePays(s, side, i).forEach((l, k) => console.log((k ? "" : "PAYS").padEnd(9) + l));
    console.log(caseCost(s, side, v, prices[i]!, s.pools[i]!.fee, spot));
    caseVerdict(s, side, i, v, c, money.usd!).forEach((l) => console.log(l));
    caseMoney(s, side, i, amount, takes, limit.limitUsd, takes.plain !== caseTakes(s, side, i, amount, wallet).plain).forEach((l, k) => console.log((k ? "" : "MONEY").padEnd(9) + l));
    if (adds) console.log("         " + (there ? "The wallet has such a trade here already. This adds to it" : "Where only Yes and No can win, what a trade above leaves in the wallet looks like this one") + ", so --allow-add stands in the commands below.");
    console.log("SIZES    " + v.why);
    const cells = [["size", "brings", "for one " + A.symbol, "gains", "at stake", ""], ...[...sizes].sort((a, b) => a.size - b.size).map((x) => [tidy(x.size), fmtAmount(x.tokens, 4), fmtPrice(x.average), "$" + tidy(x.gainUsd), tidy(x.risk), x.size === v.size ? "<- this one" : x.ok ? "ok" : "no"])], w = cells[0].map((_, k) => Math.max(...cells.map((r) => r[k].length)));
    for (const r of cells) console.log("         " + r.map((x, k) => (k === 5 ? x : x.padStart(w[k]))).join("  ").trimEnd());
    const line = [proposal, "--chain " + chainId, "--outcome " + i, "--route " + side, "--size " + sizeText(v.size, coin.decimals), sameCases(s, args, c), "--bankroll " + money.bankroll, ...(purse.stock ? ["--asset-bankroll " + purse.stock] : []), ...SIZING.slice(1).flatMap((name) => (args[name] === undefined ? [] : ["--" + name + " " + String(args[name])])), ...(args.usd === undefined ? [] : ["--usd " + String(args.usd)]), ...(adds ? ["--allow-add"] : []), ...(typeof args.agent === "string" ? ["--agent " + args.agent] : [])].join(" "); // prettier-ignore
    console.log("QUEUE    npm run queue -- add " + line + planned() + ' --note "<why, in one plain sentence>"');
    console.log("TRY      npm run trade -- " + line + planned() + forAccount(whose && getAddress(whose)) + " --dry-run");
  });
  console.log("");
  reasons();
  console.log("The pools move. The trade itself looks again at the prices of its moment with these same numbers, and is refused when it is not worth it any more.");
}
