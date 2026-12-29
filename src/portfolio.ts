/**
 * `npm run portfolio -- [--account 0x..] [--chain 10] [--scope] [--filter <text>] [--all] [--proposal <link>]`
 *
 * What the wallet holds in Seer's markets, and what it would bring if all of it were closed now: a quote for the whole amount, not
 * the pool's price, which on pools this thin is another number. How that is worked out, through every market above, is in book.ts.
 *
 * It looks at every market of which Seer's public index says that the wallet holds a token, and at the bot's list; --scope looks at
 * the list only, those included that are closed for new trades. The amounts themselves are read from the chain. --filter shows only
 * markets whose name matches, --all also those in which the wallet holds nothing but tokens that can never pay again. With many
 * positions each is told in short, and in full with --filter or --all.
 *
 * A futarchy proposal comes out in two kinds of money, so it is shown by itself, with what each answer's tokens are worth in its
 * world. The index does not know all of them: --proposal shows one by its link.
 *
 * Read-only.
 */
import { AGENT } from "./env.js";
import { formatUnits, getAddress, isAddress, isAddressEqual, type Address } from "viem";
import { walletOf } from "./agent-wallets.js";
import { chainArg, wordsArg } from "./args.js";
import { readBook } from "./book.js";
import { amount, inFull, inShort, isOver } from "./book-text.js";
import { getAccount, getPublicClient } from "./clients.js";
import { lookInClone } from "./cloud-copy.js";
import { CHAIN_SHORT, SEER_ADDRESSES, type ChainId } from "./config.js";
import { purseLines } from "./describe.js";
import { readOrEnd } from "./estimate.js";
import { balancesIn, describeFutarchyBook, readSpot } from "./futarchy.js";
import { marketFromArgs } from "./market-ref.js";
import { tokenInfo, usdPerUnit } from "./money.js";
import { quoted } from "./names.js";
import { moneyFor } from "./purse.js";
import { readScope, scopeFor, type ScopeEntry } from "./scope.js";
import { holdingsOf } from "./seer-api.js";
import { botLabel, botMode } from "./settings.js";
import { readPurse } from "./snapshot.js";
import { count, list as inWords } from "./words.js";

/** With more positions than this they are told in short: a hundred of them in full are more than anybody reads, a person or an AI. */
const SHORT_FROM = 12;

const args = readOrEnd({ flags: ["scope", "all"], values: ["account", "filter", "proposal"] }, 0);
const proposal = args.proposal === undefined ? undefined : await marketFromArgs(String(args.proposal), args);
if (proposal && proposal.kind !== "futarchy") {
  console.error("That is an ordinary market, not a futarchy proposal. Leave --proposal out to see what the wallet holds in ordinary markets.");
  process.exit(2);
}
const chainId = proposal?.chainId ?? chainArg(args);
const client = getPublicClient(chainId, args.rpc as string | undefined);
lookInClone();

/** Looking needs no key, so the key is asked only when nothing else says which wallet is meant. */
function whose(): Address {
  // in a clone of a copy that runs on GitHub nothing says how the bot works, and each agent has its wallet all the same
  const said = args.account === undefined ? process.env.LIQUIDITY_WALLET?.trim() || (AGENT && walletOf(AGENT)) : String(args.account);
  if (said && isAddress(said, { strict: false })) return getAddress(said);
  if (args.account === undefined && !said)
    try {
      return getAccount().address;
    } catch {
      // then nobody has said it
    }
  const other = "To look at another one: --account 0x...";
  console.error(
    args.account !== undefined ? "--account needs the address of a wallet, 0x and 40 characters."
    : process.env.SEER_AGENT ? botLabel() + " has no wallet here yet. " + (botMode() === "approve" ? "To say which wallet its trades are for: npm run setup. " : "To make one: npm start. ") + other
    : "It is not known which wallet to look at. Say it: --account 0x..., or --agent opus (or fable, astra, sol) for an agent's own.",
  ); // prettier-ignore
  process.exit(2);
}
const account = whose();
const filter = args.filter ? wordsArg(String(args.filter)) : undefined;

console.log("PORTFOLIO  " + account + "  on chain " + chainId);

