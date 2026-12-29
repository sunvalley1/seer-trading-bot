/**
 * `npm run fleet -- <file.json> [--bankroll 20] [--max-total 0.5]`
 *
 * Several markets on one event, planned as the one position that they are. Sends nothing.
 *
 * Limits for each market do not add up. Four markets that all hang on one vote lose together when the vote is not held, and each of them
 * looked fine by itself. So what would decide all of them is said once, in the file, and counts in every market. All trades together may
 * lose only a part of the bankroll, with what the wallet holds there already. And at the end stands what all of it brings if that very
 * thing happens: a trade that keeps the outcome which wins then (complete sets less one outcome keep Invalid) is a hedge, any other is not.
 *
 * How the file has to look is in fleet-file.ts. The trades are found and chosen as in `plan` (together.ts), and the commands carry the
 * numbers along, with what decides all markets counted in, so that `trade` can judge each of them again.
 */
import "./env.js";
import { isAddressEqual, type PublicClient } from "viem";
import { meansTyped } from "./allowance.js";
import { getPublicClient } from "./clients.js";
import { CHAIN_SHORT, parseChainId } from "./config.js";
import { outcomeName, pathLine } from "./describe.js";
import { estimate, limitsFrom, readCommand, readTyped, SIZING, tooMany } from "./estimate.js";
import { endsOn, FILE_LOOKS, readFleet, typedOf, withCommon, type FleetMarket } from "./fleet-file.js";
import { accountFrom, maxTotal, nothingToSpend, potOf, tradesIn, type Planned } from "./many-plan.js";
import { MarketRefError, resolveMarket, type ResolvedMarket } from "./market-ref.js";
import { quoted } from "./names.js";
import { instead, leftLines, numberLines, whyNoTrade } from "./plan-text.js";
import { botMode } from "./settings.js";
import { readSnapshots, whyNoNew, type MarketSnapshot } from "./snapshot.js";
import type { Together, Wish } from "./together.js";
import { short, tidy } from "./view.js";
import { count, list } from "./words.js";

function stop(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}
/** What was typed is read here: a mistake in it ends the command with a sentence that shows the right form. */
function typed<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    return stop((e as Error).message, 2);
  }
}
const block = (head: string, lines: readonly string[]) => lines.forEach((l, i) => console.log((i ? "" : head).padEnd(9) + l));

const args = typed(() => readCommand(process.argv.slice(2), { values: [...SIZING, "max-total", "usd", "account", "expect-account"], flags: ["use-held", "dry-run"] })), [file] = args._, odd = tooMany(args), unattended = botMode() === "budget";
if (!file) stop("usage: npm run fleet -- <file.json> [--bankroll 20] [--max-total 0.5]\n       The file has your numbers for each market and what would decide all of them at once. The keys of a market are the options of npm run plan:\n       " + FILE_LOOKS, 2);
if (odd) stop(odd, 2);
const account = typed(() => accountFrom(args)), share = typed(() => (meansTyped(args, unattended), limitsFrom(args, 1, unattended), maxTotal(args, unattended)));

/** A market of the file, as it is now. */
interface Open extends Planned {
  found: ResolvedMarket;
  notes: string[];
  /** the outcome that wins when the common factor happens */
  ends?: number;
}

try {
  await fleet();
} catch (e) {
  stop("Nothing was planned: " + (e as Error).message.split("\n")[0], 1);
}

