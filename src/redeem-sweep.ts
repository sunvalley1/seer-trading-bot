/**
 * In which markets a wallet has something to cash in, and what that brings.
 *
 * toCollect() is what the rest of the bot asks: the queue's executor (`npm run queue -- execute` and `npm run queue -- redeem`), so that
 * winnings come in on the next pass after a market is settled without anybody having to remember them, and whoever tells a person that
 * something waits for them. Read-only: it finds, and `npm run redeem` sends.
 *
 * It looks at every market of which Seer's public index says that the wallet holds a token, at the bot's list, those included that
 * are closed for new trades, and at everything above them. One run of `redeem` goes all the way up from the market it is given, so
 * the lowest ones are named, and one above them only when nothing below leads to it. Tokens that lost are left alone: cashing them
 * in pays nothing and costs a fee. So is a market where the fee is more than what comes out: `npm run redeem` does it if asked.
 */
import { formatUnits, type Address, type PublicClient } from "viem";
import type { ChainId } from "./config.js";
import { feeOf, paidIn, wayUp, worthless as lost } from "./exits.js";
import { SAVINGS } from "./fund.js";
import { readApart } from "./many.js";
import { asRecorded } from "./market-state.js";
import { futarchyRedeemable } from "./futarchy.js";
import { tokenInfo, usdPerUnit } from "./money.js";
import { cleanName } from "./names.js";
import { DUST, pathOf, readStandings, type Held, type Path, type Standing } from "./path.js";
import { scopeFor } from "./scope.js";
import { holdingsOf, searchSeerMarkets } from "./seer-api.js";
import { readHoldings } from "./snapshot.js";
import { gasCost } from "./tx.js";
import { isNotNow } from "./unfinished.js";
import { setsGas } from "./ways-out.js";

export interface Redeemable {
  market: Address;
  name: string;
  /** What comes out of it in the end: the chain's money, or, where `conditional`, tokens of a market further up that is still open. */
  expected: number;
  conditional: boolean;
  /** what that is called: `sDAI`, or `"Ann" tokens of the market above` */
  coin: string;
}

const key = (a: Address) => a.toLowerCase();

/**
 * Markets that may hold something for this wallet. The index knows it from the tokens; when it does not answer, every market of the chain
 * whose answer is final is a candidate, by Seer's website, recorded or not. Those of the bot's list come first: hundreds of markets share
 * their tokens with another one, what comes first is the one that is named, and those on the list are the ones that the person knows.
 */
async function candidates(chainId: ChainId, wallet: Address): Promise<Address[]> {
  const list = scopeFor(chainId).filter((e) => e.kind === "market").map((e) => e.address);
  try {
    return [...list, ...(await holdingsOf(chainId, wallet)).holdings.flatMap((h) => h.market ?? [])];
  } catch (index) {
    const settled = await searchSeerMarkets(/^/, { chainId }).catch((site: Error) => {
      throw new Error((index as Error).message + ", and " + site.message);
    });
    return [...list, ...settled.filter((m) => (m.payoutReported || m.finalizeTs * 1000 <= Date.now()) && m.wrappedTokens?.length).map((m) => m.id)];
  }
}

/**
 * `unread`: markets that are left out, with the reason as a sentence: nobody could judge them, or cashing in costs more than it
 * brings. `proposals`: the futarchy proposals of which the index says that the wallet holds something. What they pay is not in
 * `found`: futarchyRedeemable() tells it. Throws when nobody says what the wallet holds.
 */
