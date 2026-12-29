/**
 * A plan names several trades, and `trade` judges each of them alone when its turn comes, with the wallet as those before it have left
 * it. So every one of them has to pass then, take no more money than the plan said, and all together can lose no more than it said. The
 * queue looks at them before that, all of them while none is sent yet, and has to say the same. On made-up groups of markets under one
 * root; the books are kept here, by rules of their own. No network.
 */
import assert from "node:assert/strict";
import "./no-network.js";
import "./own-records.js";
import test from "node:test";
import { formatUnits, parseUnits, type Address, type PublicClient } from "viem";
import { meansOf, type Allowance } from "../src/allowance.js";
import { SEER_ADDRESSES, USD_FEEDS, VAULT_MONEY } from "../src/config.js";
import { getDex } from "../src/dex.js";
import { again, fillOf, freeOf, ownWorth, sizeText, takes, tradeFor } from "../src/entry.js";
import { estimate, limitsFrom, ownPays, type Typed } from "../src/estimate.js";
import { atRiskEach, atRiskNow } from "../src/exposure.js";
import { TIP_FLOOR } from "../src/market-view.js";
import { HOURS_OLD, keptTrade } from "../src/one-trade.js";
import { leavesOf, leftBy } from "../src/queued.js";
import { judge } from "../src/sizing.js";
import { readMarketSnapshot } from "../src/snapshot.js";
import { planTogether, type Wish } from "../src/together.js";
import { quoteBets } from "../src/trade.js";
import { betOf } from "../src/view.js";
import type { FakeChain } from "./fake-chain.js";
import { E18, fakeSeer, market, token, withPools, type FakeMarket, type FakePool } from "./fake-seer.js";

const ME: Address = "0x00000000000000000000000000000000000a11ce", ROOT = SEER_ADDRESSES[100].Collateral, big = (x: number) => parseUnits(x.toFixed(15), 18), num = (x: bigint) => Number(formatUnits(x, 18));

