/**
 * `npm run group -- <link> [--numbers <file> --bankroll 20]`
 *
 * Everything that came with one link in one table: a contest, a question that is spread over several markets, a session with one market
 * for each option. Sends nothing.
 *
 * Nobody can judge 98 markets from 98 reports. Here every market has one line, and what is true for all of them is said once. With a file
 * of numbers (group-file.ts) it finds the trades that bring the most over all of these markets under one bankroll. Every complete set
 * above them is made once, all trades together may lose only a part of the bankroll, and a question that is spread over several markets
 * is one bet, because only one of all its options wins.
 */
import "./env.js";
import { getAddress, type Address, type PublicClient } from "viem";
import { meansTyped } from "./allowance.js";
import { getPublicClient } from "./clients.js";
import { CHAIN_SHORT, parseChainId } from "./config.js";
import { contestCalled } from "./contests.js";
import { outcomeName, purseLines } from "./describe.js";
import { estimate, keyOf, limitsFrom, part, readCommand, readTyped, SIZING, takenAs, tooMany, type Side, type Typed } from "./estimate.js";
import { chanceOf, GROUP_LOOKS, readGroupFile, saidOf, thingOf, type Thing } from "./group-file.js";
import { about, apart, blind, calledIn, holdsAny, kindLines, marketTable, named, numbersHelp, OFF, once, optionTable, ranges, ROOM, stateLines, worthLines, type Row } from "./group-text.js";
import { endOf } from "./groups.js";
import { accountFrom, maxTotal, nothingToSpend, potOf, tradesIn, type ManyTrades, type Planned } from "./many-plan.js";
import { MarketRefError } from "./market-ref.js";
import { findGroup, groupOnList, optionsOf, type Group, type Member, type Option } from "./members.js";
import { cleanName, quoted } from "./names.js";
import { DUST } from "./path.js";
import { instead, nearer, nearness, table, whyNoTrade } from "./plan-text.js";
import { noPrice } from "./pools.js";
import { readScope } from "./scope.js";
import { botMode } from "./settings.js";
import { needsOf, readLine } from "./skill-files.js";
import { readSnapshots, whyNoNew, type MarketSnapshot } from "./snapshot.js";
import { outcomeWorth, readPart, short, tidy, tidySum } from "./view.js";
import { count, list } from "./words.js";

/** More trades at once are not better: each one costs gas and has to be looked after. */
const MOST = 5;
/** So many reasons are told; nobody reads a hundred. */
const REASONS = 12;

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

const args = typed(() => readCommand(process.argv.slice(2), { values: [...SIZING, "numbers", "weight", "parent-value", "unit-value", "max-total", "usd", "account", "expect-account"], flags: ["use-held", "dry-run"] }));
const ref = args._.join(" "), unattended = botMode() === "budget", chain = typed(() => (args.chain === undefined ? undefined : parseChainId(args.chain as string))), rpc = args.rpc as string | undefined;
if (!ref) stop(usage(), 2);
// a name on the list can have several words, and anything else is one
if (args._.length > 1 && !typed(() => groupOnList(ref, chain, readScope()))) stop(tooMany(args)!, 2);
const account = typed(() => accountFrom(args)), share = typed(() => (meansTyped(args, unattended), limitsFrom(args, 1, unattended), maxTotal(args, unattended)));
/** what was said for all markets */
const common = { weight: args.weight, parentValue: args["parent-value"], unitValue: args["unit-value"] } as Pick<Typed, "weight" | "parentValue" | "unitValue">;
const file = typed(() => {
  for (const option of ["weight", "parent-value", "unit-value"]) if (args[option] !== undefined) part(option, String(args[option]));
  if (args.numbers !== undefined) return readGroupFile(fileText(String(args.numbers)));
  if (Object.values(common).some((x) => x !== undefined)) throw new Error("--weight, --parent-value and --unit-value are about your numbers, and there are none: give them too, --numbers <file>.");
  return undefined;
});

try {
  await run();
} catch (e) {
  stop((file ? "Nothing was planned: " : "The group could not be shown: ") + (e as Error).message.split("\n")[0], 1);
}

function fileText(name: string): string {
  try {
    return readTyped(name);
  } catch (e) {
    throw new Error("The file " + name + " could not be read (" + (e as Error).message.split(",")[0] + "): give its whole path.");
  }
}