export async function findRedeemable(client: PublicClient, chainId: ChainId, wallet: Address): Promise<{ found: Redeemable[]; worthless: string[]; unread: Array<{ market: Address; why: string }>; proposals: Address[] }> {
  const markets = [...new Map((await candidates(chainId, wallet)).map((m) => [key(m), m])).values()];
  const read = await readApart(markets, (some) => readStandings(client, chainId, some));
  const unread = read.flatMap((s, i) => (s instanceof Error ? [{ market: markets[i], why: s.message }] : []));
  const fine = read.filter((s): s is Standing => !(s instanceof Error)), asked = (s: Standing) => s.levels[s.levels.length - 1];
  const ordinary = fine.filter((s) => asked(s).kind === "market").map((s) => asRecorded(pathOf(s)).path), proposals = fine.filter((s) => asked(s).kind === "futarchy").map((s) => asked(s).market);
  // each market above is one more, and of those with the same tokens the first is taken: they are one position
  const upTo = (p: Path, n: number): Path => ({ ...p, levels: p.levels.slice(0, n), ...(p.dead !== undefined && p.dead >= n ? { dead: undefined } : {}) }), ways = new Map<string, Path>();
  for (const p of ordinary) for (const [i, l] of p.levels.entries()) {
    const tokens = l.tokens.map(key).join();
    if (!ways.has(tokens)) ways.set(tokens, upTo(p, i + 1));
  }
  // the lowest come first, because what comes out of one goes into the one above it
  const paths = [...ways.values()].sort((a, b) => b.levels.length - a.levels.length);
  const { held } = await readHoldings(client, chainId, wallet, paths.flatMap((p) => p.levels.flatMap((l) => l.tokens)), paths.map((p) => p.collateral));

  /** what is left after the markets found so far */
  const left = new Map<string, bigint>(), get: Held = (t) => left.get(key(t)) ?? held(t);
  const found: Redeemable[] = [], worthless = new Set<string>(), prices = new Map<string, number>(), called = new Map<string, string>(), usual = SAVINGS[chainId];
  for (const root of new Set(paths.map((p) => p.collateral))) {
    prices.set(root, await feeOf(client, chainId, root));
    // on Gnosis a market can be made of the money of a group; without its name it is collected all the same
    called.set(root, key(root) === key(usual.address) ? usual.symbol : await tokenInfo(client, root).then((t) => cleanName(t.symbol, 40), () => "of its money"));
  }
  for (const p of paths) {
    const me = p.levels[p.levels.length - 1], ups = wayUp(p, get, p.levels.length - 1, () => false);
    // a market in between that leads here by itself comes later in the list
    if (ups[0]?.level === p.levels.length - 1) {
      const before = new Map([p.collateral, ...p.levels.flatMap((l) => l.tokens)].map((t) => [key(t), key(t) === key(p.collateral) ? 0n : get(t)])), after = new Map(before);
      for (const u of ups) if (u.kind === "redeem") {
        u.tokens.forEach((t, i) => after.set(key(t), after.get(key(t))! - u.amounts[i]));
        after.set(key(u.gives), after.get(key(u.gives))! + u.expect);
      }
      const money = after.get(key(p.collateral))!, top = ups[ups.length - 1], expected = Number(formatUnits(money || after.get(key(top.gives))! - before.get(key(top.gives))!, 18));
      // a token of a market above pays 1 at most, so this is the most that can come of it
      const fee = prices.get(p.collateral)! * ups.reduce((sum, u) => sum + (u.kind === "redeem" ? setsGas(u.slots.length) : 0), 0);
      if (fee > expected) {
        unread.push({ market: me.market, why: dearer(expected.toPrecision(2), fee / expected) });
        continue;
      }
      found.push({ market: me.market, name: me.name, expected, conditional: !money, coin: paidIn(p, money ? 0 : top.level, called.get(p.collateral)!) });
      for (const [t, amount] of after) if (t !== key(p.collateral)) left.set(t, amount);
    } else if (me.tokens.some((t) => get(t) > DUST) && lost(p, (t) => (me.tokens.includes(t) ? get(t) : 0n)).length) worthless.add(me.name);
  }
  return { found, worthless: [...worthless], unread, proposals };
}

/** What one run of `npm run redeem` brings in, from a market or from a futarchy proposal. */
export interface ToCollect {
  market: Address;
  name: string;
  /** in words: "8.0603 sDAI", and for a proposal both of its coins */
  expected: string;
  /** It comes to less than a cent, like what is left over when somebody has sold out of a proposal. It is collected like the rest, and nobody has to come back for it. */
  speck?: true;
  futarchy?: true;
}
/** `later`: something did not answer, and asking again can help. Without it there is nothing to wait for. */
export interface Missed {
  what: string;
  why: string;
  later: boolean;
}

