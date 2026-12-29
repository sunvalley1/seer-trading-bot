/**
 * `npm run trade -- <link> --chain 100 --outcome 1 --route split --size 10 [--own ...] [--dry-run | --yes]`
 *
 * Makes ONE trade in ONE market: the only command that opens a position or adds to one.
 *   --route direct  buys the outcome in its own pool with `--size` of the money
 *   --route split   makes `--size` complete sets and sells every other outcome that has a pool
 *   --route fade    makes `--size` complete sets and sells only this outcome: a bet against it
 *
 * With the numbers behind the trade (--own, --pd, ... as `plan` reads and prints them) it is judged again by the same functions, at
 * the prices of this moment, and refused when it is not worth it any more. Without them only what holds for every trade is checked:
 * the fill, the gas and the limits in dollars.
 *
 * A market that hangs on others is paid with a token of the one above it. What of it is missing comes out of complete sets that are
 * made first, level by level (see entry.ts), unless its pools are against the root's money itself. Before anything is sent this says
 * what new money leaves the wallet and which way it takes.
 *
 * Who signs depends on BOT_MODE (settings.ts): in approve mode you confirm every transaction in your own browser wallet, in budget
 * mode the agent's own key signs, within MAX_TRADE and MAX_DAILY (limits.ts).
 *
 * The whole sequence, permissions included, is run against the chain as it is now before anything is sent, and a trade that would fail
 * half-way is refused as a whole; nobody can switch that off. Each swap may bring at most --slippage less than its quote, or it fails.
 * Nothing is sent without --yes. It ends with 0 when it is done or the dry run found nothing in the way, 1 when the network or the
 * wallet was not there, 2 for a wrong command, 3 when it was refused and nothing was sent, 4 when another command is sending from
 * this wallet, and 7 when something was sent and the trade did not get to its end.
 */
import "./env.js";
import { formatUnits, getAddress, isAddress, isAddressEqual, type Address, type PublicClient } from "viem";
import { shareArg, walletArg } from "./args.js";
import { getPublicClient } from "./clients.js";
import { CHAIN_SHORT } from "./config.js";
import { holdingLines, outcomeName, purseLines } from "./describe.js";
import { getDex, seerRouterAbi } from "./dex.js";
import { workOf, type Takes } from "./entry.js";
import { betTitle, doneLine, payLines, say } from "./entry-text.js";
import { readCommand, toleranceFrom, tooMany } from "./estimate.js";
import { command, signerFor, Stop, Work, type Step } from "./exits.js";
import { ifFutarchy } from "./futarchy.js";
import { marketFromArgs } from "./market-ref.js";
import { quoted } from "./names.js";
import { goOn } from "./next-command.js";
import { checkWords, meant, stateOf, typed, weigh, type Meant } from "./one-trade.js";
import { DUST } from "./path.js";
import { swapFor, type Quote } from "./pools.js";
import { TRADE } from "./reasons.js";
import { enter, gasAlone, halfDone, lookTwice } from "./send-trade.js";
import { botMode } from "./settings.js";
import type { PlannedCall } from "./simulate.js";
import { judge } from "./sizing.js";
import { readMarketSnapshot } from "./snapshot.js";
import { seerRouter, type Quoted } from "./trade.js";
import { tidy } from "./view.js";
import { list } from "./words.js";

const USAGE = [
  "usage: npm run trade -- <link> --chain 100 --outcome <number> --route direct|split|fade --size <amount> [--own ...] [--expect-account 0x...] [--allow-add] [--slippage 0.02] [--dry-run | --yes]",
  "       direct: --size is what is paid for the outcome.",
  "       split : --size is how many complete sets are made. Every other outcome is sold, and this one is kept.",
  "       fade  : --size is how many complete sets are made. Only this outcome is sold, and all others are kept: a bet against it.",
  "       A futarchy proposal takes --route buy or sell.",
  "       npm run plan -- <link> --own ... prints the whole command for every trade that it finds.",
].join("\n");