function usage(): string {
  const all = new Map<string, { line: string; n: number }>();
  for (const { group, active, chain, ref } of typed(() => readScope()))
    if (group && active) all.set(chain + " " + group.id, { line: "npm run group -- " + ref + " --chain " + chain + "   " + quoted(group.name), n: (all.get(chain + " " + group.id)?.n ?? 0) + 1 });
  return [
    "usage: npm run group -- <link> [--numbers <file> --bankroll 20]",
    "       <link> stands for several markets: a contest, a question in several parts, a session.",
    "       The file has your numbers, by the names or numbers that the table shows: " + GROUP_LOOKS,
    ...(all.size ? ["On the bot's list:", ...[...all.values()].map((g) => "  " + g.line + ", " + count(g.n, "market"))] : ["The bot's list has no group."]),
  ].join("\n");
}

/** A group as it was read. */
interface Seen {
  group: Group;
  rows: Row[];
  /** those that could not be read, and why */
  lost: Array<{ n?: number; address: Address; why: string }>;
  /** the question that all of them ask, with <name> for what is different */
  shared?: string;
  /** of one question that is spread over all of these markets: its options */
  options?: Option[];
}

async function run(): Promise<void> {
  const group = await findGroup(ref, { chain, rpc }).catch((e: Error) => stop(e.message, e instanceof MarketRefError && !e.later ? 2 : 1)), client = getPublicClient(group.chainId, rpc) as PublicClient;
  const read = await readSnapshots(client, group.chainId, group.members.map((m) => m.address), account ? { account } : {});
  const good: Array<{ m: Member; s: MarketSnapshot }> = [], lost: Seen["lost"] = [];
  group.members.forEach((m, i) => ((s) => (s instanceof Error ? lost.push({ ...m, why: s.message }) : s.kind === "market" && good.push({ m, s })))(read[i]));
  if (!good.length) stop("None of the markets of this group can be shown. " + (lost[0]?.why ?? ""), 1);
  const names = apart(good.map((x) => x.s.name)), rows = good.map(({ m, s }, i): Row => ({ n: m.n, name: names.short[i], s, active: m.active }));
  // every part of an opportunity asks the same question, and its options are what is told apart
  const first = /^opportunity:(0x[0-9a-f]{40})$/i.exec(group.id)?.[1], seen: Seen = first ? { group, lost, rows: rows.map((r, i) => ({ ...r, n: i + 1 })), options: optionsOf(rows.map((r) => r.s.path), getAddress(first)) } : { group, lost, rows, shared: names.shared };
  heading(seen);
  if (file) await plan(client, seen, file);
  else show(seen);
  if (lost.length) console.log(""), block("MISSING", lost.map((m) => (m.n && !first ? m.n + " " : "") + m.address + ": " + m.why));
}

function heading({ group, rows, shared, options }: Seen): void {
  const [{ s }] = rows, contest = group.id.startsWith("deep:") ? contestCalled(group.id.slice(5)) : undefined, note = group.note ?? (contest && endOf(contest));
  block("GROUP", [
    quoted(group.name, 160) + ": " + (options ? "one question, spread over " : "") + count(group.members.length, "market") + " on " + CHAIN_SHORT[group.chainId] + ", in " + s.root.symbol + ".",
    ...(options ? (cleanName(group.name) === s.name ? [] : ["The question: " + quoted(s.name, 400)]) : shared ? ["Each of them asks: " + quoted(shared, 400)] : []),
    ...(note ? [note] : []),
    ...(group.listed ? [] : ["It is not on the bot's list as a group, and only a market on that list can be queued. A person puts all of it there with: npm start"]),
  ]);
}

