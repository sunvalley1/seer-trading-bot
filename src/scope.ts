/**
 * What the bot may trade: markets.json in the code folder, one list for all agents. It starts empty, and a market gets
 * into it only because a person pasted its link.
 *
 * An entry that is not `active` is one the bot leaves alone except to close what it holds there: exits and redemptions,
 * no new trade. scopeFor() and inScope() return those too, so whoever is about to open a trade must look at `active`.
 *
 * A file that cannot be read is an error, never an empty list: read as empty, a damaged file would leave open positions
 * alone for good, and the next market added would overwrite everything that was in it.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { getAddress, isAddress, isAddressEqual, type Address } from "viem";
import { known } from "./changed.js";
import { CHAIN_SHORT, CHAINS, parseChainId, type ChainId } from "./config.js";
import { insidePass } from "./env.js";
import { openable, replaceFile, withLock } from "./lock.js";
import type { MarketGroup, MarketKind, MarketSite, ResolvedMarket } from "./market-ref.js";
import { quoted } from "./names.js";
import { inRepo, MARKETS_FILE } from "./paths.js";
import { count } from "./words.js";

export interface ScopeGroup extends MarketGroup {
  /** when its link was last looked up: first when it was pasted, then once a day (refreshGroups) */
  lookedAt?: string;
}

export interface ScopeEntry {
  /** what the person pasted; a `follow` entry is resolved from this again at every pass */
  ref: string;
  chain: ChainId;
  address: Address;
  kind: MarketKind;
  site: MarketSite;
  name: string;
  follow?: boolean;
  /** the contest, opportunity or session it came with; people see one line for all of its markets */
  group?: ScopeGroup;
  active: boolean;
  /**
   * Since when it is not active because its group's link stood for it no longer: it had no money in its pools, say. A later look
   * at the link may bring it back. Without this only a person does, who pastes a link again.
   */
  leftOutAt?: string;
  addedAt: string;
}

const isText = (v: unknown): v is string => typeof v === "string";

const groupOf = (v: unknown): ScopeGroup | undefined => {
  const g = (v ?? {}) as Partial<ScopeGroup>;
  return isText(g.id) && g.id ? { id: g.id, name: isText(g.name) ? g.name : "", ...(isText(g.lookedAt) ? { lookedAt: g.lookedAt } : {}) } : undefined;
};

/** One entry of the file, checked. What decides which market is traded, and how, has to be right; the rest is text. */
function entryOf(raw: unknown, n: number, bad: (why: string) => Error): ScopeEntry {
  const e = (raw ?? {}) as Record<string, unknown>;
  const wrong = (what: string) => bad("market " + n + " in it " + what);
  if (!isText(e.address) || !isAddress(e.address, { strict: false })) throw wrong("has no valid address");
  if (typeof e.chain !== "number" || !(e.chain in CHAINS)) throw wrong("has no valid chain");
  if (e.kind !== "market" && e.kind !== "futarchy") throw wrong('is neither "market" nor "futarchy"');
  if (typeof e.active !== "boolean") throw wrong("does not say whether it is active");
  return {
    ref: isText(e.ref) ? e.ref : e.address,
    chain: e.chain as ChainId,
    address: getAddress(e.address),
    kind: e.kind,
    site: (isText(e.site) ? e.site : "address") as MarketSite,
    name: isText(e.name) ? e.name : "",
    ...(e.follow === true ? { follow: true } : {}),
    ...(groupOf(e.group) ? { group: groupOf(e.group) } : {}),
    active: e.active,
    ...(!e.active && isText(e.leftOutAt) ? { leftOutAt: e.leftOutAt } : {}),
    addedAt: isText(e.addedAt) ? e.addedAt : "",
  };
}

const is = (chain: number, address: Address) => (e: ScopeEntry) => Number(e.chain) === Number(chain) && isAddressEqual(e.address, address);

/** Every market in the list, those no longer active included. `file` is for tests. */
export function readScope(file = MARKETS_FILE): ScopeEntry[] {
  if (!existsSync(file)) return [];
  const bad = (why: string) => new Error(path.basename(file) + " is damaged: " + why + ". Correct it, or delete it and paste your markets again.");
  const text = openable(file, () => readFileSync(file, "utf8"));
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw bad("it is not complete JSON");
  }
  const list = (raw as { markets?: unknown } | null)?.markets;
  if (!Array.isArray(list)) throw bad("it has no list of markets");
  const out: ScopeEntry[] = [];
  list.forEach((r, i) => {
    const e = entryOf(r, i + 1, bad);
    // one active and one not would leave open whether it may be traded
    if (out.some(is(e.chain, e.address))) throw bad(e.address + " on " + CHAIN_SHORT[e.chain] + " is in it twice");
    out.push(e);
  });
  return out;
}

