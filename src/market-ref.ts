/**
 * The only way a pasted link, a name or an address becomes a market. Every command goes through here, because a wrong
 * answer means trading the wrong market:
 *
 *  - One address can be two different markets: every one of Base's 196 markets has a namesake on Optimism (23 December
 *    2026), because the two factories share an address and a market's address follows from its factory's address and count
 *    alone. So the chain in a link is final (--chain never overrides it), and an address that is a market on two chains is
 *    refused until the chain is named.
 *  - A futarchy proposal must never be read as an ordinary market. The contract itself is asked, every time: app.seer.pm
 *    lists the Yes/No proposals next to its markets and does not know the others at all.
 *  - A link counts only when its host is exactly one of Seer's, after real URL parsing: app.seer.pm.evil.com and
 *    evil.com/?x=app.seer.pm/markets/100/0x.. are not Seer. The host proves nothing about the market: Seer's pages open any
 *    address. So one of Seer's factories has to have made it, and every market above it (origin.ts).
 *  - A name counts only when Seer's site answers with exactly that name. It looks names up without the chain, and would
 *    otherwise give the namesake on the other one. No market is ever searched for by its words.
 *  - An endpoint or a website that did not answer has not said "no". Where that leaves a doubt, the market is refused.
 *
 * What a site or a contract returns is data: names are cleaned before anyone reads them, addresses are checked on-chain.
 *
 * resolveMarkets() gives all that a link stands for, for the list of markets: a contest, or a question that is spread over
 * several markets (groups.ts). resolveMarket() gives the one market a command works on, and never something near it.
 */
import { getAddress, isAddress, parseAbi, type Address, type PublicClient } from "viem";
import { chainServedBy, getPublicClient } from "./clients.js";
import { appMarketUrl, CHAIN_SHORT, CHAINS, parseChainId, type ChainId } from "./config.js";
import { CONTEST_CHAIN, contestCalled, type Contest } from "./contests.js";
import { withRetry } from "./dex.js";
import { holdsSignIn, pastedSecret } from "./env.js";
import { FUTARCHY_CHAINS, futarchyUrl } from "./futarchy.js";
import { allOf, around, contestMarkets, NoGroup, type Found } from "./groups.js";
import { MULTICALL3 } from "./many.js";
import { cleanName, quoted, visible } from "./names.js";
import { originOf, type Origin } from "./origin.js";
import { activeChains } from "./scope.js";
import { fetchSeerMarket, labSet } from "./seer-api.js";
import { list } from "./words.js";

export { cleanName };

/** Which engine trades it: an ordinary market prices chances, a futarchy proposal prices an asset in each answer's world. */
export type MarketKind = "market" | "futarchy";
export type MarketSite = "app" | "deep" | "futarchy" | "opportunity" | "riskline" | "foresight" | "lab" | "address";

export interface MarketGroup {
  id: string;
  name: string;
}

export interface ResolvedMarket {
  chainId: ChainId;
  /** what every command takes: the Seer market, or the futarchy proposal */
  address: Address;
  kind: MarketKind;
  site: MarketSite;
  name: string;
  /** a page a person can open */
  link: string;
  /** the link means "the current one" and must be resolved again at every pass (Riskline) */
  follow?: boolean;
  /**
   * Set when a link stands for several markets that belong together: a deep.seer.pm contest, a question spread over several
   * markets, a Foresight session. The id is stable and starts with its kind ("deep:", "opportunity:", "foresight:", "children:", "lab:");
   * the name is for people.
   */
  group?: MarketGroup;
  /** what a person should know, in a few plain sentences. What concerns a whole group stands on its first market only. */
  note?: string;
}

