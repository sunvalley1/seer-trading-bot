/**
 * The contests of deep.seer.pm. A link to one names no market, and neither does its page, so what it stands for has to be kept
 * here: the market everything in it hangs on, or the site's own list. This is the only place in the bot that names any markets,
 * and nobody is ever shown these names unless they paste a link to the contest or to its root.
 *
 * From the site's own table and its data functions, read on the chain on 2026-12-23. When Seer opens a new contest, add it.
 */
import { isAddressEqual, type Address } from "viem";
import type { ChainId } from "./config.js";

export interface Contest {
  /** as in deep.seer.pm/contests/<id> */
  id: string;
  name: string;
  /**
   * "open": its markets can be traded. "replaced": Seer set it up wrongly and made it again. Its markets are still open, have
   * money in their pools, and carry the same names as the right ones, so nothing is opened there. "over": settled.
   */
  state: "open" | "replaced" | "over";
  /** the market that all others hang on, directly or one level further down */
  root?: Address;
  /** the site's list of its markets, where they hang on none */
  list?: string;
  /** when the contest's site stops taking trades, in unix seconds. The markets themselves know no such end. */
  until?: number;
}

/** All of them are ordinary markets on Optimism. */
export const CONTEST_CHAIN: ChainId = 10;

export const CONTESTS: readonly Contest[] = [
  { id: "round3", name: "Round 3 · Originality", state: "open", root: "0x37ab5CbEee3A32289430e5D38B914Ec7F580FD87" },
  { id: "zcash-q4", name: "Zcash · Grants Round 2", state: "open", list: "https://deep.seer.pm/.netlify/functions/get-zcash-markets-data?round=zcash-q4", until: Date.UTC(2026, 11, 29, 20) / 1000 },
  { id: "round3-incorrect", name: "Round 3 · Incorrect market", state: "replaced", root: "0x52f80FC4fa783AB5850d1658589284c47a21B3b7" },
  { id: "zcash-nu7", name: "Zcash · NU7", state: "over" },
  { id: "zcash", name: "Zcash · Grants", state: "over" },
  { id: "octant", name: "Octant", state: "over" },
  { id: "round2-l2", name: "Round 2 · L2", state: "over" },
  { id: "round2-l1", name: "Round 2 · L1", state: "over" },
  { id: "round2", name: "Round 2 · Originality", state: "over" },
  { id: "round1", name: "Round 1", state: "over" },
];

export const contestCalled = (id: string): Contest | undefined => CONTESTS.find((c) => c.id === id);
/** The contest whose markets all hang on this one. */
export const contestUnder = (chainId: ChainId, root: Address): Contest | undefined => (Number(chainId) === Number(CONTEST_CHAIN) ? CONTESTS.find((c) => c.root && isAddressEqual(c.root, root)) : undefined);