/**
 * Reads the list, changes it and writes it back, while everybody else who wants to change it waits. Never for an AI in its pass: one that
 * a web page has fooled could name that page's own market in an old setting, and the bot itself would put it on the list without a word.
 */
function change<T>(file: string, edit: (all: ScopeEntry[]) => T): T {
  if (insidePass()) throw new Error("A pass does not change what the bot trades. Only the person who owns this bot does.");
  return withLock(file, () => {
    const all = readScope(file);
    const before = JSON.stringify(all);
    const result = edit(all);
    if (JSON.stringify(all) !== before) {
      const text = JSON.stringify({ markets: all }, null, 2) + "\n";
      known({ [inRepo(file)]: text }, { [inRepo(file)]: existsSync(file) ? readFileSync(file, "utf8") : undefined }, () => replaceFile(file, text));
    }
    return result;
  });
}

/** Puts what `ref` turned out to be into the list, active, and returns those entries. One that was retired is active again. */
export function addToScope(found: ResolvedMarket[], ref: string, file = MARKETS_FILE): ScopeEntry[] {
  const now = new Date().toISOString();
  return change(file, (all) =>
    found.map((m) => {
      const old = all.find(is(m.chainId, m.address));
      const e: ScopeEntry = old ?? { ref, chain: m.chainId, address: getAddress(m.address), kind: m.kind, site: m.site, name: m.name, active: true, addedAt: now };
      // An entry that follows a site keeps doing so when the same market is pasted by its own link; a retired one, or a link
      // that follows, starts afresh from what was pasted now.
      if (old && (!old.active || m.follow)) Object.assign(old, { ref, site: m.site, follow: undefined, group: undefined });
      if (m.follow) e.follow = true;
      if (m.group) e.group = { id: m.group.id, name: m.group.name, lookedAt: now };
      Object.assign(e, { kind: m.kind, name: m.name, active: true });
      delete e.leftOutAt;
      if (!old) all.push(e);
      return e;
    }),
  );
}

/** It is traded, or may be again after the next look at its group's link. */
const wanted = (e: ScopeEntry) => e.active || !!e.leftOutAt;

/**
 * Ends new trades in the matching markets for good: only a person who pastes a link again brings them back. What the bot holds
 * there is still closed and collected. Returns those for which that is new.
 */
export function retireFromScope(match: (e: ScopeEntry) => boolean, file = MARKETS_FILE): ScopeEntry[] {
  return change(file, (all) => {
    const retired = all.filter((e) => wanted(e) && match(e));
    for (const e of retired) {
      e.active = false;
      delete e.leftOutAt;
    }
    return retired;
  });
}

/** Whether this is the same link, however it was copied. What follows a question mark counts: on some sites it says which market it is. */
export function sameLink(a: string, b: string): boolean {
  const plain = (ref: string) => ref.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "");
  return plain(a) === plain(b);
}

/** The markets of one chain, those no longer active included. */
export function scopeFor(chain: number, file = MARKETS_FILE): ScopeEntry[] {
  return readScope(file).filter((e) => Number(e.chain) === Number(chain));
}

/**
 * The chains the bot trades this address on now. An address that comes without its chain is taken for the one it trades; one that
 * was removed says nothing about which of two namesakes is meant now.
 */
export function activeChains(address: Address, file = MARKETS_FILE): ChainId[] {
  return readScope(file).filter((e) => e.active && isAddressEqual(e.address, address)).map((e) => e.chain);
}

/** The entry for this market on this chain, active or not; undefined when the bot has nothing to do with it. */
export function inScope(chain: number, address: string, file = MARKETS_FILE): ScopeEntry | undefined {
  return isAddress(address, { strict: false }) ? readScope(file).find(is(chain, address)) : undefined;
}