/** The same numbers for the same seed, so that a failure can be looked at again. */
function dice(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A pool in which x times y stays the same, as in every pool with even liquidity: whoever buys leaves it dearer. In whole tokens and whole money. */
interface Curve {
  token: Address;
  quote: Address;
  x: number;
  y: number;
}
/** Their quotes, up to the price limit that comes with every question. */
function quotesFrom(chain: FakeChain, curves: readonly Curve[]): FakeChain {
  const is = (a: string, b: string) => a.toLowerCase() === b.toLowerCase(), kept = 1 - 1e-4;
  const swap = (exact: "in" | "out") => (tokenIn: Address, tokenOut: Address, amount: bigint, limit: bigint) => {
    const c = curves.find((p) => (is(p.token, tokenIn) && is(p.quote, tokenOut)) || (is(p.token, tokenOut) && is(p.quote, tokenIn)));
    if (!c) return undefined;
    const buys = is(tokenOut, c.token), said = (Number(limit) / 2 ** 96) ** 2, now = Math.sqrt(c.y / c.x), end = Math.sqrt(c.token.toLowerCase() < c.quote.toLowerCase() ? said : 1 / said), size = Math.sqrt(c.x * c.y), [has, gives] = buys ? [c.y, c.x] : [c.x, c.y];
    if (buys ? end <= now : end >= now) return undefined;
    const most = size * (buys ? end - now : 1 / end - 1 / now), out = (goes: number) => (gives * goes) / (has + goes), asked = num(amount);
    if (exact === "in") return [big(out(Math.min(asked * kept, most))), 100];
    const comes = Math.min(asked, out(most));
    return [big((has * comes) / (gives - comes) / kept), 100];
  };
  return Object.assign(chain.table, { [getDex(100).quoter + ".quoteExactInputSingle"]: swap("in"), [getDex(100).quoter + ".quoteExactOutputSingle"]: swap("out") }), chain;
}

/** One root market and one to four under it, with prices, pools and somebody's numbers, all from one seed. `both`: some have pools against the root's money, too. `moving`: what is traded changes the price. */
function made(seed: number, both: boolean, moving: boolean) {
  const rnd = dice(seed), pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)], r4 = (x: number) => Number(x.toFixed(4));
  /** n numbers that add up to `sum` */
  const parts = (n: number, sum: number) => ((x) => x.map((v) => Math.max(0.002, r4((v / x.reduce((a, b) => a + b, 0)) * sum))))(Array.from({ length: n }, () => -Math.log(rnd() + 1e-9)));
  const width = 2 + Math.floor(rnd() * 3), top = parts(width, 0.97), many = 1 + Math.floor(rnd() * 4), alsoTop = rnd() < 0.3, holds: [bigint, bigint] = [10n ** 24n, 10n ** 24n], names = (k: number) => "ABCD".slice(0, k).split("");
  const markets: FakeMarket[] = [{ n: 1, outcomes: names(width) }], pools: FakePool[] = top.map((price, i) => ({ token: token(1, i), quote: ROOT, price, holds, ...(alsoTop && rnd() < 0.5 ? { takes: big(r4(1 + 20 * rnd())) } : {}) }));
  const weight = String(pick([0.5, 0.8, 1])), typed = new Map<number, Typed>(), values = new Map<number, string>(), say = (x: number[]) => x.map((p, i) => i + "=" + p).join(",");
  if (alsoTop) typed.set(1, { weight, own: say(parts(width, 0.98)) });
  for (let n = 2; n < 2 + many; n++) {
    const three = 2 + Math.floor(rnd() * 3), number = rnd() < 0.25, k = number ? 2 : three, slot = Math.floor(rnd() * width), prices = parts(k, pick([0.95, 0.98, 1.0, 1.05])), truth = parts(k, 0.98), against = both ? pick(["the token above", "the root's money", "both"]) : "the token above";
    markets.push(number ? { n, parent: 1, slot, outcomes: ["DOWN", "UP"], template: 1, high: 100n * E18 } : { n, parent: 1, slot, outcomes: names(k) });
    prices.forEach((p, i) => {
      const depth = rnd() < 0.6 ? { takes: big(r4(0.5 + 15 * rnd())) } : {};
      if (against !== "the root's money") pools.push({ token: token(n, i), quote: token(1, slot), price: Math.min(0.97, p), holds, ...depth });
      if (against !== "the token above") pools.push({ token: token(n, i), quote: ROOT, price: Math.min(0.97, Number((p * top[slot] * (0.9 + 0.2 * rnd())).toPrecision(4))), holds, ...depth });
    });
    if (!values.has(slot)) values.set(slot, String(r4(Math.min(0.97, top[slot] * pick([1, 1, 1.1])))));
    typed.set(n, { weight, own: number ? "1=" + truth[1] : say(truth), ...(against !== "the token above" || rnd() < 0.5 ? { parentValue: values.get(slot)! } : {}) });
  }
  const money = moving ? pick([3, 10, 30, 100, 400]) : 0, curves = moving ? pools.map((p): Curve => ((y) => ({ token: p.token, quote: p.quote, x: y / p.price, y }))((money * (0.3 + 1.4 * rnd())) / (p.quote === ROOT ? 1 : 0.5))) : undefined;
  return { markets, pools, typed, curves, bank: pick([20, 50, 100]), gasUsd: pick([1e-9, 1e-8, 4e-8]) };
}

/** The same markets where one of the root's money is $1.25 and gas costs so much. */
function inDollars(client: PublicClient, gasUsd: number): PublicClient {
  const money = ROOT.toLowerCase(), feed = USD_FEEDS[100]![VAULT_MONEY[100]![money].toLowerCase()].toLowerCase(), wei = BigInt(Math.round(gasUsd * 1e18)), tip = TIP_FLOOR[100]!, fees = { maxFeePerGas: wei, maxPriorityFeePerGas: tip };
  type Read = { address: Address; functionName: string };
  const says = ({ address, functionName }: Read) => (functionName === "convertToAssets" && address.toLowerCase() === money ? big(1.25) : address.toLowerCase() !== feed ? undefined : functionName === "decimals" ? 8 : [1n, 10n ** 8n, 0n, BigInt(Math.floor(Date.now() / 1000)), 1n]);
  return { ...client, readContract: async (asked: Read) => says(asked) ?? client.readContract(asked as never), estimateFeesPerGas: async () => fees, getBlock: async () => ({ ...(await client.getBlock()), baseFeePerGas: wei - tip }) } as unknown as PublicClient;
}
Object.assign(process.env, { BOT_MODE: "budget", MAX_TRADE: "1000", MAX_DAILY: "1000", BANKROLL_MAX: "1000" });

