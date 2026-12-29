/**
 * Who may send from a wallet, and when. Every command that can send asks here first (startRunLog() in runlog.ts).
 *
 * One program at a time sends from a wallet. Each transaction has a number, one higher than the last, and two programs that send
 * at the same moment take the same one: the network keeps one of the two, and the trade of the other stops half-way. An
 * agent's executor sends its trades one after the other, but it is not alone: a person types a command meanwhile, one that slept
 * for a night with its PC goes on beside the one that has taken over, a second copy of this folder has the same wallet. So each of
 * them takes the wallet's turn, in a file next to the wallet's key, which all of them share. A browser wallet counts for itself and
 * needs none of this.
 */
import path from "node:path";
import { getAddress, type Address } from "viem";
import { parseArgs } from "./args.js";
import { awake } from "./awake.js";
import { canSignFor, keyHome } from "./botkey.js";
import { insidePass } from "./env.js";
import { holderOf, holdLock, letGo, pause, stillHeld } from "./lock.js";
import { Stopped } from "./steps.js";

/** How a command ends that has sent nothing because somebody else was sending from its wallet. The executor keeps such a trade queued. */
export const WALLET_BUSY = 4;
/** No step takes this long, and each one renews the turn: whoever has had it since then is gone, whatever runs under its number (PID) now. */
const LIMIT_MS = 3600_000;
let turn: string | undefined;

const turnOf = (wallet: string) => path.join(keyHome(), getAddress(wallet as Address) + ".sending");
/** Waits until nobody sends from `wallet`, then has its turn until this program ends, or endTurn(). False when it did not come free in time. */
export function takeTurn(wallet: string, patienceMs = 5 * 60_000): boolean {
  const file = turnOf(wallet);
  const began = awake();
  for (let said = false; holdLock(file, LIMIT_MS); said = true) {
    if (awake() - began > patienceMs) return false;
    if (!said) console.log("Another command is sending from this wallet just now. Waiting until it is done ...");
    pause(2_000);
  }
  turn = file;
  return true;
}
/** Whether any command is sending from `wallet` at this moment. */
export const isSending = (wallet: string): boolean => !!holderOf(turnOf(wallet), LIMIT_MS);
/** Called before each step: a trade of a hundred steps takes longer than anybody else would wait for. Throws when another command has had the turn since. */
export function keepTurn(): void {
  if (turn && !stillHeld(turn)) throw new Stopped("Another command has sent from this wallet meanwhile, because this PC slept in between or the time was set. So this one stops here and sends nothing more.");
}

/** Gives the turn back, for a program that goes on without sending: the executor, whose trades are programs of their own. */
export function endTurn(wallet: string): void {
  // after a night in which the PC slept it may be somebody else's by now
  if (stillHeld(turnOf(wallet))) letGo(turnOf(wallet));
  turn = undefined;
}

export const NOT_IN_A_PASS = "A pass decides, and queues what it decides (npm run queue -- add). It never sends anything itself: that happens after its report. Nothing was sent.";

/** Whether this program was started to send something (--yes). Ends it when it was and may not. */
export function maySend(): boolean {
  if (!parseArgs(process.argv.slice(2)).yes) return false;
  if (insidePass()) {
    console.error("REFUSED  " + NOT_IN_A_PASS);
    process.exit(2);
  }
  const wallet = process.env.LIQUIDITY_WALLET;
  if (canSignFor(wallet) && !takeTurn(wallet!)) {
    console.error("REFUSED  Another command is still sending from this wallet. Nothing was sent. Try again in a few minutes.");
    process.exit(WALLET_BUSY);
  }
  return true;
}
