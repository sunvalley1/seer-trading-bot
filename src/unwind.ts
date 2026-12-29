/**
 * `npm run unwind -- <market> [--chain 10] --expect-account 0x.. [--account 0x..] [--sell-only | --merge-only] [--sets <n>]
 *                     [--slippage 0.02] [--max-slippage 0.15] [--join | --no-join] [--dry-run | --yes]`
 *
 * Gets out of a position before its market is settled, the way that brings most: tokens are sold into their pools, or the missing
 * ones are bought back and complete sets go back into what they were made from, or some of both (ways-out.ts works it out). After a
 * market is settled `npm run redeem` does this, and this command then does the same.
 *
 * Nothing is sold or bought more than --max-slippage worse than at the pools' prices of the start. What does not go within that
 * stays in the wallet, and the command says so. --sets <n> takes a smaller step: at most n tokens of each outcome. --sell-only puts
 * no sets together, --merge-only sells nothing. When buying back needs more money than the wallet has, it goes in rounds, and the
 * sets of one pay for the next.
 *
 * A market that depends on another one was made from that one's tokens, and they are what comes back. Together with the other
 * outcomes, which are still in the wallet since they were made, they are complete sets of the market above. These go back too, up
 * to the money at the top, unless the wallet holds something else that depends on it (--join: in any case, --no-join: never).
 *
 * No rule for new trades is asked here: whoever is in a market that is closed, disputed or was taken from the list gets out.
 * Every step is counted by what its receipt says. --expect-account is required for --yes.
 *
 * It ends with 0 when something went, and when there is nothing to do: nothing is held, or only what would bring less than its own fee.
 * It ends with 1 when it did not work, with 2 when it was asked wrongly, and with 3 when nothing of what is held can go now: nobody
 * buys it, or only for less than --max-slippage allows.
 */
import "./env.js";
import type { Address } from "viem";
import { shareArg } from "./args.js";
import { getPublicClient, type Signer } from "./clients.js";
import type { ChainId } from "./config.js";
import { conditionsOf, outcomeName } from "./describe.js";
import { getDex, seerRouterAbi } from "./dex.js";
import { madeFrom } from "./estimate.js";
import { carryOut, cashIn, command, commandLine, dependents, feeOf, joinRule, MOST_CONFIRMATIONS, results, say, sayNotes, signerFor, stateLines, Stop, tried, upLines, upSteps, wayUp, Work, type Dependent, type JoinRule, type Step, type Tries } from "./exits.js";
import { ifFutarchy } from "./futarchy.js";
import { marketFromArgs } from "./market-ref.js";
import { asRecorded } from "./market-state.js";
import { quoted } from "./names.js";
import { goOn } from "./next-command.js";
import { DUST, type Held } from "./path.js";
import { swapFor } from "./pools.js";
import { readHoldings, readMarketSnapshot, tokensOf, type MarketSnapshot } from "./snapshot.js";
import { rightMarket } from "./send-trade.js";
import { seerRouter } from "./trade.js";
import { setsOf, USUAL, wayOut, type Leg, type WayOut } from "./ways-out.js";
import { count } from "./words.js";

const USAGE = "usage: npm run unwind -- <market> [--chain 10] --expect-account 0x.. [--account 0x..] [--sell-only | --merge-only] [--sets <n>] [--slippage 0.02] [--max-slippage 0.15] [--join | --no-join] [--dry-run | --yes]";
const key = (a: Address) => a.toLowerCase();
/** What a pool takes or gives for an outcome. */
const paidIn = (s: MarketSnapshot, { quote }: Leg) => (quote.order.pool.quote.address === s.root.address ? s.root.symbol : madeFrom(s));