/** The transactions of a trade, permissions not counted: the complete sets from the root down, and then the swaps. */
function stepsOf({ s, board, bet }: Meant, q: Quoted, t: Takes, account: Address, tolerance: number): Step[] {
  const { chainId, root } = s, router = seerRouter(chainId), { levels } = s.path, me = levels.length - 1, amount = (x: bigint) => say(x, root.decimals), name = (i: number) => outcomeName(s, i, 40);
  const madeOf = (level: number) => (level ? outcomeName(levels[level - 1], levels[level].parentSlot!, 40) : root.symbol);
  const sets = (level: number, x: bigint): Step => ({
    label: "split " + amount(x) + " " + madeOf(level) + " into complete sets" + (level === me ? "" : " of " + quoted(levels[level].name, 60)),
    address: router, abi: seerRouterAbi, functionName: "splitPosition", args: [root.address, levels[level].market, x],
    takes: [{ token: levels[level].own, amount: x, spender: router, what: madeOf(level) + " -> Seer Router" }],
  }); // prettier-ignore
  const swap = (leg: Quote, label: string, pays: string): Step => {
    const { approve, atLeast: _, ...call } = swapFor(chainId, leg, account, tolerance);
    return { ...call, label, takes: [{ ...approve, what: pays + " -> " + (leg.order.pool.venue === "univ4" ? "Uniswap v4" : getDex(chainId).name) + " router" }] };
  };
  return [
    ...t.mint.steps.map((m) => sets(m.level, m.amount)),
    ...(bet.route === "direct" ? [] : [sets(me, t.size)]),
    ...q.legs.map((leg, k) => (bet.route === "direct" ? swap(leg, "buy " + name(bet.outcome), board.wholePath ? root.symbol : madeOf(me)) : swap(leg, "sell " + amount(t.size) + " " + name(bet.sells[k]), name(bet.sells[k])))),
  ];
}