/** All of it, for whoever has no numbers yet. */
function show({ group, rows, options }: Seen): void {
  const shown = rows.filter((r) => r.active || holdsAny(r.s)), off = rows.filter((r) => !shown.includes(r)), { wallet, root } = rows[0].s;
  console.log("");
  if (options) {
    kindLines([rows[0]]).forEach((l) => console.log(l));
    block("IN ALL", ["Only one of the options of all parts can win, so all of them together are one bet with one limit. One token of that option pays 1 " + root.symbol + " in the end, whichever part it is in, and below a price is the chance of that."]);
    console.log("");
    block("PARTS", rows.map(({ s }, i) => {
      const up = s.above[s.above.length - 1], where = rows.findIndex((r) => r.s.market === up?.market);
      return i + 1 + "  " + s.market + "  options " + ranges(options.filter((o) => o.part === i && !o.other).map((o) => o.n)) + (up ? ", if " + outcomeName(s.path.levels[s.path.levels.length - 2], up.slot) + " wins in " + (where < 0 ? up.market : "part " + (where + 1)) : "");
    })); // prettier-ignore
    stateLines(rows, unattended, "part").forEach((l) => console.log("         " + l));
    console.log("\nOPTIONS  with the numbers that the question's own page gives them");
    optionTable(options, rows.map((r) => r.s)).forEach((l) => console.log(l));
  } else {
    kindLines(shown.length ? shown : rows).forEach((l) => console.log(l));
    block("WORTH", worthLines(rows));
    console.log("\nMARKETS  " + (group.listed ? "with their numbers on the bot's list" : "without numbers: only the bot's list gives them some that stay"));
    if (shown.length) marketTable(shown).forEach((l) => console.log(l));
    block("STATE", [...stateLines(shown, unattended), ...(off.length ? [count(off.length, "more market") + (off.length === 1 ? " is" : " are") + " not traded any more, and the wallet holds nothing there" + (group.listed ? ": " + ranges(off.map((r) => r.n!)) : "") + "."] : [])]);
  }
  console.log("");
  if (wallet) {
    const above = rows.some((r) => r.s.path.levels.slice(0, -1).some((l) => l.tokens.some((t) => wallet.held(t) > DUST)));
    const [has, ...more] = purseLines(group.chainId, wallet, [root]);
    block("WALLET", [has + "." + (rows.some((r) => holdsAny(r.s)) ? "" : " It holds nothing of these markets.") + (above ? " It has tokens of the markets above them: npm run portfolio shows those." : ""), ...more.map((l) => l[0].toUpperCase() + l.slice(1) + ".")]);
  }
  const look = "npm run market -- <address> --chain " + group.chainId + " shows one of them with its rules and its pools.";
  if (!rows.some((r) => r.active && !whyNoNew(r.s, unattended))) return block("NEXT", ["Nothing new can be bought in any of them now, for the reasons above.", look]);
  // one question in several parts asks for one kind of number only, and the text about groups says which
  console.log(readLine(["group", ...(options ? [] : rows.flatMap((r) => (r.active ? needsOf(r.s.type, r.s.above.length > 0) : [])))]));
  block("NEXT", [look, ...numbersHelp(rows, !!options), "npm run group -- " + ref + (chain ? " --chain " + chain : "") + " --numbers <file> --bankroll <how much " + root.symbol + ">"]);
}

// ---------------------------------------------------------------- the trades

/** What the file says of one market, in the form that `plan` takes. */
interface Given {
  row: Row;
  numbers: Typed;
}
/** The numbers of the file for single markets. What is wrong goes into `wrong`, all of it at once. */
function forMarkets({ rows, lost }: Seen, said: ReadonlyArray<[string, unknown]>, wrong: string[]): Given[] {
  const called = calledIn(rows), things = [...rows.map((r): Thing => ({ n: r.n, names: [r.name, cleanName(r.name, ROOM), r.s.name], address: r.s.market })), ...lost.map((m) => ({ ...m, names: [] }))], had = new Map<Row, string>();
  const given = said.flatMap(([key, value]): Given[] => {
    let row: Row | undefined;
    try {
      const i = thingOf(key, things, "market");
      if (i >= rows.length) throw new Error("The market " + things[i].address + " cannot be read, so leave it out: " + lost[i - rows.length].why);
      row = rows[i];
      if (had.has(row)) throw new Error("it is in the file twice, as " + short(had.get(row)!) + " and as " + short(key) + ": give it once.");
      had.set(row, key);
      return [{ row, numbers: saidOf(value, row.s, common) }];
    } catch (e) {
      wrong.push((row ? called(row) + ": " : "") + (e as Error).message);
      return [];
    }
  });
  const idle = [["--parent-value", common.parentValue], ["--unit-value", common.unitValue]].filter(([, x]) => x !== undefined).map(([option]) => option!);
  if (idle.length && given.length && !given.some((g) => g.row.s.above.length)) wrong.push("None of these markets hangs on another one, so there is nothing above them: leave " + list(idle) + " out.");
  return given;
}
/** The numbers of the file for the options of one question, as the numbers for its parts. */
function forOptions({ rows, options }: Seen, said: ReadonlyArray<[string, unknown]>, wrong: string[]): Given[] {
  const outcome = (o: Option) => rows[o.part].s.outcomes[o.slot], things = options!.map((o): Thing => ({ n: o.n, names: [outcome(o), cleanName(outcome(o), ROOM)] })), had = new Map<Option, number>();
  if (common.parentValue !== undefined || common.unitValue !== undefined) wrong.push("Every number here is the chance that the option wins in the end, with everything above it: leave --parent-value and --unit-value out.");
  for (const [key, value] of said) {
    let o: Option | undefined;
    try {
      o = options![thingOf(key, things, "option")];
      if (had.has(o)) throw new Error("it is in the file twice: give it once.");
      had.set(o, 0);
      had.set(o, chanceOf(value));
    } catch (e) {
      wrong.push((o ? "Option " + o.n + " " + quoted(outcome(o), ROOM) + ": " : "") + (e as Error).message);
    }
  }
  const sum = [...had.values()].reduce((a, x) => a + x, 0);
  if (sum > 1.000001) wrong.push("Your chances add up to " + tidySum(sum) + ", and only one of all options can win: they have to add up to 1 at most.");
  return rows.flatMap((row, i) => {
    const { s } = row, mine = [...had].filter(([o]) => o.part === i);
    return mine.length ? [{ row, numbers: { own: mine.map(([o, x]) => keyOf(o.slot, s.outcomes) + "=" + x).join(","), weight: common.weight, ...(s.above.length ? { absolute: true } : {}) } }] : [];
  });
}