/** what this look cannot show, said before the numbers */
const missing: string[] = [];
let listed: ScopeEntry[] = [];
/** the other networks of that list, when nobody has said which one is meant */
let others: ChainId[] = [];
try {
  listed = scopeFor(chainId);
  if (args.chain === undefined && !proposal) others = [...new Set(readScope().map((e) => e.chain))].filter((c) => c !== chainId);
} catch (e) {
  // the index knows what the wallet holds without that list
  missing.push((e as Error).message);
}
const list = listed.map((e) => e.address), markets: Address[] = proposal ? [proposal.address] : [...list];
if (args.scope && missing.length) {
  console.error(missing[0]);
  process.exit(1);
}
if (args.scope && !list.length) {
  console.error("--scope: the bot has no market on chain " + chainId + ". To give it one: npm start");
  process.exit(2);
}
let indexed = !args.scope && !proposal;
let strays: Address[] = [];
if (indexed) {
  try {
    const { holdings, block } = await holdingsOf(chainId, account);
    markets.push(...holdings.flatMap((h) => h.market ?? []));
    strays = holdings.filter((h) => !h.market).map((h) => h.token);
    // seconds as a rule; when it hangs, what was bought since is only seen in a market of the bot's list
    const read = await client.getBlock({ blockNumber: BigInt(block) }).then((b) => Number(b.timestamp), () => undefined), behind = read === undefined ? 0 : (Date.now() / 1000 - read) / 3600;
    if (behind > 0.5) missing.push("Seer's public index is " + (behind < 48 ? behind.toFixed(1) + " hours" : Math.round(behind / 24) + " days") + " behind. Tokens that came since then are counted only in the markets of the bot's list.");
  } catch (e) {
    indexed = false;
    if (!list.length) {
      console.error("It is not known what the wallet holds: " + (e as Error).message + ", and the bot's list is empty. Try again in a few minutes.");
      process.exit(1);
    }
    missing.push((e as Error).message + ", so only the markets on the bot's list were looked at.");
  }
}
const collateral = SEER_ADDRESSES[chainId].Collateral;
// a proposal is traded with two coins of its own: what somebody sent of them, or what came back, is in no position
const theirs = (proposal ? [{ ...proposal, chain: chainId, ref: proposal.link, active: true, addedAt: "" }] : listed).filter((e) => e.kind === "futarchy");
const coins = (await moneyFor(chainId, theirs).catch((e: Error) => (missing.push("The coins that the proposals are traded with: " + e.message.split("\n")[0]), []))).filter((c) => !isAddressEqual(c.address, collateral));
const [book, cash, money] = await Promise.all([readBook(client, chainId, account, markets), readPurse(client, chainId, account, [collateral, ...coins.map((c) => c.address)]), tokenInfo(client, collateral)]).catch((e: Error): never => {
  console.error("It is not known what the wallet holds: " + e.message.split("\n")[0].replace(/(\. Try again in a few minutes)?\.$/, "") + ". Try again in a few minutes.");
  process.exit(1);
}); // prettier-ignore
const matching = book.positions.filter((p) => !filter || filter.test(p.s.name)), proposals = book.proposals.filter((p) => !filter || filter.test(p.name));
const shown = args.all ? matching : matching.filter((p) => !isOver(p));
const known = new Set([...book.positions.flatMap((p) => p.s.path.levels.flatMap((l) => l.tokens)), ...book.proposals.flatMap((p) => p.levels.flatMap((l) => [...l.assetTokens, ...l.moneyTokens]))].map((t) => t.toLowerCase()));
strays = strays.filter((t) => !known.has(t.toLowerCase()));
if (strays.length) missing.push("It has " + count(strays.length, "more outcome token") + " of which Seer's public index does not know the market. " + (strays.length === 1 ? "It" : "They") + " can belong to a futarchy proposal: give its link with --proposal.");
missing.push(...book.unread.map((u) => u.market + ": " + u.why));
if (missing.length) console.log("");
missing.forEach((m) => console.log("NOT COUNTED  " + m));

/** many proposals are about the same two tokens */
const spots = new Map<string, number | undefined>();
for (const s of proposals) {
  const pair = s.asset.address + s.money.address;
  if (!spots.has(pair)) spots.set(pair, (await readSpot(client, chainId, s.asset, s.money).catch(() => undefined))?.reference?.price);
  console.log("");
  console.log("FUTARCHY proposal");
  console.log(describeFutarchyBook(s, balancesIn(s, s.wallet!), spots.get(pair)));
  const above = s.levels.slice(0, -1).filter((l) => !proposals.some((p) => p.proposal === l.proposal) && [...l.assetTokens, ...l.moneyTokens].some((t) => s.wallet!.held(t) > 0n));
  above.forEach((l) => console.log("    The wallet also holds tokens of the proposal above it: npm run portfolio -- --proposal " + l.proposal + " --chain " + chainId));
}

const brief = shown.length > SHORT_FROM && !args.all;
for (const p of shown) {
  console.log("");
  (brief ? inShort(p) : inFull(p, args.all === true)).forEach((l) => console.log(l));
}

console.log("");
if (brief) console.log("IN SHORT               because there are " + shown.length + " positions. One in full: --filter \"<words of its name>\", all of them: --all");
if (matching.length > shown.length) console.log("NOTHING LEFT           in " + count(matching.length - shown.length, "more market") + ": what the wallet holds there can never pay again" + (shown.length ? "" : " (--all shows them)"));
if (!matching.length && !proposals.length) console.log("The wallet holds nothing on " + CHAIN_SHORT[chainId] + " " + (filter ? "in a market whose name matches " + quoted(filter.source) : proposal ? "in this proposal" : indexed ? "in the markets that Seer's public index knows, or in those of the bot's list" : "in the markets of the bot's list") + "." + (indexed || args.scope || proposal ? "" : " Whether it holds something in others is not known now."));
const worth = (coin: Address) => usdPerUnit(client, chainId, coin, coin).catch(() => undefined);
for (const { coin, brings } of book.totals) {
  const usd = await worth(coin.address);
  console.log("ALL OF IT CLOSED NOW   " + amount(brings, coin) + " " + coin.symbol + (usd ? "   ($" + (Number(formatUnits(brings, coin.decimals)) * usd.usd).toFixed(2) + ")" : "") + (filter ? "   (every market of the wallet, not only those shown)" : "") + (book.proposals.length ? "   (futarchy proposals are not in it)" : ""));
}
// in dollars as well: those are what somebody remembers to have sent, and one sDAI or sUSDS is worth more than one of them
const extra = coins.filter((c) => cash.held(c.address) > 0n);
purseLines(chainId, cash, [money, ...extra], 6, [(await worth(collateral))?.usd, ...extra.map((c) => c.usd)]).forEach((l, i) => console.log((i ? "" : "CASH").padEnd(23) + l));
if (others.length) console.log("OTHER NETWORKS".padEnd(23) + "The bot's list has markets on " + inWords(others.map((c) => CHAIN_SHORT[c])) + ", too. To see what the wallet holds there, add " + inWords(others.map((c) => "--chain " + c), "or") + ".");
process.exit(0);