/** What people see of the list: one line for a market that came alone, one for all markets that came with one link. */
export interface ScopeLine {
  name: string;
  chain: ChainId;
  /** what was pasted for it */
  ref: string;
  /** set for a contest, an opportunity or a session: its markets are never listed one by one */
  group?: MarketGroup;
  entries: ScopeEntry[];
  /** those of them that may be traded; the others are only closed and collected */
  active: ScopeEntry[];
}

export function scopeLines(entries: readonly ScopeEntry[]): ScopeLine[] {
  const lines = new Map<string, ScopeLine>();
  for (const e of entries) {
    // one group can have markets on two chains, and money has to be sent to each of them
    const key = e.chain + "|" + (e.group ? "group|" + e.group.id : e.address);
    const line = lines.get(key) ?? { name: e.group ? e.group.name || e.name : e.name || e.address, chain: e.chain, ref: e.ref, group: e.group, entries: [], active: [] };
    line.entries.push(e);
    if (e.active) line.active.push(e);
    lines.set(key, line);
  }
  return [...lines.values()];
}

type Resolve = (ref: string, opts?: { chain?: ChainId }) => Promise<ResolvedMarket[]>;
// imported when called: market-ref.ts reads the list above, so the two would otherwise need each other to load
const resolveNow: Resolve = async (ref, opts) => (await import("./market-ref.js")).resolveMarkets(ref, opts);
const firstLine = (e: unknown) => (e as Error).message.split("\n")[0];

/**
 * Takes over the markets of a folder or a cloud copy made before markets.json: PASS_MARKET_LIST, whose addresses are on the
 * folder's own chain (CHAIN_ID, Gnosis when unset), and PASS_MARKET_LIST_<chain>. What the list already has is left as it
 * is, a market the person has retired since included. A bad entry is a sentence in `problems` and does not stop the others.
 */
export async function importOldLists(opts: { file?: string; env?: NodeJS.ProcessEnv; resolve?: Resolve } = {}): Promise<{ added: ScopeEntry[]; problems: string[] }> {
  const { file = MARKETS_FILE, env = process.env, resolve = resolveNow } = opts;
  const added: ScopeEntry[] = [];
  const problems: string[] = [];
  const lists = Object.keys(CHAINS).map((c) => ["PASS_MARKET_LIST_" + c, Number(c) as ChainId] as const);
  const work = [["PASS_MARKET_LIST", undefined] as const, ...lists].filter(([name]) => env[name]?.trim());
  if (!work.length) return { added, problems };
  readScope(file); // a damaged file is said once, not once per market
  const { refParts } = await import("./market-ref.js");
  for (const [name, chainOfList] of work) {
    for (const ref of env[name]!.split(/[\s,]+/).filter(Boolean)) {
      try {
        const { chain: named, address, link } = refParts(ref);
        // the variable's chain is for addresses and slugs; a link says where its market is
        const chain = named ?? (link ? undefined : (chainOfList ?? parseChainId(env.CHAIN_ID?.trim() || 100)));
        // no network for what is there already: this runs before every pass. The chain counts: one address can be in the lists
        // of two chains, as two markets.
        const there = (e: ScopeEntry) => (chain === undefined ? e.ref === ref : e.chain === chain && (e.ref === ref || (!!address && isAddressEqual(e.address, address))));
        if (readScope(file).some(there)) continue;
        const found = await resolve(ref, { chain });
        // looked at again in one step with the change: it may have been added, or removed, while the chain was being asked
        withLock(file, () => {
          for (const m of found) if (!inScope(m.chainId, m.address, file)) added.push(...addToScope([m], ref, file));
        });
      } catch (e) {
        problems.push(name + ": " + ref + ": " + firstLine(e));
      }
    }
  }
  return { added, problems };
}

/**
 * Asks again what the links that mean "the current one" stand for (Riskline has a new market every quarter). One that has
 * moved on retires its old market and adds the new one. A site that does not answer changes nothing. Call it before a pass.
 */
export async function refreshFollowed(opts: { file?: string; resolve?: Resolve } = {}): Promise<{ moved: Array<{ from: ScopeEntry; to: ScopeEntry }>; problems: string[] }> {
  const { file = MARKETS_FILE, resolve = resolveNow } = opts;
  const moved: Array<{ from: ScopeEntry; to: ScopeEntry }> = [];
  const problems: string[] = [];
  for (const old of readScope(file).filter((e) => e.active && e.follow)) {
    try {
      const [now, ...more] = await resolve(old.ref);
      if (!now || more.length) throw new Error("the link no longer stands for one market.");
      if (is(now.chainId, now.address)(old)) continue;
      withLock(file, () => {
        const still = inScope(old.chain, old.address, file);
        if (!still?.active || !still.follow) return; // the person has removed it while the site was being asked
        const [to] = addToScope([now], old.ref, file);
        const [from] = retireFromScope(is(old.chain, old.address), file);
        moved.push({ from, to });
      });
    } catch (e) {
      problems.push(old.ref + ": " + firstLine(e));
    }
  }
  return { moved, problems };
}