/** The transactions of a way out, and what the wallet then has at least. */
function stepsOf(chainId: ChainId, s: MarketSnapshot, way: WayOut, account: Address, slippage: number, held: Held): { steps: Step[]; after: Held } {
  const { tokens } = s.path.levels[s.path.levels.length - 1], steps: Step[] = [], now = new Map<string, bigint>(), after: Held = (t) => now.get(key(t)) ?? held(t);
  const add = (t: Address, x: bigint) => void now.set(key(t), after(t) + x), name = (slot: number) => (slot === tokens.length - 1 ? "Invalid" : s.outcomes[slot]);
  const swap = (what: string, leg: Leg, size: bigint) => {
    const { slot, quote } = leg, { approve, atLeast, ...call } = swapFor(chainId, quote, account, slippage), { pool, side } = quote.order;
    add(approve.token, -approve.amount);
    add(side === "sell" ? pool.quote.address : pool.token.address, atLeast);
    steps.push({ ...call, label: what + " " + (Number(size) / 1e18).toFixed(2) + " " + name(slot).slice(0, 30), takes: [{ ...approve, what: (side === "buy" ? paidIn(s, leg) : name(slot)) + " -> " + (pool.venue === "univ4" ? "Uniswap v4" : getDex(chainId).name) + " router" }] });
  };
  for (const l of way.sells) swap("sell", l, l.quote.amountIn);
  for (const l of way.buys) swap("buy back", l, l.quote.amountOut);
  if (way.sets) {
    const router = seerRouter(chainId);
    tokens.forEach((t) => add(t, -way.sets));
    add(s.own.address, way.sets);
    // the router's first argument is the root's money, also when it pays in a token of the market above
    steps.push({ label: "merge " + say(way.sets) + " complete sets into " + madeFrom(s), address: router, abi: seerRouterAbi, functionName: "mergePositions", args: [s.root.address, s.market, way.sets], takes: tokens.map((token, slot) => ({ token, amount: way.sets, spender: router, what: name(slot) + " -> Seer Router" })) });
  }
  return { steps, after };
}

/** What a way out does, a line for each step, what these bring together, and then the way `up`. `fee`: 0 when nobody says what gas costs. */
function planLines(s: MarketSnapshot, way: WayOut, up: readonly string[], fee: number): string[] {
  const { path, root } = s, me = path.levels[path.levels.length - 1];
  const line = (what: string, l: Leg, size: bigint, price: bigint) => what + " " + say(size) + " " + outcomeName(me, l.slot, 50) + " for about " + say(price) + " " + paidIn(s, l) + " (" + (Number(price) / Number(size)).toFixed(4) + " each)";
  const lines = [
    ...way.sells.map((l) => line("sell", l, l.quote.amountIn, l.quote.amountOut)),
    ...way.buys.map((l) => line("buy back", l, l.quote.amountOut, l.quote.amountIn)),
    ...(way.sets ? ["put " + say(way.sets) + " complete sets together: " + say(way.sets) + " " + madeFrom(s)] : []),
  ];
  // what waits above may be from an earlier round, so its lines stand behind the sum
  const besides = way.unpriced && way.unpriced >= 0.0001 ? " Not counted in that: " + way.unpriced.toFixed(4) + " " + madeFrom(s) + ", on which nobody puts a price now." : "";
  // how many somebody takes at that price is only asked when they are there to be sold
  const atPrice = way.value !== undefined && way.above && way.above >= 0.00005 ? ", " + (way.above > 0.99 * way.value ? "all of it" : way.above.toFixed(4) + " of it") + " in tokens of the market above at their price now" : "";
  if (way.value === undefined && lines.length) lines.push("What that is worth is not known, because nobody puts a price on " + madeFrom(s) + " now.");
  if (way.value !== undefined && lines.length) {
    const other = way.other && (way.sets ? "Selling all of it would bring about " + way.other.value.toFixed(4) + "." : "With " + (way.other.sets ? say(way.other.sets) + " " : "") + "complete sets put together it would be about " + way.other.value.toFixed(4) + ".");
    lines.push((way.more ? "With what follows it, that is worth about " : "That is worth about ") + way.value.toFixed(4) + " " + root.symbol + (fee ? " after fees" : "") + atPrice + "." + (fee ? "" : " What the fees come to is not known now.") + besides + (other ? " " + other : ""));
  }
  // where nothing is to be done here itself, cashIn() tells the way up
  if (lines.length) lines.push(...up);
  if (way.note) lines.push(way.note);
  if (way.again) lines.push("That is this round. The next one goes on with what it brings.");
  return lines;
}