// In each of these groups a trade was planned that is refused when its turn comes, or that takes more than was said. What the bot has bought by then
// counts by the pools' prices and not by what it cost, and a token that was bought can complete a set of which the rest was left.
const WITH_BOTH = [706027911, 79024423, -455562080, 472922648, 1132319400, 1583238576, -14703626, -1848496253], AGAINST_THE_TOKEN_ABOVE = [-398799780, -489784755, -1193863351];
// The same because of what the bot does to a price itself: what it has bought counts by the price to which it has pushed it, and where the pools' prices are
// a part of what somebody thinks, the other outcomes of that market are worth less by then.
const WITH_BOTH_MOVING = [-1745810401, -1641571613, -698520964, -1537660852, 205405452, 1207495741, 2102931151], AGAINST_THE_TOKEN_ABOVE_MOVING = [22, 2894853, -1654308121, -544906899, 1303054247, 444516256, 1882114469, 518708496, 1726273591, 401733199];
/** In each of these a later trade lives from the sets of an earlier one, takes no new money and is worth less than MIN_TRADE, which is about new money. */
const LATER_AND_SMALL: Array<[number, boolean, boolean]> = [[5, false, false], [6, true, false], [15, false, true], [16, true, true]];
for (const [seed, both, moving] of [...[[WITH_BOTH, true, false], [AGAINST_THE_TOKEN_ABOVE, false, false], [WITH_BOTH_MOVING, true, true], [AGAINST_THE_TOKEN_ABOVE_MOVING, false, true]].flatMap(([seeds, ...how]) => (seeds as number[]).map((x) => [x, ...how] as [number, boolean, boolean])), ...LATER_AND_SMALL])
  test("every trade of a plan passes when its turn comes, and all of them cost what was said: " + (moving ? "pools that move, " : "") + "group " + seed, async () => {
    const { markets, pools, typed, curves, bank, gasUsd } = made(seed, both, moving), all = [...typed.keys()], has = new Map<string, bigint>([[ROOT.toLowerCase(), 100n * E18]]), at = (t: string) => has.get(t.toLowerCase()) ?? 0n;
    const add = (t: string, x: bigint) => (assert.ok(at(t) + x >= 0n, "more of " + t + " is used than there is"), has.set(t.toLowerCase(), at(t) + x)), purse = () => ({ of: ME, has: Object.fromEntries(has) });
    const world = () => (curves ? quotesFrom(withPools(fakeSeer(100, markets), 100, curves.map(({ token, quote, x, y }) => ({ token, quote, price: Number((y / x).toPrecision(12)), holds: [big(x), big(y)] })), purse()), curves) : withPools(fakeSeer(100, markets), 100, pools, purse())).client;
    /** so much more of the outcome is in its pool against this money, and so much less of the money; or the other way round */
    const moves = (n: number, slot: number, quote: Address, tokens: bigint, money: bigint) => curves?.filter((c) => c.token === token(n, slot) && c.quote === quote).forEach((c) => ((c.x += num(tokens)), (c.y += num(money))));
    const money: Allowance = { limitUsd: 1.25, usd: 1.25, gasUsd, cash: 100, bankroll: bank, one: 100, all: 100, notes: [], unattended: true }, limits = limitsFrom({ _: [] }, bank, true), related = (n: number) => ({ others: all.filter((m) => m !== n).map(market), together: [] });
    const look = async (client = world()) => ({ client, s: await Promise.all(all.map((n) => readMarketSnapshot(client, 100, market(n), { account: ME, leaving: true }))) });
    const { client, s } = await look(), sides = s.map((x, i) => estimate(x, typed.get(all[i])!).sides), risks = await atRiskEach(client, s, ME, all.map(related), sides.map(ownPays));
    const plan = await planTogether(client, s.map((x, i): Wish => ({ s: x, numbers: typed.get(all[i])!, sides: sides[i], atRisk: risks[i], name: "market " + all[i] })), { money, limits, total: 0.5 * bank });
    assert.ok(plan.taken.length, "no trade to look at");
    if (LATER_AND_SMALL.some(([x]) => x === seed)) assert.ok(plan.taken.some(({ l, v, t }) => t.newMoney === 0n && v.size * (l.side.unit.now ?? 1) * 1.25 < 0.45), "no small later trade to look at");
    const queued: Parameters<typeof leftBy>[0][number][] = [], seen = new Map<string, Promise<unknown>>();
    for (const { l, v, t: said, wish, adds } of plan.taken) {
      const n = Number(wish.name!.split(" ")[1]), { parentValue, ...own } = typed.get(n)!;
      const kept = await keptTrade(inDollars(client, gasUsd), { chainId: 100, address: market(n), kind: "market" }, { _: [], outcome: String(l.bet.outcome), route: l.bet.route, size: sizeText(v.size, 18), bankroll: String(bank), ...(n === 1 ? {} : { pools: l.side.board.wholePath ? "root" : "parent" }), ...own, ...(parentValue ? { "parent-value": parentValue } : {}), ...(adds ? { "allow-add": true } : {}) } as Parameters<typeof keptTrade>[2], ME, { later: leftBy(queued, 100), moved: 1.1, seen });
      assert.ok(kept.amount <= num(said.newMoney) + 1e-9, l.id + " is queued as " + kept.amount + ", and the plan said " + num(said.newMoney));
      queued.push({ chain: 100, market: market(n), root: kept.root, leaves: leavesOf(kept) });
    }
    let took = 0;
    for (const { wish, l, v, t: said } of plan.taken) {
      const n = Number(wish.name!.split(" ")[1]), now = await look(), s = now.s[all.indexOf(n)], side = estimate(s, typed.get(n)!).sides.find((x) => x.board.wholePath === l.side.board.wholePath)!, { board } = side, bet = betOf(l.bet.route, l.bet.outcome, board.prices)!;
      // as trade does it
      const atRisk = await atRiskNow(now.client, s, ME, related(n), ownPays([side])), free = freeOf(s.path, s.wallet!.held, atRisk.below), t = takes(s, board, bet, parseUnits(sizeText(v.size, 18), 18), free), [q] = await quoteBets(now.client, 100, board, [{ bet, size: t.size }]);
      const verdict = judge(tradeFor(s, side, bet, again(limits), meansOf(money, s, free, atRisk), t.size)!, fillOf(s, board, q, t, { own: ownWorth(side), moved: HOURS_OLD }));
      assert.ok(verdict.ok, l.id + ", size " + v.size + ", of the plan " + plan.taken.map((x) => x.l.id + " " + x.v.size).join("; ") + ". " + verdict.why);
      assert.ok(t.newMoney <= said.newMoney + 10n ** 10n, l.id + " takes " + num(t.newMoney) + ", and the plan said " + num(said.newMoney));
      // the books: complete sets of the root for what is missing of the token above, and then the bet
      const { parent, slot, outcomes } = markets.find((m) => m.n === n)!, own = parent ? token(1, slot!) : ROOT, sets = !parent || (board.wholePath && bet.route === "direct") ? 0n : t.size - (free(own) < t.size ? free(own) : t.size), pays = board.wholePath ? ROOT : own;
      add(ROOT, -sets);
      for (let i = 0; sets && i <= markets[0].outcomes.length; i++) add(token(1, i), sets);
      if (bet.route === "direct") add(pays, -t.size), add(token(n, bet.outcome), q.legs[0].amountOut), moves(n, bet.outcome, pays, -q.legs[0].amountOut, t.size);
      else {
        add(own, -t.size);
        for (let i = 0; i <= outcomes.length; i++) add(token(n, i), t.size);
        q.legs.forEach((leg, i) => (add(token(n, bet.sells[i]), -t.size), add(pays, leg.amountOut), moves(n, bet.sells[i], pays, t.size, -leg.amountOut)));
      }
      took += num(parent && !(board.wholePath && bet.route === "direct") ? sets : t.size);
    }
    assert.ok(took <= plan.needs + 1e-6, "they took " + took + ", and the plan said at most " + plan.needs);
    // every answer of the root, and in each market under it the answer that pays least; the last one is Invalid
    const worst = Math.min(...[...markets[0].outcomes, "Invalid"].map((_, up) => num(at(ROOT)) + num(at(token(1, up))) + markets.slice(1).filter((m) => m.slot === up).reduce((a, m) => a + Math.min(...[...m.outcomes, "Invalid"].map((_, i) => num(at(token(m.n, i))))), 0)));
    assert.ok(100 - worst <= plan.atWorst + 1e-6, "they can lose " + (100 - worst) + ", and the plan said at most " + plan.atWorst);
  });