/** What is said of the tokens above has to be there, and to be possible: they come out of the same complete sets. */
function checkAbove({ rows }: Seen, given: readonly Given[], wrong: string[]): void {
  const lacks = blind(given.map((g) => ({ ...g, s: g.row.s }))).filter((g) => g.numbers.parentValue === undefined && !g.numbers.absolute);
  if (lacks.length) wrong.push(about(lacks.map((g) => g.row), rows) + worthLines(rows).join("\n    "));
  const sets = new Map<string, Map<string, number>>(), called = calledIn(rows);
  for (const { row, numbers: { parentValue: x } } of given) // prettier-ignore
    try {
      if (x === undefined) continue;
      const { s } = row, set = s.path.levels[0].market + s.path.levels.length, worth = readPart(x);
      sets.set(set, (sets.get(set) ?? new Map<string, number>()).set(s.own.address, worth));
    } catch (e) {
      wrong.push(called(row) + ": \"parentValue\": " + (e as Error).message);
    }
  for (const by of sets.values()) {
    const sum = [...by.values()].reduce((a, x) => a + x, 0);
    if (sum > 1.02) wrong.push("The " + by.size + " different tokens that these markets are paid with are worth " + tidy(sum) + " together by your word (\"parentValue\"). One complete set makes one of each, so together they pay 1 at most.");
  }
}

interface Mine extends Planned {
  row: Row;
}
async function plan(client: PublicClient, seen: Seen, said: ReadonlyArray<[string, unknown]>): Promise<void> {
  const { rows, options } = seen, { symbol } = rows[0].s.root, called = options ? (r: Row) => "part " + r.n : calledIn(rows), wrong: string[] = [], closed: Array<[Row, string[]]> = [], open: Mine[] = [];
  const given = (options ? forOptions : forMarkets)(seen, said, wrong), no_ = (why: string) => console.log("\nPLAN: no trade. " + why);
  if (!wrong.length) checkAbove(seen, given, wrong);
  if (!wrong.length)
    for (const { row, numbers } of given) {
      const { s } = row, no = row.active ? whyNoNew(s, unattended) : OFF;
      if (no) closed.push([row, [no]]);
      else
        try {
          if (options && s.above.length && !s.boards[1].best.some(Boolean)) throw new Error("its pools are against tokens of the part above, so a price there is no chance to win in the end. Plan it by itself: npm run plan -- " + s.market + " --chain " + s.chainId);
          open.push({ row, name: called(row), s, numbers, e: estimate(s, numbers) });
        } catch (e) {
          wrong.push(called(row) + ": " + (e as Error).message);
        }
    }
  if (wrong.length) stop("Nothing was planned. This has to be changed:\n  " + wrong.join("\n  "), 2);

  const noun = options ? "part" : undefined, left = once(closed, rows, noun), aside = () => left.length && (console.log(""), block("LEFT OUT", left));
  if (!open.length) return aside(), no_("Nothing new can be bought in any of the markets that you have numbers for.");
  const frame = { args, account, unattended, share, group: rows.map((r) => r.s.market), oneBet: !!options, brief: true }, pot = await potOf(client, open, frame);
  if (pot.lacks) stop("Nothing was planned. " + pot.lacks.why, pot.lacks.code);
  console.log("");
  block("LIMITS", [...pot.lines, ...(options ? ["All parts of this question count as one bet there."] : [])]);
  block("NOTE", [...once(open.map((o) => [o.row, o.e.notes]), rows, noun), ...pot.money.notes]);
  const empty = nothingToSpend(pot, symbol), trades = empty ? undefined : await tradesIn(client, open, pot, frame, MOST);
  numberTable(seen, open, trades);
  for (const o of open) for (const side of o.e.sides) (await instead(client, o.s, side)).forEach((l, i) => console.log(i ? l : l.replace(/^SETS {5}/, "SETS     In " + o.name + ": ")));
  aside();
  if (!trades) return no_(empty!);
  if (!trades.taken.length) return no_(whyNoTrade(trades.left, "None of the " + count(trades.left.length, "bet") + " that these pools allow is worth it with your numbers. The reasons are above."));
  console.log("\n" + trades.lines.join("\n") + "\n");
  if (options) console.log("In these commands an option has the number that it has in its own part.");
  console.log("The pools move. Each trade looks again at the prices of its moment with these same numbers, and is refused when it is not worth it any more.");
}

