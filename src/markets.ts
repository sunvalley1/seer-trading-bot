/**
 * `npm run markets`                         what the bot trades
 * `npm run markets -- remove <link>`        no new trade in it; what the agents hold there can still be sold, and is collected
 *
 * A market is added with `npm start`. `remove` also takes an address, or the number or name that is shown.
 */
import { AGENT, ownerOnly, pastedSecret } from "./env.js";
import { finish } from "./ask.js";
import { CHAIN_SHORT } from "./config.js";
import { describe, pageOf, removeMarkets, restsNow, shown, STAYS, titleOf } from "./market-list.js";
import { hurry } from "./purse.js";
import { comesBack } from "./scope.js";
import { botMode } from "./settings.js";
import { whatStays } from "./won.js";
import { count } from "./words.js";

const args = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--agent") && all[i - 1] !== "--agent");
const [what, ...rest] = args;

async function show(): Promise<void> {
  const lines = shown();
  const active = lines.filter((l) => l.active.length);
  if (!active.length) console.log("The bot has no market to trade. To give it one: npm start");
  const tell = async (l: (typeof lines)[number]) => {
    console.log("  " + (lines.indexOf(l) + 1) + ".  " + (await describe(l)) + (comesBack(l) ? "   (nothing in it can be traded now; the bot looks again once a day)" : ""));
    if (pageOf(l) !== l.entries[0].address) console.log("      " + pageOf(l));
    const rests = await restsNow(l);
    if (rests) console.log("      " + rests);
  };
  if (active.length) console.log("The bot trades:");
  for (const l of active) await tell(l);
  if (active.length < lines.length) console.log("No new trades in these. What " + (botMode() === "approve" ? "you hold in them stays yours, and what wins you collect with npm run approve:" : "the agents hold in them stays theirs, and what wins is collected when they settle:"));
  for (const l of lines.slice(active.length)) await tell(l);
  if (active.length) console.log("\nTo add one: npm start      To end new trades in one: npm run markets -- remove <its link or number>");
}

async function main(): Promise<number> {
  if (!what || what === "list") {
    await show();
    return 0;
  }
  if (what === "add") throw new Error("A market is added with: npm start -- --market <link>");
  if (what !== "remove" || !rest.length) throw new Error("To see the markets: npm run markets      To end new trades in one: npm run markets -- remove <its link or number>");
  ownerOnly();
  if (AGENT) throw new Error("Only a person changes what the bot trades.");
  const { removed, unknown } = await removeMarkets(rest.join(" "));
  for (const l of removed) {
    const all = l.entries.length > 1 ? " (" + count(l.entries.length, "market") + ")" : "";
    console.log("No new trades from now on in " + titleOf(l) + " on " + CHAIN_SHORT[l.chain] + all + ". " + whatStays(STAYS));
  }
  for (const u of unknown) console.error("The bot does not trade " + (pastedSecret(u) ? "that" : /\s/.test(u) ? '"' + u.slice(0, 120) + '"' : u) + ", so nothing was changed for it. To see what it trades: npm run markets");
  if (removed.length && !shown().some((l) => l.active.length)) console.log("The bot has no market left to trade. It waits until you give it one: npm start");
  return unknown.length ? 1 : 0;
}

hurry();
finish(main());
