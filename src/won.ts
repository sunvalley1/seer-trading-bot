/** What was won in markets that are over, and what a person has to do for it: where they sign themselves, and where a wallet cannot pay the network's fee. */
import type { Address, PublicClient } from "viem";
import { getPublicClient } from "./clients.js";
import { CHAIN_SHORT, NATIVE_SYMBOL, type ChainId } from "./config.js";
import { feesFor, toSend } from "./fund.js";
import { purseOf } from "./purse.js";
import { toCollect } from "./redeem-sweep.js";
import { botMode } from "./settings.js";
import { count } from "./words.js";

/** Said of a market that has settled. In approve mode what it pays comes into the person's own wallet, and only they sign for that. */
export const whereItGoes = (): string => (botMode() === "approve" ? "What was won in it comes into your wallet with: npm run approve" : "What was won in it is collected by itself.");

/** Said when markets get no new trades any more. `theirs` is the sentence for agents that have wallets of their own, and `it` what the markets are called in the other one. */
export const whatStays = (theirs: string, it = "it"): string => (botMode() === "approve" ? "What you hold in " + it + " stays yours: the agents may still offer to sell it, and what wins you collect with npm run approve." : theirs);

/** The settled markets in which a wallet has something to collect, with about how much, a speck not counted. Throws when that cannot be read: it is not the same as none. */
export async function winnings(chain: ChainId, wallet: Address): Promise<Array<{ name: string; expected: string }>> {
  const { found, missed } = await toCollect(getPublicClient(chain) as PublicClient, chain, wallet);
  const all = found.filter((f) => !f.speck), unread = missed.find((m) => m.later);
  if (!all.length && unread) throw new Error(unread.why);
  return all;
}
/** In how many markets that is. */
export const wonIn = async (chain: ChainId, wallet: Address): Promise<number> => (await winnings(chain, wallet)).length;

/** What a person who signs themselves has won and not collected, with what to do; undefined when it is nothing. */
export async function yoursToCollect(chain: ChainId, wallet: Address): Promise<string | undefined> {
  const n = await wonIn(chain, wallet);
  return n ? "What you have won in " + count(n, "settled market") + " on " + CHAIN_SHORT[chain] + " can be collected: npm run approve, or 'Approve Seer trades' on your desktop." : undefined;
}

/**
 * What an agent has won and not collected although it has tried, or has nothing to try it with: for a person, with what to do. Undefined when nothing
 * is left. The queue ends with 0 also when a market did not pay, because it has done what it could. `see`: where it stands why, when it is not the
 * fee. Without it nobody has tried yet, so only a missing fee is said.
 */
export async function notCollected(chain: ChainId, wallet: Address, name: string, see?: string): Promise<string | undefined> {
  const purse = await purseOf(chain, wallet, []);
  // a wallet that never sent anything holds nothing of its own
  if (!purse.used || (purse.enoughGas && !see) || !(await wonIn(chain, wallet))) return undefined;
  const won = name + " has won something on " + CHAIN_SHORT[chain] + " and ";
  if (purse.enoughGas) {
    // right after it was collected, an endpoint that is a block behind still shows what was there before
    await new Promise((r) => setTimeout(r, 20_000));
    return (await wonIn(chain, wallet)) ? won + "has not collected it. " + see : undefined;
  }
  return won + "cannot collect it, because its wallet has too little " + NATIVE_SYMBOL[chain] + " for the network's fee. Send " + toSend(chain, 0, [], purse.fees ?? feesFor(chain)) + " to " + wallet + ".";
}
