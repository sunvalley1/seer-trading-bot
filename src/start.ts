/**
 * `npm start [-- --market <link>]`
 *
 * Starts the bot. The one question is which market to trade: whoever has pasted a link, or gave it with --market, gets four
 * agents with a wallet each, small limits and a schedule, and is told what to send to which wallet. The options are in
 * options.ts; everything else is changed with `npm run setup`.
 *
 * Without a keyboard nothing is asked: an AI assistant gets one line that says what to ask the person and what to run then.
 * Started again, it takes another link, and makes sure that everything a run needs is still there.
 */
import { AGENT, ownerOnly, pastedSecret } from "./env.js";
import { walletAddress } from "./agent-wallets.js";
import { ask, askFor, finish, KEYBOARD } from "./ask.js";
import { addLinks, describe, restsNow, shown, type NotAdded } from "./market-list.js";
import { splitRefs } from "./market-ref.js";
import { readOptions, type Options } from "./options.js";
import { hurry } from "./purse.js";
import { ON_WINDOWS } from "./schedule.js";
import { freshenScope, type ScopeLine } from "./scope.js";
import { modeNow, turnOn } from "./turn-on.js";
import { count } from "./words.js";

/** What was pasted, as it can be shown on a screen. */
const named = (ref: string) => (pastedSecret(ref) ? "what you pasted" : ref);

/** Below a line of the list, when nothing new is traded in it now or only in a part of it. */
async function sayRests(line: ScopeLine, o: Options): Promise<void> {
  const rests = await restsNow(line, undefined, undefined, modeNow(o));
  if (rests) console.log("       " + rests);
}

/** Adds the links and says what each stands for. Returns those that could not be added. */
async function add(refs: readonly string[], o: Options): Promise<NotAdded[]> {
  console.log("Looking up " + (refs.length > 1 ? count(refs.length, "link") : "the link") + ". One that stands for many markets can take half a minute ...");
  const { added, failed } = await addLinks(refs, { chain: o.chain });
  for (const a of added) {
    const n = a.line.entries.length;
    console.log("  ok   " + (await describe(a.line)) + (a.line.group ? ", all of " + (n === 1 ? "it" : "them") + " will be traded" : "") + (a.again ? "   (it was in the list already)" : ""));
    if (a.over) console.log("       " + a.over + " more of its markets " + (a.over === 1 ? "has" : "have") + " settled already and " + (a.over === 1 ? "is" : "are") + " left out");
    // a link that stands for a market without money says so by itself, too
    const rests = await restsNow(a.line, undefined, undefined, modeNow(o));
    for (const note of a.notes) if (!rests?.includes(note.replace(/\.$/, ""))) console.log("       " + note);
    if (rests) console.log("       " + rests);
  }
  for (const f of failed) console.log("  no   " + named(f.ref) + ": " + f.why);
  return failed;
}

async function main(): Promise<number> {
  ownerOnly();
  if (AGENT) throw new Error("npm start looks after all agents, so it takes no --agent and no agent may run it. To choose who trades: npm start -- --agents opus,sol");
  if (!ON_WINDOWS) throw new Error("npm start needs Windows: it uses its Task Scheduler, and keeps the wallets' keys with its data protection. On another computer, use the cloud version instead (CLOUD.md).");
  const o = readOptions(process.argv.slice(2));

  await freshenScope({ groups: false, say: (l) => console.log(l.replace(/^MARKETS {2}/, "")) });
  const now = shown().filter((l) => l.active.length);
  if (now.length) {
    console.log("The bot trades:");
    for (const l of now) {
      console.log("       " + (await describe(l)));
      await sayRests(l, o);
    }
  }

  // ---------------------------------------------------------------- the one question
  let failed: NotAdded[] = [];
  if (o.markets.length) {
    failed = await add(o.markets, o);
    if (failed.length) console.log("Not added: " + failed.map((f) => named(f.ref)).join(", ") + ". " + (failed.every((f) => f.later) ? "Try it again in a few minutes" : "With the right link") + ": npm start -- --market <link>");
  } else if (KEYBOARD) {
    for (;;) {
      const has = shown().some((l) => l.active.length);
      const answer = await ask(has ? "Paste another link, or press Enter to go on: " : "Paste the link of the Seer market to trade, from any of Seer's sites: ");
      if (answer === undefined) return 2;
      const secret = pastedSecret(answer);
      if (secret) {
        console.log(secret + " This needs the link of a Seer market. Open its page in your browser and copy the address.");
        continue;
      }
      const refs = splitRefs(answer);
      if (!refs.length && has) break;
      if (!refs.length) {
        console.log("The bot needs the link of a market. Open its page on one of Seer's sites in your browser and copy the address.");
        continue;
      }
      if (!(await add(refs, o)).length) break;
    }
  }
  if (!shown().some((l) => l.active.length)) {
    if (!failed.length) console.error("Ask the person for the link of the Seer market to trade, then run: npm start -- --market <link>");
    return failed.length ? 1 : 2;
  }

  // ---------------------------------------------------------------- approve mode trades the person's own wallet
  if (modeNow(o) === "approve" && !o.wallet) {
    try {
      walletAddress(process.env.LIQUIDITY_WALLET ?? ""); // only looked at: what another window sets while this one waits holds
    } catch {
      if (KEYBOARD) o.wallet = await askFor("The address of your wallet, from Rabby or MetaMask", "", walletAddress);
      if (!o.wallet) throw new Error("In approve mode the trades are for the person's own wallet. Ask them for its address, then run: npm start -- --mode approve --wallet <address>");
    }
  }
  console.log("");
  return (await turnOn(o)) && !failed.length ? 0 : 1;
}

hurry();
finish(main());