/** What stays, and why. A big market says the same of many outcomes, and that is one line then. */
function stayLines(s: MarketSnapshot, stays: WayOut["stays"]): string[] {
  const line = (x: WayOut["stays"][number]) => say(x.amount) + " " + outcomeName(s.path.levels[s.path.levels.length - 1], x.slot, 50) + ": " + x.why;
  return [...new Set(stays.map((x) => x.why))].flatMap((why) => {
    const same = stays.filter((x) => x.why === why);
    return same.length > 5 ? [...same.slice(0, 3).map(line), count(same.length - 3, "more outcome") + ", the same of each: " + why] : same.map(line);
  });
}
/** Nothing of what is held could go. The reason for each outcome was said before; this is what follows from it. */
function noWay(signer: Signer, s: MarketSnapshot, only: "sell" | "merge" | undefined): string {
  if (s.path.dead !== undefined && only !== "merge") return "NO WAY OUT. What this market depends on did not happen, so what is held pays nothing any more.";
  if (only) return "NO WAY OUT with --" + only + "-only. Without it " + (only === "merge" ? "what somebody buys is sold, too." : "complete sets are put together, too.");
  return "NO WAY OUT now. What is held pays when the market is settled, if its outcome does. Then: npm run redeem -- " + s.market + goOn(s.chainId, signer);
}
/** So many of the outcomes that are held are named, those with the most. */
const NAMED = 12;
/** So many rounds one command makes. A plan has at most four that pay for each other, and a second pool takes one more. */
const ROUNDS = 6;