/** The next look comes after so long: with the first round of the next day, whatever time of the day the link was pasted. */
const LOOK_AGAIN_MS = 20 * 3600_000;
/** For all looks of one run together, because its trades wait meanwhile. The biggest contest took 20 seconds on 23 December 2026. */
const LOOKS_MS = 5 * 60_000;
/** A group in which nothing could be traded for so long is not looked up any more: most of them are over. */
const GIVE_UP_MS = 30 * 24 * 3600_000;

/** The groups in the list whose links are still looked up. */
function groupsOf(entries: readonly ScopeEntry[], now = Date.now()): ScopeEntry[][] {
  const groups = new Map<string, ScopeEntry[]>();
  for (const e of entries) if (e.group) groups.set(e.group.id, [...(groups.get(e.group.id) ?? []), e]);
  return [...groups.values()].filter((g) => g.some((e) => e.active || now - Date.parse(e.leftOutAt ?? "") < GIVE_UP_MS));
}

/** Whether a look at the link may still bring new trades into a line in which nothing can be traded now. */
export const comesBack = (line: ScopeLine): boolean => !line.active.length && groupsOf(line.entries).length > 0;

const lastLook = (group: readonly ScopeEntry[]) => Math.max(...group.map((e) => Date.parse(e.group!.lookedAt ?? e.addedAt) || 0));
/** The groups whose link has not been looked up for a day. (Math.abs: a clock that was wrong once must not put it off for years.) */
const due = (file: string) => groupsOf(readScope(file)).filter((g) => Math.abs(Date.now() - lastLook(g)) > LOOK_AGAIN_MS);
export const groupsDue = (file = MARKETS_FILE): boolean => due(file).length > 0;

/** What a look has changed in a group. */
interface Look {
  added: ScopeEntry[];
  back: ScopeEntry[];
  ended: ScopeEntry[];
  /** nothing in it can be traded now */
  empty: boolean;
}

/** Writes down what the link of a group stands for now. `found` is undefined when something did not answer: then the list stays as it is. */
function noteLook(id: string, ref: string, found: ResolvedMarket[] | undefined, file: string): Look {
  const now = new Date().toISOString();
  return change(file, (all) => {
    const look: Look = { added: [], back: [], ended: [], empty: false };
    const mine = all.filter((e) => e.group?.id === id);
    if (!mine.some(wanted)) return look; // the person has removed it while the site was being asked
    for (const e of mine) e.group!.lookedAt = now;
    if (!found) return look;
    for (const m of found) {
      const old = all.find(is(m.chainId, m.address));
      const here = mine.filter((e) => e.chain === m.chainId);
      if (old?.leftOutAt) {
        old.active = true;
        delete old.leftOutAt;
        look.back.push(old);
      } else if (!old && (!here.length || here.some(wanted))) {
        const e: ScopeEntry = { ref, chain: m.chainId, address: getAddress(m.address), kind: m.kind, site: m.site, name: m.name, ...(m.group ? { group: { id: m.group.id, name: m.group.name, lookedAt: now } } : {}), active: true, addedAt: now };
        all.push(e);
        look.added.push(e);
      } // any other is traded already, or a person took it off the list
    }
    // The same link can come to mean something else, when people begin to trade the market itself that had only carried these.
    // Then the answer says nothing about them.
    if (!found.length || found.some((m) => m.group?.id === id)) {
      look.ended = mine.filter((e) => e.active && !found.some((m) => is(m.chainId, m.address)(e)));
      for (const e of look.ended) Object.assign(e, { active: false, leftOutAt: now });
    }
    look.empty = !mine.some((e) => e.active) && !look.added.length;
    return look;
  });
}

const inTime = <T>(ms: number, work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("no answer within " + Math.round(ms / 1000) + " seconds")), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