/** In millions: a proposal is cashed in for each of its two coins, and each time it is one token that goes in. */
const PROPOSAL_GAS = 2 * setsGas(1);
const dearer = (brings: string, times: number) => "cashing in the " + brings + " it pays would cost " + times.toFixed(1) + " times as much in fees now";

/**
 * All that a wallet can cash in on a chain now, of ordinary markets and of futarchy proposals: the only place where that is worked out.
 * The proposals looked at are those of which the index says that the wallet holds something, those of the bot's list and `traded`, which
 * the bot has traded (the index can be silent), and the ones above each, whose tokens it pays. `redeem` goes on upwards by itself as long
 * as the one above is settled as well, so that one is named only where nothing below leads to it.
 * It does not throw: where one part does not answer, the others still do, and `missed` says what is not known.
 */
export async function toCollect(client: PublicClient, chainId: ChainId, wallet: Address, traded: readonly Address[] = []): Promise<{ found: ToCollect[]; worthless: string[]; missed: Missed[] }> {
  const found: ToCollect[] = [], missed: Missed[] = [], miss = (what: string, why: unknown, later?: boolean) => {
    const [text] = (why instanceof Error ? why.message : String(why)).split("\n");
    missed.push({ what, why: text, later: later ?? isNotNow(text) });
  };
  let worthless: string[] = [], held: Address[] = [], onList: Address[] = [];
  try {
    onList = scopeFor(chainId).filter((e) => e.kind === "futarchy").map((e) => e.address);
    const r = await findRedeemable(client, chainId, wallet);
    // the money that ordinary markets are made of is worth about a dollar, or less
    found.push(...r.found.map((x) => ({ market: x.market, name: x.name, expected: x.expected.toFixed(4) + " " + x.coin, ...(x.expected < 0.01 ? { speck: true as const } : {}) })));
    ({ worthless, proposals: held } = r);
    for (const u of r.unread) miss(u.market, u.why);
  } catch (e) {
    miss("which settled markets the wallet holds", e, true); // nobody has looked then, whatever the reason: that is never "nothing"
  }

  const asked = [...new Map([...held, ...onList, ...traded].map((p) => [key(p), p])).values()];
  const read = await readApart(asked, (some) => readStandings(client, chainId, some)).catch((e: Error) => asked.map(() => e));
  // each one with those above it, the lowest first: what comes out of one goes into the one above it
  const each = new Map<string, { market: Address; pays: boolean; ups: Address[] }>();
  read.forEach((s, n) => {
    if (s instanceof Error) return miss("the futarchy proposal " + asked[n], s);
    const { levels, dead = levels.length } = asRecorded(s).path;
    levels.forEach((l, i) => {
      const settled = levels.slice(0, i).reverse(), open = settled.findIndex((up) => !up.payouts);
      each.set(key(l.market), { market: l.market, pays: i < dead && !!l.payouts?.some((x) => x > 0n), ups: (open < 0 ? settled : settled.slice(0, open)).map((up) => up.market) });
    });
  });
  const above = new Set<string>(), gas = each.size ? gasCost(client, chainId, BigInt(Math.ceil(PROPOSAL_GAS * 1e6))).then((g) => g.usd, () => undefined) : undefined;
  for (const p of [...each.values()].sort((a, b) => b.ups.length - a.ups.length)) {
    if (!p.pays || above.has(key(p.market))) continue;
    try {
      const r = await futarchyRedeemable(client, chainId, p.market, wallet);
      if (!r) continue;
      // where nobody says what a coin is worth, no fee is too much for it
      const usd = await Promise.all(r.brings.map(async ({ token, amount }) => amount * ((await usdPerUnit(client, chainId, token).catch(() => undefined))?.usd ?? Infinity))), worth = usd.reduce((a, x) => a + x, 0), fee = await gas;
      if (fee !== undefined && fee > worth) {
        miss("the futarchy proposal " + p.market, dearer(r.expected, fee / worth));
        continue;
      }
      found.push({ market: p.market, name: r.name, expected: r.expected, futarchy: true, ...(worth < 0.01 ? { speck: true as const } : {}) });
      p.ups.forEach((up) => above.add(key(up)));
    } catch (e) {
      miss("the futarchy proposal " + p.market, e);
    }
  }
  return { found, worthless, missed };
}