/** Every number of the file next to its price, with what comes of it, and below it why nothing does. */
function numberTable({ rows, options }: Seen, open: readonly Mine[], trades: ManyTrades | undefined): void {
  const said = open.flatMap((o, i) => o.e.sides.flatMap((side) => side.typed.flatMap((x, slot) => (x === undefined ? [] : [{ o, i, side, slot, x }])))), option = (o: Mine, slot: number) => options?.find((x) => rows[x.part] === o.row && x.slot === slot);
  type Bet = ManyTrades["left"][number]["l"]["bet"];
  const isAbout = (bet: Bet, slot: number) => bet.outcome === slot || bet.sells.includes(slot), why = new Map<string, [gain: number, edge: number]>();
  const comes = said.map(({ o, i, side, slot }) => {
    if (!trades) return "";
    // in a market with one number every bet is about it: UP is what DOWN leaves
    const mine = (bet: Bet) => !options || isAbout(bet, slot), nth = trades.taken.flatMap((t, n) => (trades.at(t.wish) === i && t.l.side === side && mine(t.l.bet) ? [n + 1] : []));
    if (nth.length) return "trade " + nth.join(", ");
    const best = trades.left.filter((x) => trades.at(x.wish) === i && x.l.side === side && mine(x.l.bet)).map((x) => ({ ...x, near: nearness(x.l) })).sort((a, b) => nearer(a.near, b.near))[0], x = option(o, slot);
    if (best) why.set((x ? x.n + " " + quoted(o.s.outcomes[slot], 40) : o.name) + ", " + best.l.id.replace(/^in .*?, (?=buying|making)/, "") + ": " + best.why, best.near);
    return "no trade";
  });
  const pools = (side: Side, o: Mine) => (o.e.sides.length > 1 ? (side.board.wholePath ? ", for " + o.s.root.symbol : ", for tokens above") : "");
  console.log("");
  block("NUMBERS", once(open.map((o) => [o.row, o.e.sides.map((side) => "Yours were taken for " + takenAs(o.s, side, { ...o.numbers, parentValue: "what you say one is worth" }) + ". They count " + tidy(100 * side.view.weight) + "%, the prices the rest.")]), open.map((o) => o.row), options ? "part" : undefined));
  const head = ["#", options ? "option" : "name", ...(options ? [] : ["outcome"]), "price", "yours", "both together", ...(trades ? ["what comes of it"] : [])];
  table([head, ...said.map(({ o, side, slot, x }, k) => {
    const as = option(o, slot);
    return [String((options ? as?.n : o.row.n) ?? ""), quoted(options ? o.s.outcomes[slot] : o.row.name, ROOM), ...(options ? [] : [named(o.s, slot, 30) + pools(side, o)]), side.board.prices[slot] === undefined ? noPrice(side.board.pools[slot]) : tidy(side.board.prices[slot]!), tidy(x), ((w) => (w === undefined ? "" : tidy(w)))(outcomeWorth(side.view, slot)), ...(trades ? [comes[k]] : [])];
  })], options ? [1] : [1, 2, 6], "  ").forEach((l) => console.log(l)); // prettier-ignore
  const reasons = [...why].sort(([, a], [, b]) => nearer(a, b)).map(([text]) => text);
  if (reasons.length) console.log(["NO TRADE", ...reasons.slice(0, REASONS).map((l) => "  " + l), ...(reasons.length > REASONS ? ["  and " + (reasons.length - REASONS) + " more, all of them further from a trade than these"] : [])].join("\n"));
}
