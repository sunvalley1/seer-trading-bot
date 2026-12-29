/**
 * Which markets a group is: everything that came with one link, such as a contest, a question that is spread over several markets, or a
 * session with one market for each option. The person who pasted the link sees one line for it and the agent one table, and both have to
 * mean the same markets.
 *
 * So the bot's own list is asked first. Only what stands there may be traded, and its order gives every market a number that stays,
 * because a new one only ever comes in at the end. A link that is not on the list is looked up, which takes half a minute for a contest.
 * Its markets get no numbers: the next look may find others, and the same number would then mean another market.
 */
import { isAddressEqual, type Address } from "viem";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { contestUnder } from "./contests.js";
import { goesOnAt } from "./groups.js";
import { groupIn, MarketRefError, refParts, resolveMarkets, type MarketGroup } from "./market-ref.js";
import { quoted } from "./names.js";
import type { Level } from "./path.js";
import { readScope, sameLink, type ScopeEntry } from "./scope.js";

export interface Member {
  address: Address;
  /** its place in the group on the bot's list, from 1; undefined for a group that is not on the list */
  n?: number;
  /** new trades are allowed there; the others are only closed and collected */
  active: boolean;
}
export interface Group extends MarketGroup {
  chainId: ChainId;
  /** the bot's list has all of it, and so each market a number */
  listed: boolean;
  members: Member[];
  /** what a person should know about all of it, as resolveMarkets() says it */
  note?: string;
}

/** The same name, however it was typed. */
const bare = (name: string) => quoted(name, Infinity).replace(/["']/g, "").toLowerCase();

/** The group on the bot's list that somebody means: by the link that was pasted for it, by its name, or by a link to any of its markets. */
export function groupOnList(ref: string, chain: ChainId | undefined, list: readonly ScopeEntry[]): Group | undefined {
  const { chain: named, address } = refParts(ref), on = named ?? chain, id = groupIn(ref) ?? ref.trim();
  const all = list.flatMap((e) => (e.group && (on === undefined || e.chain === on) ? [{ ...e, group: e.group }] : []));
  // a market that only carries the others is not on the list itself: the group is called after it
  const root = (e: ScopeEntry) => address && contestUnder(e.chain, address)?.id;
  const ways: Array<(e: (typeof all)[number]) => boolean> = [
    (e) => e.group.id === id || sameLink(e.ref, ref),
    (e) => bare(e.group.name) === bare(ref),
    (e) => !!address && (isAddressEqual(e.address, address) || e.group.id.endsWith(":" + address) || e.group.id === "deep:" + root(e)),
  ];
  for (const way of ways) {
    const hits = [...new Map(all.filter(way).map((e) => [e.chain + " " + e.group.id, e])).values()];
    if (hits.length > 1) throw new MarketRefError("The bot's list has " + hits.length + " groups that this can mean: " + hits.map((e) => quoted(e.group.name) + " on " + CHAIN_SHORT[e.chain] + " (" + e.ref + ")").join(", ") + ". Give the link of the one you mean" + (new Set(hits.map((e) => e.chain)).size > 1 ? ", with --chain" : "") + ".");
    if (!hits.length) continue;
    const [{ chain: chainId, group: { id, name } }] = hits;
    return { id, name, chainId, listed: true, members: all.filter((e) => e.chain === chainId && e.group.id === id).map((e, i) => ({ address: e.address, n: i + 1, active: e.active })) };
  }
  return undefined;
}

/** The group that a link, a name or an address means. Throws a MarketRefError, with a sentence for whoever typed it, when it means none. */
export async function findGroup(ref: string, o: { chain?: ChainId; rpc?: string } = {}): Promise<Group> {
  const list = readScope(), here = groupOnList(ref, o.chain, list);
  if (here) return here;
  const found = await resolveMarkets(ref, o), [{ group, chainId, address, note }] = found;
  if (!group) throw new MarketRefError("That is one market by itself and no group. Look at it with: npm run market -- " + address + " --chain " + chainId + (note ? "\n" + note : ""));
  // another link can stand for what is on the list
  const same = groupOnList(group.id, chainId, list);
  if (same) return same;
  // or for a part of it, as the markets below one bundle of a contest: those keep the numbers that they have there
  const part = groupOnList(address, chainId, list)?.members.filter((m) => found.some((f) => isAddressEqual(f.address, m.address))), listed = part?.length === found.length;
  return { ...group, chainId, listed, members: listed ? part : found.map((m) => ({ address: m.address, active: true })), ...(note ? { note } : {}) };
}

/** An option of a question that is spread over several markets. */
export interface Option {
  /** as the question's page counts them: through all parts, without the "Other" that the next part hangs on and without Invalid */
  n: number;
  /** which of the markets has it, counted from 0, and at which slot */
  part: number;
  slot: number;
  /** none of those that are listed */
  other?: true;
}
/**
 * All options of a question that is spread over several markets, and at the end "none of them", which is the last part's "Other". A part
 * that is missing here is counted all the same, because the parts below it say how many options it has. `first`: the market that the
 * question begins with.
 */
export function optionsOf(parts: ReadonlyArray<{ levels: readonly Level[] }>, first: Address): Option[] {
  const deepest = Math.max(...parts.map((p) => p.levels.length));
  return parts.flatMap(({ levels }, part): Option[] => {
    const from = levels.findIndex((l) => isAddressEqual(l.market, first)), own = levels.length - 1, other = goesOnAt(levels[own]);
    const options = (i: number, not: number | undefined) => levels[i].outcomes.flatMap((_, slot) => (slot === not || slot === levels[i].outcomes.length - 1 ? [] : [slot]));
    let before = 0;
    for (let i = Math.max(0, from); i < own; i++) before += options(i, levels[i + 1].parentSlot).length;
    const mine = options(own, other).map((slot, k) => ({ n: before + k, part, slot }));
    return [...mine, ...(other !== undefined && levels.length === deepest ? [{ n: before + mine.length, part, slot: other, other: true as const }] : [])];
  }).sort((a, b) => a.n - b.n); // prettier-ignore
}