await command("unwind", async () => {
  const { args, ref, dryRun } = commandLine(USAGE, { flags: ["sell-only", "merge-only"], values: ["sets", "slippage", "max-slippage"] }), only = args["sell-only"] ? "sell" : args["merge-only"] ? "merge" : undefined;
  const slippage = shareArg(args, "slippage", USUAL.slippage, 0.5), maxSlippage = shareArg(args, "max-slippage", USUAL.maxSlippage);
  if (args["sell-only"] && args["merge-only"]) throw new Stop("--sell-only and --merge-only exclude each other.", 2);
  const sets = Number(args.sets), cap = args.sets === undefined ? undefined : setsOf(sets);
  if (cap === 0n) throw new Stop("--sets needs a number of tokens above 0 after it: at most so many of each outcome go this time.", 2);

  const found = await marketFromArgs(ref, args), { chainId } = found;
  await ifFutarchy(found, args, async (c, id, proposal) => (await import("./futarchy-exec.js")).futarchyUnwind(c, id, proposal, args));
  const client = getPublicClient(chainId, args.rpc as string | undefined), read = () => readMarketSnapshot(client, chainId, found.address, { leaving: true });
  let s = await read();
  const right = dryRun ? undefined : rightMarket(s, args.rpc as string | undefined);
  right?.catch(() => {}); // it is heard below, when something is to be sent
  const lowest = s.path.levels.length - 1, money = s.root, readPath = async () => (await read()).path;
  console.log("MARKET   " + s.name);
  console.log("         " + found.link);
  conditionsOf(s.path).forEach((c, i) => console.log((i ? "         and only if " : "ONLY IF  ") + c));
  stateLines(s.state, s.path).forEach((l, i) => console.log((i ? "" : "STATE").padEnd(9) + l));

  const signer = await signerFor(chainId, args, true);
  try {
    const account = signer.address, tokens = tokensOf(s.path), work = new Work(client, chainId, signer, await readHoldings(client, chainId, account, s.path.levels.flatMap((l) => l.tokens), [s.path.collateral]));
    const end = (path: MarketSnapshot["path"], verb = "brought back") => {
      if (work.sent) results(work, path, money, verb, verb === "brought back");
      else console.log(tried(args, signer));
    };
    if (s.path.levels[lowest].payouts) {
      console.log("\nThis market is settled: its tokens are cashed in, not sold.");
      await cashIn({ work, path: s.path, read: readPath, args, money });
      return work.idle(dryRun) ? console.log("\nThe wallet holds nothing here that pays now.") : end(s.path, "redeemed");
    }

    // ---------------------------------------------------------------- what is held
    const me = s.path.levels[lowest], price = (slot: number) => s.boards.flatMap((b) => (b.prices[slot] === undefined ? [] : [b.prices[slot]!.toFixed(4) + " " + (lowest && b.quote.address === s.own.address ? "tokens of the market above" : b.quote.symbol)])).join(", or ");
    const mine = me.tokens.map((t, slot) => ({ slot, amount: work.held(t) })).filter((x) => x.amount > DUST), most = [...mine].sort((a, b) => (a.amount === b.amount ? a.slot - b.slot : a.amount > b.amount ? -1 : 1)), few = mine.length > NAMED ? most.slice(0, NAMED - 1) : mine;
    console.log("\nHELD" + (mine.length ? "" : "     nothing of this market itself"));
    for (const { slot, amount } of few) console.log("  " + say(amount).padStart(12) + " " + outcomeName(me, slot, 50).padEnd(54) + (s.boards.some((b) => b.pools[slot].length) ? "price " + (price(slot) || "unknown") : "no pool"));
    if (few.length < mine.length) console.log("  " + "".padStart(12) + " and " + count(mine.length - few.length, "more outcome") + ", at most " + say(most[few.length].amount) + " of each");
    let others: Dependent[] | undefined;
    try {
      others = await dependents(client, chainId, s.path, account);
    } catch {
      // only a hint, and the way up asks again
    }
    const below = others?.filter((x) => x.levels.has(lowest)) ?? [];
    if (below.length > 3) console.log("NOTE     The wallet also holds " + below.length + " markets that depend on this one, " + quoted(below[0].name, 70) + " among them. What comes back from them completes sets here, so leave those first. All of them: npm run portfolio -- --chain " + chainId + " --account " + account);
    else for (const d of below) console.log("NOTE     The wallet also holds " + quoted(d.name, 70) + ", which depends on this market. What comes back from it completes sets here, so leave that one first: npm run unwind -- " + d.market + goOn(chainId, signer));

    // ---------------------------------------------------------------- round after round
    const prices = new Map<string, number>(), fee = await feeOf(client, chainId, s.root.address), tries: Tries = { failed: 0 };
    let rule: JoinRule | undefined, way: WayOut;
    for (let round = 1; ; ) {
      way = await wayOut(client, chainId, s, work.held, { maxSlippage, slippage, only, cap, fee, prices, ...(work.asksForEach ? { mostCalls: MOST_CONFIRMATIONS } : {}) });
      const { steps, after } = stepsOf(chainId, s, way, account, slippage, work.held), { path, record } = asRecorded(s.path);
      rule = await joinRule(work, path, after, args, others);
      const ups = wayUp(path, after, lowest - 1, rule.join), up = upSteps(chainId, path, ups, record, money.symbol);
      const lines = planLines(s, way, upLines(path, ups, record, money.symbol), fee), stays = stayLines(s, way.stays);
      if (lines.length || (round > 1 && stays.length)) console.log("");
      lines.forEach((l, i) => console.log((i ? "" : round > 1 ? "ROUND " + round : "PLAN").padEnd(9) + l));
      sayNotes(rule, lines.length > 0);
      stays.forEach((l, i) => console.log((i ? "" : "STAYS").padEnd(9) + l));
      if (way.tooDear && !ups.length && !work.sent) throw new Stop("REFUSED  Nothing can be sold within " + Number((maxSlippage * 100).toFixed(1)) + "% of its pool's price, only for less. " + (work.offered ? "" : "Nothing was sent. ") + "Whoever accepts less says how much: --max-slippage 0.3 is 30%.", 3);
      if (!steps.length) break;
      await right;
      const done = await carryOut(work, steps, { then: up, tries, tokens, dryRun });
      if (dryRun && done) return end(s.path);
      if (done && (!way.again || ++round > ROUNDS)) break;
      s = await read();
    }

    // ---------------------------------------------------------------- the way up, with what really arrived
    await cashIn({ work, path: s.path, read: readPath, args, money, rule });
    if (work.idle(dryRun)) {
      const held = me.tokens.some((t) => work.held(t) > DUST);
      if (held && !way.stays.every((x) => x.little)) throw new Stop(noWay(signer, s, only), 3);
      return console.log("\nNothing to do: " + (held ? "what the wallet holds of this market would bring less than the fee for it." : "the wallet holds nothing of this market" + (lowest ? ", and nothing above it that goes back into money now." : ".")));
    }
    end(s.path);
    if (way.again && work.sent) console.log("\nMore can come back now, but one command makes at most " + ROUNDS + " rounds. Run the same command again: it goes on with what the wallet holds then.");
  } finally {
    signer.close();
  }
});