await command("trade", async () => {
  const args = typed(() => readCommand(process.argv.slice(2), TRADE));
  const [ref] = args._, odd = tooMany(args), route = String(args.route ?? ""), dryRun = args["dry-run"] === true, unattended = botMode() === "budget";
  if (odd) throw new Stop(odd + "\nNothing was sent.", 2);
  const known = ["direct", "split", "fade", "buy", "sell"].includes(route), missing = [ref ? "" : "the link of the market", args.outcome === undefined ? "--outcome" : "", known ? "" : route ? "a --route from the list below instead of " + JSON.stringify(route) : "--route", args.size === undefined ? "--size" : ""].filter(Boolean);
  if (!ref || missing.length) throw new Stop("Still missing: " + list(missing) + ".\n" + USAGE, 2);
  if (!dryRun && !args.yes) throw new Stop("Nothing was sent. Try it with --dry-run first, and when that is what you want, send it with --yes.", 2);
  const slippage = typed(() => toleranceFrom(args, unattended));
  shareArg(args, "max-slippage", 0.15);
  checkWords(args, unattended);
  const whose = walletArg(args);
  if (whose && !isAddress(whose, { strict: false })) throw new Stop((args.account ? "--account" : args["expect-account"] ? "--expect-account" : "LIQUIDITY_WALLET") + " needs the address of a wallet, 0x and 40 characters, not " + JSON.stringify(whose) + ". Nothing was sent.", 2);

  const found = await marketFromArgs(ref, args), { chainId, address: market } = found;
  if (dryRun && !whose && !unattended) throw new Stop("Say which wallet this is for: --account 0x... A dry run signs nothing, it only looks at what is in there.", 2);
  await ifFutarchy(found, args, async (c, id, proposal) => (await import("./futarchy-exec.js")).futarchyTrade(c, id, proposal, args));
  const client = getPublicClient(chainId, args.rpc as string | undefined) as PublicClient;
  let now = await readMarketSnapshot(client, chainId, market, whose ? { account: getAddress(whose) } : {});
  console.log("MARKET   " + quoted(now.name, 300).slice(1, -1));
  console.log("         " + found.link + "   (" + CHAIN_SHORT[chainId] + ")");
  const first = meant(now, args, unattended);
  stateOf(now.state).forEach((l, i) => console.log((i ? "" : "STATE").padEnd(9) + l));
  console.log("TRADE    " + betTitle(now, first.board, first.bet));
  payLines(now, first.board, first.bet).forEach((l, i) => console.log((i ? "" : "PAYS").padEnd(9) + l));
  console.log("");

  const signer = await signerFor(chainId, args, false), account = getAddress(signer.address), byKey = signer.mode === "key";
  try {
    // somebody may have taken minutes to connect a wallet, and it may be another one
    if ((!byKey && !dryRun) || !now.wallet || !isAddressEqual(now.wallet.account, account)) now = await readMarketSnapshot(client, chainId, market, { account, leaving: true });
    await one(meant(now, args, unattended));
  } catch (e) {
    // everything after the first step ends in broken()
    if (!(e instanceof Stop)) console.error("\nNothing was sent, because something did not work:");
    throw e;
  } finally {
    signer.close();
  }

  async function one(m: Meant): Promise<void> {
    const { s, board, bet, side } = m, wallet = s.wallet!, { root } = s, unit = (x: bigint) => Number(formatUnits(x, root.decimals));
    purseLines(chainId, wallet, [root]).forEach((l, i) => console.log((i ? "" : "WALLET").padEnd(9) + l));
    holdingLines(s).forEach((l) => console.log("         holds " + l));
    const { plain, t, money, limits, q, fill, cost, trade } = await weigh(client, m, args, unattended, {
      anySize: !unattended,
      say(line) {
        console.log(line);
        if (line.startsWith("COSTS")) console.log("         Each swap fails when it would bring over " + tidy(100 * slippage) + "% less than its quote (--slippage " + slippage + ").");
      },
    });
    if (!side) console.log("NOTE     No numbers came with this trade, so nobody judges whether it is worth it: only its price, the gas and the limits are checked. With the numbers that npm run plan takes it is judged, too.");

    // ---- and then as for every trade
    const work = new Work(client, chainId, signer, wallet), steps = stepsOf(m, q, t, account, slippage), usd = t.newMoney ? unit(t.newMoney) * (money.limitUsd ?? NaN) : 0;
    const tooDear = (gas: bigint): string | undefined => {
      const gasUsd = money.gasUsd === undefined ? undefined : (Number(gas) + workOf(s, bet, t).gasOut) * money.gasUsd;
      if (!trade || gasUsd === undefined) return gasAlone(gasUsd, money.usd === undefined ? undefined : Math.max(fill.spends, cost.net * (board.wholePath ? 1 : s.unit.now ?? 1)) * money.usd, limits.maxGasShare, unattended);
      const v = judge({ ...trade, gasUsd }, fill);
      return v.ok ? undefined : v.why;
    };
    const sent = await enter({
      work, steps, dryRun, tooDear,
      out: { token: root.address, symbol: root.symbol, decimals: root.decimals, amount: t.newMoney, usd, ...(money.source ? { one: { usd: money.limitUsd!, source: money.source } } : {}) },
      record: { market, route, size: Number(plain) },
      gate: () => lookTwice(s, args.rpc as string | undefined, unattended),
      broken: (e, calls) => broken(e, calls, m, work),
    }); // prettier-ignore
    if (!sent) return;
    const who = goOn(chainId, signer);
    console.log("");
    console.log("DONE     " + doneLine(s, bet, work.change));
    if (t.mint.steps.length) console.log("         The other tokens of the complete sets above are in the wallet as well, and pay their own part.");
    console.log("NEXT     When it is settled: npm run redeem -- " + market + who);
    console.log("         To get out before that: npm run unwind -- " + market + who + " --dry-run");
  }

  /** What a trade that did not get to its end has left in the wallet, and how it goes on. */
  function broken(e: unknown, calls: readonly PlannedCall[], { s, bet }: Meant, work: Work): Stop {
    const { levels } = s.path, me = levels.length - 1, who = goOn(chainId, signer), came = (level: number) => levels[level].tokens.some((x) => work.change(x) > DUST), made = [...levels.keys()].reverse().find((l) => l < me && came(l));
    const next =
      came(me) ? "To turn what is there into money again: npm run unwind -- " + market + who + " --dry-run"
      : made !== undefined ? "The same command goes on with the complete sets that were made, if that is still worth it at the prices of then, and takes no new money for them. To turn them into money again instead: npm run unwind -- " + levels[made].market + who + " --merge-only --dry-run"
      : "Nothing was " + (bet.route === "direct" ? "bought" : "made or sold") + ". The same command tries it again, at the prices of then."; // prettier-ignore
    return halfDone(e, work, calls, { holds: [say(work.held(s.root.address), s.root.decimals) + " " + s.root.symbol, ...holdingLines({ ...s, wallet: { ...s.wallet!, held: work.held } })], next });
  }
});