async function fleet(): Promise<void> {
  const { common, markets } = typed(() => {
    let text: string;
    try {
      text = readTyped(file);
    } catch (e) {
      throw new Error("The file " + file + " could not be read (" + (e as Error).message.split(",")[0] + "): give its whole path.");
    }
    return readFleet(text);
  });
  const name = (i: number) => "market " + (i + 1), wrong: string[] = [], end = (code: number) => stop("Nothing was planned. " + (code === 2 ? "This has to be changed in the file:" : "Try again in a few minutes:") + "\n  " + wrong.join("\n  "), code);

  const find = async ({ ref, chain }: FleetMarket) => resolveMarket(ref, { chain: chain ?? args.chain ? parseChainId(chain ?? (args.chain as string)) : undefined, rpc: args.rpc as string | undefined });
  const found = await Promise.all(markets.map((m) => find(m).catch((e: Error) => e)));
  found.forEach((f, i) => f instanceof Error && wrong.push(name(i) + ": " + f.message));
  if (wrong.length) end(found.some((f) => f instanceof Error && (!(f instanceof MarketRefError) || f.later)) ? 1 : 2);
  const all = found as ResolvedMarket[], { chainId } = all[0], client = getPublicClient(chainId, args.rpc as string | undefined) as PublicClient;
  all.forEach((f, i) => {
    if (f.kind === "futarchy") wrong.push(name(i) + ": it is a futarchy proposal, and each of those is planned by itself: npm run plan -- " + f.address + " --chain " + f.chainId);
    else if (f.chainId !== chainId) wrong.push(name(i) + ": it is on " + CHAIN_SHORT[f.chainId] + ", and " + name(0) + " is on " + CHAIN_SHORT[chainId] + ". One wallet balance pays for all trades here, so give each chain a file of its own.");
  });
  if (wrong.length) end(2);

  const read = await readSnapshots(client, chainId, all.map((f) => f.address), account ? { account } : {}), open: Open[] = [], closed: Array<{ name: string; found: ResolvedMarket; title: string; why: string }> = [];
  const first = read.find((s): s is MarketSnapshot => !(s instanceof Error) && s.kind === "market");
  read.forEach((s, i) => {
    try {
      if (s instanceof Error) throw s;
      if (s.kind !== "market" || !first) throw new Error("it is not a market that this command can plan.");
      if (!isAddressEqual(s.root.address, first.root.address)) throw new Error("it is paid in " + s.root.symbol + " and " + name(read.indexOf(first)) + " in " + first.root.symbol + ". One wallet balance pays for all trades here, so give each kind of money a file of its own.");
      const tokens = (x: MarketSnapshot) => x.path.levels[x.path.levels.length - 1].tokens[0], twin = open.find((o) => isAddressEqual(tokens(o.s), tokens(s))), no = whyNoNew(s, unattended);
      if (twin) throw new Error("it is " + twin.name + " once more: give it once.");
      if (no) return void closed.push({ name: name(i), found: all[i], title: s.name, why: no });
      // first as they were typed, so that a sentence about them names the numbers that somebody knows
      const said = typedOf(markets[i], s.outcomes), plain = estimate(s, said), ends = common && endsOn(markets[i], common, s.outcomes);
      const numbers = common && !markets[i].included ? withCommon(said, s.outcomes, s.type === "multi-select", common, ends!) : said, e = numbers === said ? plain : estimate(s, numbers);
      open.push({ name: name(i), found: all[i], s, numbers, e, notes: [...new Set([...plain.notes, ...e.notes])], ends });
    } catch (e) {
      wrong.push(name(i) + ": " + (e as Error).message);
    }
  });
  if (wrong.length) end(2);

  const marketOf = (o: { name: string; found: ResolvedMarket }, title: string, ...lines: (string | undefined)[]) => (console.log(""), block(o.name.toUpperCase(), [quoted(title, 300), o.found.link, ...lines.filter((l): l is string => !!l)]));
  const no_ = (why: string) => console.log("\nPLAN: no trade. " + why);
  console.log("FLEET    " + count(markets.length, "market") + " on one event, planned as one position (" + CHAIN_SHORT[chainId] + ")");
  if (!open.length) {
    for (const c of closed) marketOf(c, c.title, c.why);
    return no_("Nothing new can be bought in any of these markets now.");
  }
  if (common) {
    const by = new Map<string, string[]>();
    for (const o of open) by.set(outcomeName(o.s, o.ends!, 40), [...(by.get(outcomeName(o.s, o.ends!, 40)) ?? []), o.name]);
    block("COMMON", [short(common.label) + " happens in " + tidy(100 * common.chance) + "% of all cases by your word, and then " + list([...by].map(([wins, where]) => wins + " wins in " + list(where))) + ".", "Your numbers are for the other cases. Below and in the commands they have it in them" + (markets.some((m) => m.included) ? ", also those that you had counted it into yourself." : ".")]);
  }

  // ---- how much there is for all of it
  const frame = { args, account, unattended, share }, pot = await potOf(client, open, frame), { money, lacks } = pot, { symbol } = open[0].s.root;
  if (lacks) stop("Nothing was planned. " + lacks.why, lacks.code);
  block("LIMITS", pot.lines);
  if (money.notes.length) block("NOTE", money.notes);
  for (const o of open) {
    const above = pathLine(o.s.path);
    marketOf(o, o.s.name, above && "It counts only if: " + above);
    if (o.notes.length) block("NOTE", o.notes);
    for (const side of o.e.sides) [...numberLines(o.s, side, o.numbers, o.e.sides.length > 1), ...(await instead(client, o.s, side))].forEach((l) => console.log(l));
  }
  for (const c of closed) marketOf(c, c.title, "Left out. " + c.why);
  const empty = nothingToSpend(pot, symbol);
  if (empty) return no_(empty);

  // ---- the trades
  const { taken, left, at, lines } = await tradesIn(client, open, pot, frame, Math.max(5, open.length)), reasons = leftLines(left);
  console.log("");
  if (!taken.length) {
    reasons.forEach((l) => console.log(l));
    return no_(whyNoTrade(left, "None of the " + left.length + " bets that these pools allow is worth it with your numbers" + (reasons.length ? ". The reasons are above." : ": they say no more than the prices do.")));
  }
  console.log(lines.join("\n") + "\n");
  if (reasons.length) console.log(reasons.join("\n") + "\n");
  if (common) ifItHappens(common.label, taken, (wish) => open[at(wish)].ends!, symbol, pot.already > 0), console.log("");
  console.log("The pools move. Each trade looks again at the prices of its moment with these same numbers, and is refused when it is not worth it any more.");
}

/** What the trades bring when one thing decides all markets: a token of the outcome that wins then pays 1, and every other one nothing. */
function ifItHappens(label: string, taken: Together["taken"], ends: (w: Wish) => number, symbol: string, holds: boolean): void {
  const each = taken.map(({ wish, l, v }) => {
    const wins = ends(wish), kept = l.bet.keeps.includes(wins), brings = ((kept ? v.tokens : 0) - v.net) * (l.side.unit.ifTrue ?? 1);
    return { brings, text: (kept ? "keeps " : "does not keep ") + outcomeName(wish.s, wins, 40) + ", which wins then, and " + (brings < 0 ? "loses " : "gains ") + tidy(Math.abs(brings)) };
  });
  const sum = each.reduce((a, x) => a + x.brings, 0), above = taken.some((x) => x.wish.s.above.length);
  console.log("IF IT HAPPENS (" + short(label) + "), this plan " + (sum < 0 ? "loses " : "gains ") + tidy(Math.abs(sum)) + " " + symbol + ":");
  each.forEach((x, i) => console.log("  trade " + (i + 1) + " " + x.text));
  const but = [...(above ? ["everything that these markets depend on is taken as true"] : []), ...(holds ? ["what the wallet holds already is not in it"] : [])];
  if (but.length) console.log("  Here " + but.join(", and ") + ".");
}
