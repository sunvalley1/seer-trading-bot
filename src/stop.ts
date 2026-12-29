/**
 * `npm stop`
 *
 * Stops the bot at once: no new trade starts, by any agent and however it was started, and it no longer runs by itself. An AI
 * that is at work is ended. A trade that is being sent just now is not cut off, because half a trade is worse than a whole
 * one: this waits until it is finished. Positions and money stay where they are.
 */
import { agentSettings, ownerOnly } from "./env.js";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AGENTS } from "./agents.js";
import { afterCutOff, whyStopped } from "./changed.js";
import { isSetUp } from "./envfile.js";
import { holderOf, holdLock, letGo } from "./lock.js";
import { CLOUD_FILE, recordsOf, STOP_FILE, SWITCH_LOCK } from "./paths.js";
import { RUN_LIMIT_MS, SWITCH_LIMIT_MS } from "./records.js";
import { ON_WINDOWS, turnScheduleOff } from "./schedule.js";
import { botMode } from "./settings.js";

/** Nearly every trade is over sooner. One of a hundred transactions may not be: then a person is told that something is still at work. */
const PATIENCE_MS = 25 * 60_000;

let why: string | undefined;
/** That the file is there is all that counts: a full disk leaves it empty. */
const stop = (): boolean => {
  why = whyStopped() ?? why; // the bot may have stopped itself, before this or meanwhile: why it did stays there for npm run status
  try {
    writeFileSync(STOP_FILE, new Date().toISOString() + "\n" + (why ? why + "\n" : ""));
  } catch {
    /* seen below */
  }
  return existsSync(STOP_FILE);
};
const aSecond = () => new Promise((r) => setTimeout(r, 1000));

// one agent does not stop the others, and the person who finds the bot stopped would not know why
ownerOnly("If you think that the bot should stop, queue nothing and say why in your report.");
// first of all: whatever is running looks for this file every few seconds
const told = stop();
// whoever types this in a clone of the copy on GitHub, where nobody has ever started the bot, means that one, and it is not stopped by this
console.log(told ? (isSetUp() ? "Stopped: no new trade starts from now on." : "The bot was never started in this folder, so nothing runs here. If yours runs on GitHub, it goes on: CLOUD.md says how to stop it.") : "This folder cannot be written to, so a round that is at work now goes on to its end. To cut it short, sign out of Windows.");
if (process.argv.length > 2) console.log("npm stop is for all agents at once, whatever is written after it. To go on with some of them: npm start -- --agents <their names>");
// an npm start that is still at work could set up the schedule after it was taken away here
const starting = () => {
  try {
    return holdLock(SWITCH_LOCK, SWITCH_LIMIT_MS);
  } catch {
    return undefined; // a folder that cannot be written to keeps nobody from stopping
  }
};
if (starting()) {
  console.log("An npm start is still at work. Waiting until it is done ...");
  while (starting()) await aSecond();
  stop(); // it may have taken the file away
}
const trouble = ON_WINDOWS ? turnScheduleOff() : undefined;
letGo(SWITCH_LOCK); // whoever starts the bot again need not wait for what follows
// an npm start that was at work meanwhile has set it up
const here = isSetUp();
if (here || trouble) console.log(trouble ? "The schedule is still there: " + trouble + (told ? " As long as the bot is stopped it does nothing." : "") : "The schedule is gone: the bot no longer runs by itself.");

const everybody = [undefined, ...AGENTS.map((a) => a.id)];
const held = (dir: "passes" | "queue", file: string) => everybody.some((id) => holderOf(path.join(recordsOf(id)[dir], file), RUN_LIMIT_MS));
const sending = () => held("queue", "execute.lock");
// a trade that somebody types has no lock of an agent, only the turn of the wallet that it sends from. Loaded now, because the first line above had to be quick
const { isSending } = await import("./sending.js");
const typed = () => everybody.some((id) => {
  try {
    return isSending((id ? agentSettings(id).wallet : process.env.LIQUIDITY_WALLET) ?? "");
  } catch {
    return false; // no wallet, or its file cannot be read
  }
});
const working = () => sending() || typed() || held("passes", "cycle.lock");
/** A clone of a copy on GitHub. `npm run approve` answers the bot there from here, and must not take it for stopped. */
const clone = !here && existsSync(CLOUD_FILE);
if (!here && !working()) {
  if (clone) letGo(STOP_FILE);
  process.exit(!told || trouble ? 1 : 0);
}
const alone = botMode() === "budget";

const began = Date.now();
let said = "";
while (working() && Date.now() - began < PATIENCE_MS) {
  const now = sending() ? "A trade is being sent just now" + (alone ? ". It is finished first, a moment ..." : ", or npm run approve is open in another window. If it asks you something there, answer q. A trade is finished first, a moment ...") : typed() ? "A command that somebody has typed is sending from a wallet of the bot. It is finished first, a moment ..." : "The bot is at work. It is being ended, a moment ...";
  if (now !== said) console.log(now);
  said = now;
  await aSecond();
  if (existsSync(STOP_FILE)) continue;
  if (holderOf(SWITCH_LOCK, SWITCH_LIMIT_MS)) {
    console.log("The bot was started again meanwhile (npm start), so it is not stopped.");
    process.exit(1);
  }
  stop(); // an AI that is at work can take the file away, too, and nothing else tells the others that they have to end
}
/** Whether an agent has a wallet of its own. In approve mode that is one from before: the money is in the person's wallet. */
const ownWallets = () =>
  AGENTS.some((a) => {
    try {
      return !!agentSettings(a.id).wallet;
    } catch {
      return true; // nobody knows, so the way to get the money back is said
    }
  });
if (working()) console.log("Something is still at work after " + PATIENCE_MS / 60_000 + " minutes. It starts no new trade. To see what: npm run status");
else if (clone) letGo(STOP_FILE);
else console.log((said ? "Done. " : "") + (alone ? "What the agents hold, and the money in their wallets, stays where it is." : "Your money, and what you hold in the markets, stays in your own wallet."));
// An AI that was ended just now, or by a power cut before, may have changed the bot. After a git pull nobody could tell that from what is new
if (!working()) await afterCutOff();
const itself = whyStopped();
if (itself) console.log(itself + ".");
if (clone) console.log((working() ? "" : "Done. ") + "What still waits for your answer: npm run approve");
else console.log("Start again: npm start" + (alone || ownWallets() ? "      Get the money back" + (alone ? "" : " that is in the agents' wallets") + ": npm run wallet -- withdraw" : ""));
process.exit(!told || trouble || working() ? 1 : 0);