/** What went wrong, in one plain sentence. `later`: something did not answer, so the same thing may work in a while. */
export class MarketRefError extends Error {
  constructor(
    message: string,
    readonly later = false,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}

export interface ResolveOptions {
  /** the chain a person named (--chain): it settles an address or a name, and a link to another chain is then refused */
  chain?: ChainId;
  /** an endpoint of that chain (--rpc); when nothing else names the chain, the endpoint does */
  rpc?: string;
  /** who is asked; tests give their own */
  sources?: Sources;
}

/** What stands at an address on one chain, as the contract itself says. */
export interface OnChain {
  is: "market" | "futarchy" | "old market" | "other contract" | "nothing";
  name: string;
  /** an ordinary market's type: 1 scalar, 2 one answer, 3 multi-select */
  template?: number;
}

/** What a link stands for, as groups.ts finds it. */
export interface Stands {
  group?: MarketGroup;
  markets: Array<{ address: Address; name: string }>;
  left?: number;
  note?: string;
}

/** Every one of these throws when something did not answer, and NoGroup when there is nothing to trade. */
export interface Sources {
  look(chain: ChainId, address: Address): Promise<OnChain>;
  /** who made it, and what may therefore be done with it */
  origin(chain: ChainId, address: Address): Promise<Pick<Origin, "may" | "why">>;
  /** Seer's own list, by name: undefined when it has no such market on that chain */
  lookUp(chain: ChainId, slug: string): Promise<{ address: Address } | undefined>;
  around(chain: ChainId, address: Address, how: "any" | "part" | "session"): Promise<Stands>;
  contest(c: Contest): Promise<Stands>;
  /** the app.seer.pm links of a set on seer-lab.netlify.app; undefined when it has no such set */
  lab(id: string): Promise<{ name: string; links: string[] } | undefined>;
  allOf(chain: ChainId, addresses: Address[], group: MarketGroup, what: string): Promise<Stands>;
  /** Riskline's current market, as its site says; `ends` is the end of its quarter in unix seconds */
  riskline(): Promise<{ chain: number; address: string; quarter?: string; ends?: number }>;
  /** the chains the bot trades this address on now (markets.json) */
  listed(address: Address): ChainId[];
  /** the chain an endpoint serves */
  chainOf(rpc: string): Promise<number>;
}

/** Every site that shows Seer's markets, seen live on 2026-12-23. The netlify.app names are the same sites, or copies of them. */
const SITES = new Map<string, MarketSite>([
  ["app.seer.pm", "app"],
  ["seer.pm", "app"],
  ["seer-pm.netlify.app", "app"],
  ["seer-landing.netlify.app", "app"],
  ["seer-circles.netlify.app", "app"],
  ["circles-markets.netlify.app", "app"],
  ["futarchy.seer.pm", "futarchy"],
  ["seer-futarchy.netlify.app", "futarchy"],
  ["futarchy.fi", "futarchy"],
  ["app.futarchy.fi", "futarchy"],
  ["risk.seer.pm", "riskline"],
  ["risk-pricing-ui.netlify.app", "riskline"],
  ["deep.seer.pm", "deep"],
  ["deep-pm.netlify.app", "deep"],
  ["opportunity.seer.pm", "opportunity"],
  ["opportunity-markets.netlify.app", "opportunity"],
  ["foresight.kleros.io", "foresight"],
  ["kleros-foresight.netlify.app", "foresight"],
  ["seer-lab.netlify.app", "lab"],
]);
const ALL: ChainId[] = [100, 10, 8453, 1];
const PASTE = "Paste the link of a market's page on app.seer.pm or another of Seer's sites.";
const TEST_MONEY = "Nothing there has a value, and this bot does not trade it.";
const DOCUMENTS = "That is Seer's documentation, not a market. " + PASTE;
const FOR_PROGRAMS = "That address is for programs, not the page of a market. " + PASTE;
/** Sites that are Seer's, and why nothing on them is taken. */
const NOT_TAKEN = new Map<string, string>([
  ["testnet.seer.pm", "That is Seer's test site. " + TEST_MONEY],
  ["seer-testnet.netlify.app", "That is Seer's test site. " + TEST_MONEY],
  ["docs.seer.pm", DOCUMENTS],
  ["seer-3.gitbook.io", DOCUMENTS],
  ["api.futarchy.seer.pm", FOR_PROGRAMS],
  ["seer-futarchy-api.netlify.app", FOR_PROGRAMS],
  ["seer-api-gateway.netlify.app", FOR_PROGRAMS],
  // it gives its market a name of its own, which nothing but its program code turns into an address
  ["impact-futures.netlify.app", "This bot cannot tell which market that page is about. Follow the page's own link to Seer, and paste the link of the market's page there."],
]);
/** Sepolia and Chiado: Seer has markets there too, for trying things out. */
const TEST_CHAINS = [11155111, 10200];
/** The chain Foresight makes all of its markets on; its links do not name it. */
const FORESIGHT_CHAIN: ChainId = 100;

const chainNames = (chains: readonly ChainId[], last?: string) => list(chains.map((c) => CHAIN_SHORT[c]), last);
const chainFlags = (chains: readonly ChainId[]) => list(chains.map((c) => "--chain " + c + " for " + CHAIN_SHORT[c]), "or");

// ---------------------------------------------------------------- reading what was pasted (no network)

const CUT_SHORT = /…|\.{3}/;
const BEFORE = "<([{\"'`“”‘’«*";
const AFTER = ">)]}\"'`“”‘’»*.,;:!?";
/** what an address or a name never has, and a link always does */
const LINK = /[./\\:?#@]/;

/** Takes off what surrounds a link in a sentence: brackets, quotes, a full stop. One that was cut short is left to be refused. */
function tidy(text: string): string {
  const t = visible(text).trim(); // chat programs put characters into links that nobody sees
  if (CUT_SHORT.test(t)) return t;
  // counted, not matched: a pattern takes minutes for a long text of such marks that ends in something else
  let from = 0;
  let to = t.length;
  while (from < to && BEFORE.includes(t[from])) from++;
  while (to > from && AFTER.includes(t[to - 1])) to--;
  return t.slice(from, to).trim();
}

/** What a reference says by itself, before anyone is asked. */
type Ref =
  | { site: "address"; address: Address }
  | { site: "app" | "opportunity"; chain?: ChainId; address?: Address; slug?: string }
  | { site: "futarchy"; address: Address }
  | { site: "riskline"; asset: boolean }
  /** the market that the session's own markets hang on; it is not one of them */
  | { site: "foresight"; chain: ChainId; session: Address }
  | { site: "deep"; contest: string }
  | { site: "lab"; set: string };

function knownChain(text: string): ChainId {
  const chain = Number(text);
  if (TEST_CHAINS.includes(chain)) throw new MarketRefError("That market is on a test network. " + TEST_MONEY);
  if (!(chain in CHAINS)) throw new MarketRefError("That market is on chain " + chain + ", which this bot does not trade. It trades " + chainNames(ALL) + ".");
  return chain as ChainId;
}

function addressOrSlug(text: string): { address: Address } | { slug: string } {
  const t = text.trim().toLowerCase();
  if (/^0x[0-9a-f]{40}$/.test(t)) return { address: getAddress(t) };
  // as long as a private key: it is not repeated, and not sent anywhere
  if (/^(0x)?[0-9a-f]{64}$/.test(t)) throw new MarketRefError("That is not a market's address: it is 64 characters long, and an address has 40. Never paste a private key. " + PASTE);
  if (/^0x[0-9a-f]*$/.test(t)) throw new MarketRefError("That address is " + (t.length < 42 ? "not complete" : "too long") + ": it has " + (t.length - 2) + " characters after 0x, and it needs 40. Copy it again.");
  if (!/^[\p{L}\p{N}_-]{1,300}$/u.test(t)) throw new MarketRefError("That does not look like a market. " + PASTE);
  return { slug: t };
}

function readLink(t: string): Ref {
  let u: URL;
  try {
    u = new URL(/^https?:/i.test(t) ? t : t.startsWith("//") ? "https:" + t : "https://" + t);
  } catch {
    throw new MarketRefError("That is not a link. " + PASTE);
  }
  const name = u.hostname.replace(/^www\./, "");
  const site = u.username || u.password || u.port ? undefined : SITES.get(name);
  if (!site) {
    const host = cleanName(u.host, 80);
    const why = SITES.has(name) ? "That is not an ordinary link to " + name : /^(.+\.)?seer\.pm$/.test(name) ? "This bot does not take links to " + host : host + " is not one of Seer's sites";
    throw new MarketRefError(NOT_TAKEN.get(name) ?? why + ". " + PASTE);
  }
  let parts: string[];
  try {
    // seer.pm links to the app the old way, with the page behind a #; the app itself only looks before it
    parts = (u.pathname === "/" && u.hash.startsWith("#/") ? u.hash.slice(1).split("?")[0] : u.pathname).split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    throw new MarketRefError("That link is damaged. Copy it again from the market's page.");
  }
  const page = parts[0]?.toLowerCase();
  const not = (what: string, open: string) => new MarketRefError("That link is not the page of " + what + ". Open " + open + " and copy the link of its page.");
  if (site === "app" || site === "opportunity") {
    // /markets/<chain>/<address or name>, and /verify after it or /verification-check/ in place of /markets/ for the pages a
    // market is verified on. ?outcome= is left alone: it says which outcome the page shows first, and on opportunity.seer.pm
    // it even counts through all parts of the question. A link is about the whole market.
    const more = parts.slice(3).join("/").toLowerCase();
    if (page === "collections") throw new MarketRefError("That is a list of markets. Open the ones you want, and paste the links of their pages.");
    if ((page !== "markets" && page !== "verification-check") || !/^\d+$/.test(parts[1] ?? "") || !parts[2] || (more && more !== "verify")) throw site === "app" ? not("a market", "the market on app.seer.pm") : not("an opportunity", "one on opportunity.seer.pm");
    return { site, chain: knownChain(parts[1]), ...addressOrSlug(parts[2]) };
  }
  if (site === "deep") {
    const id = (page === "contests" && parts.length === 2 ? parts[1] : page === "run" && parts.length === 1 ? (u.searchParams.get("id") ?? "") : "").trim().toLowerCase();
    if (!/^[a-z0-9-]{1,60}$/.test(id)) throw not("a contest", "one on deep.seer.pm");
    return { site, contest: id };
  }
  if (site === "foresight") {
    if (page !== "market" || parts.length !== 2 || !/^0x[0-9a-f]{40}$/i.test(parts[1])) throw not("a session", "one on foresight.kleros.io");
    return { site, chain: FORESIGHT_CHAIN, session: getAddress(parts[1].toLowerCase()) };
  }
  if (site === "lab") {
    if (page === "f" || page === "forecast") throw new MarketRefError("That is a forecast with play money, so there is nothing to trade.");
    if (page !== "s" || parts.length !== 2 || !/^[a-z0-9]{4,40}$/i.test(parts[1])) throw not("a market", "the market on seer-lab.netlify.app");
    return { site, set: parts[1] };
  }
  if (site === "futarchy") {
    // /markets/<address> for the pages the site prerenders, /market?proposalId=<address> for any proposal (older links
    // say marketId, address, proposal or market)
    const named = [page === "markets" ? parts[1] : undefined, ...[...u.searchParams].filter(([k]) => /^(proposalid|marketid|address|proposal|market)$/i.test(k)).map(([, v]) => v)];
    const ids = [...new Set(named.map((v) => v?.trim().toLowerCase()).filter((v): v is string => /^0x[0-9a-f]{40}$/.test(v ?? "")))];
    if ((page !== "markets" && page !== "market") || parts.length > (page === "markets" ? 2 : 1) || !ids.length) throw not("a proposal", "the proposal on futarchy.seer.pm");
    if (ids.length > 1) throw new MarketRefError("That link names two different proposals. Open the one you mean and copy the link of its page.");
    return { site, address: getAddress(ids[0]) };
  }
  // Riskline: every page of the site is about its current market. One that names a market of its own, or a page this bot has
  // not seen, could be about an older one.
  if (!["predict", "asset", "history", "guide", undefined].includes(page) && !(page === "quarters" && parts.length === 1)) throw new MarketRefError("This bot does not know that Riskline page. Paste https://risk.seer.pm for its current market.");
  if (/0x[0-9a-f]{40}/i.test(u.search + u.hash)) throw new MarketRefError("That Riskline link names one particular market. Paste https://risk.seer.pm for the current one, or the app.seer.pm link of the one you mean.");
  return { site: "riskline", asset: page === "asset" };
}

function readRef(text: string): Ref {
  const t = tidy(text);
  if (!t) throw new MarketRefError("There is no market in that. " + PASTE);
  if (holdsSignIn(t)) throw new MarketRefError(pastedSecret(t) + " " + PASTE); // it looks like the name of a market, and would be looked up at Seer
  if (CUT_SHORT.test(t)) throw new MarketRefError("That was cut short where the dots are. Copy the whole link again.");
  if (/\s/.test(t)) throw new MarketRefError("Give one market at a time, as one link or address.");
  const tail = /^(\d{1,9})[/:](0x[0-9a-f]+)$/i.exec(t); // 100/0x..., the end of an app link
  if (tail) return { site: "app", chain: knownChain(tail[1]), ...addressOrSlug(tail[2]) };
  if (LINK.test(t)) return readLink(t);
  let whole = t;
  try {
    whole = decodeURIComponent(t);
  } catch {
    /* refused below as it is */
  }
  const id = addressOrSlug(whole);
  return "address" in id ? { site: "address", address: id.address } : { site: "app", slug: id.slug };
}

function tokenKind(t: string): "seer" | "link" | "address" | "slug" | "word" {
  if (t.startsWith("--")) return "word"; // an option of a command
  if (/^(\d{1,9}[/:])?0x[0-9a-f]{4}/i.test(t)) return "address";
  if (/^https?:|^\/\//i.test(t) || /^[^/\\?#]+\.[a-z]{2,}([/\\?#]|$)/i.test(t)) {
    let host = "";
    try {
      host = new URL(/^https?:/i.test(t) ? t : "https://" + t.replace(/^\/\//, "")).hostname.replace(/^www\./, "");
    } catch {
      /* not a link after all; still said aloud */
    }
    if (SITES.has(host)) return "seer";
    return /[/\\]/.test(t) ? "link" : "word"; // "e.g." and "report.pdf" are words
  }
  return /^[\p{L}\p{N}_-]+$/u.test(t) && /[\p{L}\p{N}]-|-[\p{L}\p{N}]/u.test(t) ? "slug" : "word";
}

/** Whether `text` is meant as one market: a link to one of Seer's sites, an address, or a slug. It may still not exist. */
export function looksLikeMarketRef(text: string): boolean {
  const t = tidy(text);
  return !!t && !/\s/.test(t) && ["seer", "address", "slug"].includes(tokenKind(t));
}

/**
 * The references in a pasted text: links one per line, a list with commas, or a whole message with a link in it. A link to
 * some other site is kept, so that it is refused aloud instead of a person's link vanishing. Slugs count only in a plain
 * list: in a sentence, "well-known" is not a market.
 */
export function splitRefs(text: string): string[] {
  const tokens = text
    .replace(/\]\(/g, " ") // [name](link)
    .split(/[\s,;<>"`|]+/)
    .map(tidy)
    .filter(Boolean);
  if (tokens.length < 2) return tokens;
  const kinds = tokens.map(tokenKind);
  const plainList = !kinds.includes("word");
  return [...new Set(tokens.filter((_, i) => kinds[i] !== "word" && (plainList || kinds[i] !== "slug")))];
}

/**
 * What a reference says without asking anyone: the chain when it is known, the address when it is the market's own, and
 * whether it is a link at all. A name has neither. Nothing for what cannot be read; resolveMarket() says why.
 */
export function refParts(ref: string): { chain?: ChainId; address?: Address; link?: boolean } {
  try {
    const r = readRef(ref);
    return { chain: "chain" in r ? r.chain : undefined, address: "address" in r ? r.address : undefined, link: LINK.test(tidy(ref)) };
  } catch {
    return {};
  }
}

/** The group that a link names by itself (see MarketGroup.id): a contest, a session, a set. Any other link names a market. */
export function groupIn(ref: string): string | undefined {
  try {
    const r = readRef(ref);
    return r.site === "deep" ? "deep:" + r.contest : r.site === "foresight" ? "foresight:" + r.session : r.site === "lab" ? "lab:" + r.set : undefined;
  } catch {
    return undefined;
  }
}

/** The page of a market, for a person to open. */
export function marketLink(chain: ChainId, address: Address, kind: MarketKind): string {
  return kind === "futarchy" ? futarchyUrl(address) : appMarketUrl(chain, address);
}

// ---------------------------------------------------------------- asking

const lookAbi = parseAbi([
  "function marketName() view returns (string)",
  "function collateralToken2() view returns (address)",
  "function questionsIds() view returns (bytes32[])",
  "function templateId() view returns (uint256)",
]);

/**
 * Proposals answer collateralToken2() and ordinary markets questionsIds(), never the other way round (192 of 192 read on
 * 23 December 2026). Seer's first markets on Gnosis have a name and a type but no questionsIds(); nothing here trades them.
 */
export async function lookAt(client: PublicClient, address: Address): Promise<OnChain> {
  // a revert is the contract's own "I do not have that"; an endpoint that failed is thrown, and withRetry says so in its text
  const ask = <T>(functionName: "marketName" | "collateralToken2" | "questionsIds" | "templateId") =>
    withRetry(() => client.readContract({ address, abi: lookAbi, functionName }) as Promise<T>, functionName + "(" + address + ")").catch((e: Error) => {
      if (/RPC failed after/.test(e.message)) throw e;
      return undefined;
    });
  const has = async (at: Address) => !/^(0x)?$/.test((await client.getCode({ address: at })) ?? "");
  const there = await withRetry(async () => {
    if (await has(address)) return true;
    // an endpoint that has lost its data finds nothing anywhere, and that says nothing about this address
    if (!(await has(MULTICALL3))) throw new Error("it finds no contract at all");
    return false;
  }, "getCode(" + address + ")");
  if (!there) return { is: "nothing", name: "" };
  const [money, questions, name, template] = await Promise.all([ask<Address>("collateralToken2"), ask<unknown[]>("questionsIds"), ask<string>("marketName"), ask<bigint>("templateId")]);
  const is = money !== undefined ? "futarchy" : questions !== undefined ? "market" : name !== undefined && template !== undefined ? "old market" : "other contract";
  return { is, name: cleanName(name ?? ""), template: template === undefined ? undefined : Number(template) };
}

async function risklineNow(): ReturnType<Sources["riskline"]> {
  const get = async (page: string) => {
    const r = await fetch("https://risk.seer.pm" + page, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error("risk.seer.pm answered HTTP " + r.status);
    return r;
  };
  try {
    const all = (await (await get("/api/v1/risk-pricing/markets")).json()) as { chainId: number; markets: Array<{ id: string; quarter?: string; endTime?: number; current?: boolean }> };
    const m = all.markets.find((x) => x.current) ?? all.markets.at(-1);
    if (m?.id) return { chain: Number(all.chainId), address: m.id, quarter: m.quarter, ends: m.endTime };
  } catch {
    /* the page below says it too */
  }
  const html = await (await get("/predict")).text();
  const links = [...new Set([...html.matchAll(/https:\/\/app\.seer\.pm\/markets\/(\d+\/0x[0-9a-fA-F]{40})/g)].map((m) => m[1].toLowerCase()))];
  if (links.length !== 1) throw new Error("risk.seer.pm/predict links to " + links.length + " markets");
  const [chain, address] = links[0].split("/");
  return { chain: Number(chain), address };
}

/** Ends a question nobody answers: an endpoint that hangs must not keep a person waiting for minutes. */
function within<T>(ms: number, what: string, asked: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(what + " did not answer in " + ms / 1000 + " seconds")), ms)));
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

/** The real answers. `rpc` is an endpoint of `rpcChain` and is used for that chain only. */
function live(rpc: string | undefined, rpcChain: () => ChainId | undefined): Sources {
  const client = (chain: ChainId) => getPublicClient(chain, chain === rpcChain() ? rpc : undefined) as PublicClient;
  const short = ({ markets, ...rest }: Found): Stands => ({ ...rest, markets: markets.map((p) => ({ address: p.levels[p.levels.length - 1].market, name: cleanName(p.levels[p.levels.length - 1].name) })) });
  return {
    look: (chain, address) => within(60_000, CHAIN_SHORT[chain], lookAt(client(chain), address)),
    origin: (chain, address) => within(60_000, CHAIN_SHORT[chain], originOf(client(chain), chain, address)),
    lookUp: async (chain, slug) => {
      const m = await fetchSeerMarket(chain, slug);
      return m && { address: getAddress(m.id) };
    },
    // the biggest contest takes 20 seconds
    around: async (chain, address, how) => short(await within(180_000, "Seer", around(client(chain), chain, address, how))),
    contest: async (c) => short(await within(180_000, "Seer", contestMarkets(client(CONTEST_CHAIN), c))),
    lab: labSet,
    allOf: async (chain, addresses, group, what) => short(await within(180_000, "Seer", allOf(client(chain), chain, addresses, group, what))),
    riskline: risklineNow,
    listed: (address) => activeChains(address),
    chainOf: async (urls) => {
      const ids = await Promise.all(urls.split(",").map((u) => chainServedBy(u.trim())));
      if (new Set(ids).size !== 1) throw new Error("the endpoints serve different chains: " + ids.join(", "));
      return ids[0];
    },
  };
}

type Answer = { chain: ChainId; found?: OnChain; error?: unknown };
/** Every chain's answer about one address; a chain that could not be asked has an error in its place. */
const askEach = (src: Sources, chains: readonly ChainId[], address: Address): Array<Promise<Answer>> =>
  chains.map((chain) => src.look(chain, address).then((found) => ({ chain, found }), (error: unknown) => ({ chain, error })));

const tradeable = (a: Answer): a is Answer & { found: OnChain & { is: MarketKind } } => a.found?.is === "market" || a.found?.is === "futarchy";

async function look(src: Sources, chain: ChainId, address: Address): Promise<OnChain> {
  try {
    return await src.look(chain, address);
  } catch (e) {
    throw new MarketRefError("Could not read " + CHAIN_SHORT[chain] + " just now, so this market could not be checked. Try again in a few minutes.", true, e);
  }
}

// ---------------------------------------------------------------- resolving

/** One address, two markets: both by name, so that a person sees which one they mean. */
const several = (address: Address, hits: Array<{ chain: ChainId; found?: OnChain }>) =>
  new MarketRefError(address + " is one market on " + list(hits.map((h) => CHAIN_SHORT[h.chain] + (h.found?.name ? " (" + quoted(h.found.name) + ")" : "")), "and another on") + ". Paste the link of the one you mean, or add " + chainFlags(hits.map((h) => h.chain)) + ".");

const wrongChain = (is: ChainId, asked: ChainId) => new MarketRefError("That link is for a market on " + CHAIN_SHORT[is] + ", not on " + CHAIN_SHORT[asked] + ". Leave out --chain, or paste the link of the one on " + CHAIN_SHORT[asked] + ".");

/** The chain of an address that came without one: where markets.json has it, else the only chain it is a market on. */
async function findChain(address: Address, src: Sources): Promise<{ chain: ChainId; found: OnChain }> {
  const known = src.listed(address);
  if (known.length > 1) throw several(address, await Promise.all(askEach(src, known, address)));
  if (known.length === 1) return { chain: known[0], found: await look(src, known[0], address) };
  const answers = await Promise.all(askEach(src, ALL, address));
  const hits = answers.filter(tradeable);
  if (hits.length > 1) throw several(address, hits);
  const silent = answers.filter((a) => a.error !== undefined);
  if (silent.length)
    throw new MarketRefError("Could not read " + chainNames(silent.map((a) => a.chain)) + " just now, and the same address can be a different market there. Paste the market's link, or add --chain with its chain, or try again in a few minutes.", true, silent[0].error);
  if (hits.length) return { chain: hits[0].chain, found: hits[0].found };
  const old = answers.find((a) => a.found?.is === "old market");
  if (old) throw new MarketRefError(address + " is one of Seer's first markets, on " + CHAIN_SHORT[old.chain] + ", which this bot cannot trade.");
  const other = answers.filter((a) => a.found?.is === "other contract").map((a) => a.chain);
  if (other.length) throw new MarketRefError(address + " is a contract on " + chainNames(other) + ", but not a Seer market. " + PASTE);
  throw new MarketRefError("There is no market at " + address + " on " + chainNames(ALL, "or") + ". Check the address, or paste the link of the market's page.");
}

/** Why there is nothing to trade at an address on the chain it was given for, and where it is instead, if anywhere. */
async function notThere(address: Address, chain: ChainId, found: OnChain, src: Sources): Promise<MarketRefError> {
  const elsewhere = (await Promise.all(askEach(src, ALL.filter((c) => c !== chain), address))).filter(tradeable).map((a) => a.chain);
  const here =
    found.is === "old market"
      ? address + " is one of Seer's first markets, which this bot cannot trade."
      : found.is === "other contract"
        ? address + " is a contract on " + CHAIN_SHORT[chain] + ", but not a Seer market."
        : "There is no market at " + address + " on " + CHAIN_SHORT[chain] + ".";
  return new MarketRefError(here + (elsewhere.length ? " There is one on " + chainNames(elsewhere) + ": if you mean that one, paste its link or use " + chainFlags(elsewhere) + "." : " Check the address, or paste the link of the market's page."));
}

async function findSlug(slug: string, chain: ChainId | undefined, src: Sources): Promise<{ chain: ChainId; address: Address }> {
  const called = 'called "' + cleanName(slug, 120) + '"';
  const answers = await Promise.all((chain === undefined ? ALL : [chain]).map((c) => src.lookUp(c, slug).then((m) => ({ chain: c, m, error: undefined }), (error: unknown) => ({ chain: c, m: undefined, error }))));
  const hits = answers.flatMap((a) => (a.m ? [{ chain: a.chain, address: a.m.address }] : []));
  if (hits.length > 1) throw new MarketRefError("Seer has a market " + called + " on " + chainNames(hits.map((h) => h.chain)) + ". Paste the link of the one you mean, or add " + chainFlags(hits.map((h) => h.chain)) + ".");
  const silent = answers.find((a) => a.error !== undefined);
  if (silent) throw new MarketRefError("Seer's website did not answer, so the market " + called + " could not be looked up. Try again in a few minutes, or paste the link of the market's page.", true, silent.error);
  if (hits.length) return hits[0];
  const elsewhere = chain === undefined ? [] : (await Promise.all(ALL.filter((c) => c !== chain).map((c) => src.lookUp(c, slug).then((m) => (m ? [c] : []), () => [])))).flat();
  throw new MarketRefError("Seer has no market " + called + (chain === undefined ? "" : " on " + CHAIN_SHORT[chain]) + ". " + (elsewhere.length ? "It has one on " + chainNames(elsewhere) + ": if you mean that one, paste its link or use " + chainFlags(elsewhere) + "." : PASTE));
}

/** A contract can answer like a market without being one: one of Seer's factories has to have made it, and all above it. */
async function made(chain: ChainId, address: Address, kind: MarketKind, site: MarketSite, name: string, src: Sources): Promise<ResolvedMarket> {
  let from: Pick<Origin, "may" | "why">;
  try {
    from = await src.origin(chain, address);
  } catch (e) {
    throw new MarketRefError("Could not check on " + CHAIN_SHORT[chain] + " just now whether this market is one of Seer's. Try again in a few minutes.", true, e);
  }
  if (from.may === "never") throw new MarketRefError(from.why ?? "That is not one of Seer's markets.");
  return { chainId: chain, address, kind, site, name: name || "(no name)", link: marketLink(chain, address, kind), ...(from.may === "leave" && from.why ? { note: from.why } : {}) };
}

/**
 * What a link stands for, as every command takes it. What is said about the whole group stands on its first market. Not `whole`:
 * one market is wanted, and that is never the last one of several that can still be traded.
 */
async function together(chain: ChainId, site: MarketSite, whole: boolean, asked: Promise<Stands>): Promise<ResolvedMarket[]> {
  let s: Stands;
  try {
    s = await asked;
  } catch (e) {
    if (e instanceof NoGroup) throw new MarketRefError(e.message);
    throw new MarketRefError("Not everything this link stands for could be read just now, so nothing was taken. Try again in a few minutes.", true, e);
  }
  const all = s.markets.length + (s.left ?? 0);
  if (!whole && all !== 1) throw new MarketRefError("That link stands for " + all + " markets. Give the app.seer.pm link or the address of one of them. npm run group with the same link shows all of them.");
  return s.markets.map((m, i) => ({ chainId: chain, address: m.address, kind: "market", site, name: m.name || "(no name)", link: marketLink(chain, m.address, "market"), ...(s.group ? { group: s.group } : {}), ...(i === 0 && s.note ? { note: s.note } : {}) }));
}

interface One {
  site: MarketSite;
  chain?: ChainId;
  address?: Address;
  slug?: string;
}
async function resolveApp(r: One, asked: ChainId | undefined, src: Sources): Promise<ResolvedMarket> {
  const inLink = r.chain;
  if (inLink !== undefined && asked !== undefined && inLink !== asked) throw wrongChain(inLink, asked);
  let chain = inLink ?? asked;
  let address = r.address;
  let found: OnChain | undefined;
  if (address === undefined) ({ chain, address } = await findSlug(r.slug!, chain, src));
  else if (chain === undefined) ({ chain, found } = await findChain(address, src));
  found ??= await look(src, chain, address);
  if (found.is !== "market" && found.is !== "futarchy") throw await notThere(address, chain, found, src);
  return await made(chain, address, found.is, r.site, found.name, src);
}

async function resolveContest(id: string, asked: ChainId | undefined, whole: boolean, src: Sources): Promise<ResolvedMarket[]> {
  const c = contestCalled(id);
  if (!c) throw new MarketRefError("This bot does not know the contest " + quoted(id) + " yet, and its page does not say which markets are in it. Open the ones you want on app.seer.pm and paste the links of their pages.");
  if (asked !== undefined && asked !== CONTEST_CHAIN) throw wrongChain(CONTEST_CHAIN, asked);
  return await together(CONTEST_CHAIN, "deep", whole, src.contest(c));
}

async function resolveSet(id: string, asked: ChainId | undefined, whole: boolean, src: Sources): Promise<ResolvedMarket[]> {
  let set: Awaited<ReturnType<Sources["lab"]>>;
  try {
    set = await src.lab(id);
  } catch (e) {
    throw new MarketRefError("seer-lab.netlify.app did not say which market that is. Try again in a few minutes.", true, e);
  }
  if (!set) throw new MarketRefError("seer-lab.netlify.app has no market with that link. Copy it again from the market's page.");
  // what the site says is data: it has to be links that name a chain and an address, all on one chain, and each is checked there
  const markets = set.links.flatMap((link) => {
    const { chain, address } = refParts(link);
    return chain !== undefined && address !== undefined ? [{ chain, address }] : [];
  });
  const [first] = markets;
  if (markets.length !== set.links.length || !first || markets.some((m) => m.chain !== first.chain)) throw new MarketRefError("seer-lab.netlify.app named a market this bot cannot read. Open it on app.seer.pm and paste the link of its page.");
  if (markets.length === 1) return await resolveAround({ site: "lab", ...first }, asked, whole, src);
  if (asked !== undefined && asked !== first.chain) throw wrongChain(first.chain, asked);
  return await together(first.chain, "lab", whole, src.allOf(first.chain, markets.map((m) => m.address), { id: "lab:" + id, name: set.name }, "that set of markets"));
}

/** One market and, when all that its link stands for is wanted, what belongs to it. */
async function resolveAround(r: One, asked: ChainId | undefined, whole: boolean, src: Sources): Promise<ResolvedMarket[]> {
  const m = await resolveApp(r, asked, src);
  if (m.kind === "futarchy") {
    if (r.site === "foresight") throw new MarketRefError("That address is a futarchy proposal, not a session of Foresight. Open the proposal on futarchy.seer.pm and paste the link of its page.");
    return [m];
  }
  const how = r.site === "opportunity" ? "part" : r.site === "foresight" ? "session" : "any";
  return whole || how !== "any" ? await together(m.chainId, r.site, whole, src.around(m.chainId, m.address, how)) : [m];
}

/** A futarchy link names no chain, so every chain with futarchy contracts is asked. */
async function resolveProposal(address: Address, asked: ChainId | undefined, src: Sources): Promise<ResolvedMarket> {
  if (asked !== undefined && !(FUTARCHY_CHAINS as readonly ChainId[]).includes(asked)) throw new MarketRefError("Seer has no futarchy proposals on " + CHAIN_SHORT[asked] + ". Leave out --chain.");
  const chains: readonly ChainId[] = asked === undefined ? FUTARCHY_CHAINS : [asked];
  const asks = askEach(src, chains, address);
  const taken = (chain: ChainId, found: OnChain) => made(chain, address, "futarchy", "futarchy", found.name, src);
  // Gnosis's proposal factories exist on no other chain, so a proposal found there is nowhere else: no need to wait for the
  // others, or to stop because one of them is down. Ethereum's and Base's factory share an address.
  const first = await asks[0];
  if (first.chain === 100 && first.found?.is === "futarchy") return await taken(100, first.found);
  const answers = await Promise.all(asks);
  const hits = answers.filter(tradeable).filter((a) => a.found.is === "futarchy");
  if (hits.length > 1) throw new MarketRefError(address + " is one proposal on " + list(hits.map((h) => CHAIN_SHORT[h.chain] + (h.found.name ? " (" + quoted(h.found.name) + ")" : "")), "and another on") + ", and its link does not say which. Add " + chainFlags(hits.map((h) => h.chain)) + ".");
  const silent = answers.filter((a) => a.error !== undefined);
  if (silent.length) throw new MarketRefError("Could not read " + chainNames(silent.map((a) => a.chain)) + " just now, so this proposal could not be checked. Try again in a few minutes.", true, silent[0].error);
  if (hits.length) return await taken(hits[0].chain, hits[0].found);
  const ordinary = answers.find((a) => a.found?.is === "market");
  throw new MarketRefError(
    ordinary
      ? address + " is an ordinary market on " + CHAIN_SHORT[ordinary.chain] + ", not a futarchy proposal. Paste its app.seer.pm link."
      : "There is no futarchy proposal at " + address + " on " + chainNames(chains, "or") + ". The site also shows proposals on chains this bot does not trade.",
  );
}

async function resolveRiskline(asset: boolean, asked: ChainId | undefined, src: Sources): Promise<ResolvedMarket> {
  let now: Awaited<ReturnType<Sources["riskline"]>>;
  try {
    now = await src.riskline();
  } catch (e) {
    throw new MarketRefError("Riskline's website did not say which market is the current one. Try again in a few minutes.", true, e);
  }
  if (!(now.chain in CHAINS) || !isAddress(now.address, { strict: false })) throw new MarketRefError("Riskline's website named no market this bot can trade. Try again later.", true);
  const chain = now.chain as ChainId;
  if (asked !== undefined && asked !== chain) throw new MarketRefError("Riskline's market is on " + CHAIN_SHORT[chain] + ", not on " + CHAIN_SHORT[asked] + ". Leave out --chain.");
  const address = getAddress(now.address);
  const found = await look(src, chain, address);
  // what the site says is data: it has to be the type of market Riskline is, one question with many assets to tick
  if (found.is !== "market" || found.template !== 3) throw new MarketRefError("Riskline's website named " + address + " on " + CHAIN_SHORT[chain] + ", which is not the type of market Riskline has. Nothing was chosen; tell whoever looks after this bot.");
  const m = await made(chain, address, "market", "riskline", found.name || "Riskline", src);
  const quarter = /^\d{4}-Q[1-4]$/.test(now.quarter ?? "") ? now.quarter : undefined;
  const notes = [
    m.note ?? "",
    asset ? "Riskline has one market for all its assets, so the bot trades all of them, not only the one in this link." : "",
    now.ends !== undefined && now.ends * 1000 < Date.now() ? "The quarter this market is about" + (quarter ? " (" + quarter + ")" : "") + " has ended; the bot moves to the next one by itself when Riskline does." : "",
  ].filter(Boolean);
  return { ...m, follow: true, ...(notes.length ? { note: notes.join(" ") } : {}) };
}

/** `whole`: all that a market's own link or address stands for, and not only that market. */
async function resolve(ref: string, opts: ResolveOptions, whole: boolean): Promise<ResolvedMarket[]> {
  const r = readRef(ref);
  let chain = opts.chain;
  const src = opts.sources ?? live(opts.rpc, () => chain);
  if (opts.rpc !== undefined) {
    let serves: number;
    try {
      serves = await src.chainOf(opts.rpc);
    } catch (e) {
      throw new MarketRefError("The endpoint given with --rpc could not be used. Leave --rpc out to use the public ones.", true, e);
    }
    const expected = ("chain" in r ? r.chain : r.site === "deep" ? CONTEST_CHAIN : undefined) ?? chain;
    if (!(serves in CHAINS) || (expected !== undefined && serves !== expected))
      throw new MarketRefError("The endpoint given with --rpc is for " + (serves in CHAINS ? CHAIN_SHORT[serves as ChainId] : "chain " + serves) + (expected === undefined ? ", which this bot does not trade" : ", and this market is on " + CHAIN_SHORT[expected]) + ". Leave --rpc out, or give the right one.");
    chain = serves as ChainId;
  }
  if (r.site === "riskline") return [await resolveRiskline(r.asset, chain, src)];
  if (r.site === "futarchy") return [await resolveProposal(r.address, chain, src)];
  if (r.site === "deep") return await resolveContest(r.contest, chain, whole, src);
  if (r.site === "lab") return await resolveSet(r.set, chain, whole, src);
  return await resolveAround(r.site === "foresight" ? { site: r.site, chain: r.chain, address: r.session } : r, chain, whole, src);
}

/**
 * All the markets a reference stands for, for the bot's list: usually one, or everything in a contest, all parts of a question
 * that is spread over several markets, or what people trade below a market that nobody trades itself. Those of a group can be
 * traded now; what was left out is in the note. Anything wrong is a MarketRefError: one or two plain sentences that say what to do.
 */
export const resolveMarkets = (ref: string, opts: ResolveOptions = {}): Promise<ResolvedMarket[]> => resolve(ref, opts, true);

/** The one market a command works on: the one in the link, whatever hangs on it. A link that stands for several is refused. */
export const resolveMarket = async (ref: string, opts: ResolveOptions = {}): Promise<ResolvedMarket> => (await resolve(ref, opts, false))[0];

/**
 * What a command does with the market it was given, --chain and --rpc included: the market, or one plain sentence and the
 * end of the command, with 2 when what was typed has to be corrected and 1 when something did not answer. `then` is what the
 * command adds to that sentence, such as "Not queued."
 */
export async function marketFromArgs(ref: string, args: Record<string, unknown>, then = ""): Promise<ResolvedMarket> {
  try {
    const rpc = args.rpc;
    if (rpc !== undefined && typeof rpc !== "string") throw new MarketRefError("--rpc needs the address of an endpoint after it.");
    return await resolveMarket(ref, { chain: args.chain === undefined ? undefined : parseChainId(args.chain as string), rpc });
  } catch (e) {
    console.error((e as Error).message + (then ? " " + then : ""));
    process.exit(e instanceof MarketRefError && e.later ? 1 : 2);
  }
}
