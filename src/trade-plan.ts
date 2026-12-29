/**
 * `npm run plan -- <link> --chain 100 --own "0=0.62,invalid=0.02" [--weight 0.25] [--bankroll 20]`
 *
 * From what somebody expects of a market to the trades that are worth making, with real quotes from its pools. Sends nothing.
 *
 * It says what it took the numbers for, mixes them with the pools' prices, tries every bet that the pools allow at a dozen sizes, and
 * prints the few that together bring the most within all limits. Each comes with the command that queues or tries it, and that command
 * carries the numbers along: `trade` judges the same bet with the same functions again before it sends anything.
 *
 * What to give depends on the kind of market, so without numbers it answers with one sentence that says it. How the numbers are read
 * is in estimate.ts and view.ts, what a bet takes and costs in entry.ts, the limits in sizing.ts and allowance.ts. A futarchy proposal
 * is planned by futarchy-plan.ts.
 */
import "./env.js";
import { getAddress, isAddress, type Address, type PublicClient } from "viem";
import { allowanceOf, meansTyped, unpriced } from "./allowance.js";
import { walletArg } from "./args.js";
import { getPublicClient } from "./clients.js";
import { describe } from "./describe.js";
import { limitLines } from "./entry-text.js";
import { estimate, limitsFrom, ownPays, readCommand, sameLimits, tooMany, typedIn, whatToGive, saysSomething } from "./estimate.js";
import { atRiskNow, exposures, relatedTo } from "./exposure.js";
import { PROPOSAL } from "./futarchy-bet.js";
import { ifFutarchy } from "./futarchy.js";
import { marketFromArgs } from "./market-ref.js";
import { instead, leftLines, numberLines, tradeLines, whyNoTrade } from "./plan-text.js";
import { REASONS } from "./reasons.js";
import { botMode } from "./settings.js";
import { readMarketSnapshot, whyNoNew } from "./snapshot.js";
import { asksTooOften, planTogether } from "./together.js";
import { tidy } from "./view.js";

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

const args = typed(() => readCommand(process.argv.slice(2), { ...REASONS, values: [...REASONS.values, "account", "expect-account"] }));
const [ref] = args._, odd = tooMany(args);
if (!ref) stop('usage: npm run plan -- <link> --chain 100 --own "0=0.62,invalid=0.02" [--weight 0.25] [--bankroll 20]\n       What the numbers have to be depends on the market. Leave them out, and this command says it.', 2);
if (odd) stop(odd, 2);
const found = await marketFromArgs(ref, args), { chainId } = found;
await ifFutarchy(found, args, async (c, id, proposal) => (await import("./futarchy-plan.js")).futarchyPlan(c, id, proposal, args));
for (const name of [...PROPOSAL.lists, ...PROPOSAL.values]) if (args[name] !== undefined) stop("--" + name + " is for futarchy proposals, and this market is none: leave it out.", 2);

const whose = walletArg(args);
if (whose && !isAddress(whose, { strict: false })) stop("--account needs the address of a wallet, 0x and 40 characters, not " + JSON.stringify(whose) + ".", 2);
const account = whose ? getAddress(whose) : undefined, unattended = botMode() === "budget";

try {
  await plan(getPublicClient(chainId, args.rpc as string | undefined) as PublicClient, found.address);
} catch (e) {
  stop("Nothing was planned: " + (e as Error).message.split("\n")[0], 1);
}

async function plan(client: PublicClient, address: Address): Promise<void> {
  const s = await readMarketSnapshot(client, chainId, address, account ? { account } : {}), numbers = typedIn(args), no = whyNoNew(s, unattended);
  const no_ = (why: string) => console.log("\nPLAN: no trade. " + why);
  if (no) {
    console.log(describe(s, { unattended }));
    return no_(no);
  }
  if (!saysSomething(numbers)) {
    console.log(describe(s, { unattended }) + "\n");
    stop("No numbers were given, so nothing was planned. " + whatToGive(s), 2);
  }
  const { sides, notes } = typed(() => estimate(s, numbers));
  typed(() => (meansTyped(args, unattended), limitsFrom(args, 1, unattended)));
  const money = await allowanceOf(client, s, args, unattended), limits = limitsFrom(args, money.bankroll, unattended);
  const related = relatedTo(chainId, address), pays = ownPays(sides), atRisk = account ? await atRiskNow(client, s, account, related, pays) : exposures([], [{ s, pays }], [related])[0];

  console.log(describe(s, { unattended }) + "\n");
  const lacks = unpriced(money, s.root.symbol);
  if (lacks) stop("Nothing was planned. " + lacks.why, lacks.code);
  [...notes, ...money.notes].forEach((n, i) => console.log((i ? "" : "NOTE").padEnd(9) + n));
  for (const side of sides) [...numberLines(s, side, numbers, sides.length > 1), ...(await instead(client, s, side))].forEach((l) => console.log(l));
  limitLines(s, money, limits, atRisk, unattended).forEach((l, i) => console.log((i ? "" : "LIMITS").padEnd(9) + l));
  if (!(money.bankroll > 0)) return no_(money.cash === undefined ? "Say with how much " + s.root.symbol + " the agent works: --bankroll 20." : "The wallet has no " + s.root.symbol + " to trade with.");

  const { taken, left, needs, atWorst, gainUsd } = await planTogether(client, [{ s, numbers, sides, useHeld: args["use-held"] === true, atRisk }], { money, limits, leaveOut: asksTooOften(unattended) }), reasons = leftLines(left);

  console.log("");
  if (!taken.length) {
    reasons.forEach((l) => console.log(l));
    return no_(whyNoTrade(left, "None of the " + left.length + " bets that these pools allow is worth it with your numbers" + (reasons.length ? ". The reasons are above." : ": they say no more than the prices do.")));
  }
  console.log("PLAN     " + (taken.length === 1 ? "one trade" : taken.length + " trades, to be made in this order") + ", expected to gain $" + tidy(gainUsd) + " after gas" + (taken.length > 1 ? ". Together they take at most " + tidy(needs) + " " + s.root.symbol + " out of the wallet and can lose " + tidy(atWorst) + "." : ""));
  taken.forEach((turn, i) => console.log("\n" + tradeLines(turn, i + 1, { numbers, limits: sameLimits(args, money.bankroll), usd: money.limitUsd!, account, args }).join("\n")));
  console.log("");
  if (reasons.length) console.log(reasons.join("\n") + "\n");
  console.log("The pools move. The trade itself looks again at the prices of its moment with these same numbers, and is refused when it is not worth it any more.");
}