/** Until the chain answers, for about a minute: a laptop that has just woken needs that long to find its network again. */
async function answers(chain: ChainId): Promise<void> {
  const [{ getPublicClient }, { withRetry }] = await Promise.all([import("./clients.js"), import("./dex.js")]);
  await withRetry(() => getPublicClient(chain).getChainId(), "chain " + chain, 8);
}

/** Whose it is what is held where no new trade is made depends on who signs. won.ts needs this file, so it is asked only when there is something to say. */
const stays = async (it: string): Promise<string> => (await import("./won.js")).whatStays("What the agents hold in " + it + " stays theirs.", it);

/**
 * Looks up once a day what the link of each group stands for now, and returns what changed in sentences. Markets of a contest
 * get money later, or are added to it later: they come into the list. One that cannot be traded any more gets no new trades,
 * until a later look finds it again. When something does not answer, everything stays as it is until the next day.
 *
 * `silent`: chains known not to answer now. One that is found not to answer is added to it.
 */
export async function refreshGroups(opts: { file?: string; resolve?: Resolve; awake?: (chain: ChainId) => Promise<unknown>; limitMs?: number; silent?: Set<number> } = {}): Promise<string[]> {
  const { file = MARKETS_FILE, resolve = resolveNow, awake = answers, limitMs = LOOKS_MS, silent = new Set<number>() } = opts;
  const said: string[] = [];
  const until = Date.now() + limitMs;
  for (const group of due(file)) {
    const { ref, chain, group: its } = group.find(wanted)!;
    const name = quoted(its!.name || ref, 120);
    if (silent.has(chain)) continue;
    if (Date.now() >= until) break; // the next run goes on with the others
    try {
      await awake(chain);
    } catch {
      silent.add(chain); // without a network this is not the look of the day: the next run tries again
      continue;
    }
    const { MarketRefError, refParts } = await import("./market-ref.js");
    let found: ResolvedMarket[] | undefined;
    let why = "";
    try {
      found = await inTime(Math.max(1, until - Date.now()), resolve(ref, { chain: refParts(ref).link ? undefined : chain }));
      if (!found.length) throw new Error("the link stands for nothing.");
    } catch (e) {
      const no = e instanceof MarketRefError && !e.later;
      found = no ? [] : undefined;
      why = no ? firstLine(e) : (((e as Error).cause as Error | undefined)?.message || (e as Error).message).split("\n")[0].slice(0, 160);
    }
    const { added, back, ended, empty } = noteLook(its!.id, ref, found, file);
    if (!found) said.push("The link of " + name + " could not be looked up again (" + why + "). The bot goes on with the markets it knows, and looks again tomorrow.");
    if (added.length) said.push(name + " has " + count(added.length, "new market") + ", and the bot trades " + (added.length === 1 ? "it" : "them") + " too.");
    if (back.length) said.push(count(back.length, "market") + " of " + name + " can be traded again, and the bot does.");
    if (ended.length && empty) said.push("There are no new trades in " + name + " for now. " + (why || "Nothing in it can be traded.") + " The bot looks again once a day.");
    else if (ended.length) said.push(count(ended.length, "market") + " of " + name + " cannot be traded any more: no new trades there. " + (await stays(ended.length === 1 ? "it" : "them")));
  }
  return said;
}

/**
 * All of the above, as every cycle and every pass begins, with what changed and what went wrong said in sentences. `groups: false`
 * leaves out the daily look at the groups, which can take minutes: for a person who is waiting, and for whoever does it later.
 */
export async function freshenScope(opts: { file?: string; env?: NodeJS.ProcessEnv; resolve?: Resolve; awake?: (chain: ChainId) => Promise<unknown>; groups?: boolean; say?: (line: string) => void } = {}): Promise<void> {
  const { say = console.log, groups = true, ...rest } = opts;
  const old = await importOldLists(rest);
  for (const line of scopeLines(old.added)) say("MARKETS  " + quoted(line.name, 120) + " was in .env and is now in the list of markets");
  const { moved, problems } = await refreshFollowed(rest);
  for (const { from, to } of moved) say("MARKETS  " + quoted(to.name, 120) + " has taken the place of " + quoted(from.name, 120) + ": from now on the bot trades the new one. " + (await stays("the old one"))); // prettier-ignore
  for (const p of [...old.problems, ...problems]) say("MARKETS  " + p);
  if (groups) for (const line of await refreshGroups(rest)) say("MARKETS  " + line);
}
