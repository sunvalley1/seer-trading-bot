/**
 * app.seer.pm's own read API, and the public index behind it. Read-only, no key.
 *
 * It is the only place that has the off-chain half of a market: the slug the UI uses, the categories, who made it, the
 * indexed odds, and whether Seer's community accepted it. Everything that decides money still comes from the chain, but this
 * is how a slug becomes an address (`market-ref.ts`), how a market's children are found (`groups.ts`), and how we search.
 *
 * What it does not know: that a market's parent is made up (it shows none), and the proposals with several answers. And
 * `liquidityUSD` is 0 for many markets with money in their pools, so it never decides that a market is empty.
 */
import { getAddress, isAddress, isAddressEqual, type Address } from "viem";
import { CHAIN_SHORT, MONEY_TOKENS, SEER_ADDRESSES, SEER_INDEX, type ChainId } from "./config.js";
import { cleanName } from "./names.js";

const API = "https://app.seer.pm/.netlify/functions";
const SITE = "app.seer.pm";

export interface SeerMarket {
  id: Address;
  chainId: number;
  /** "Futarchy" for a two-outcome futarchy proposal, which app.seer.pm lists next to its own markets; else "Generic" */
  type?: string;
  marketName: string;
  outcomes: string[];
  wrappedTokens: Address[];
  collateralToken: Address;
  conditionId: string;
  parentMarket?: { id: Address };
  /** the slot of the parent it hangs on, as a decimal text */
  parentOutcome?: string;
  creator?: Address;
  factory?: Address;
  openingTs: number;
  finalizeTs: number;
  hasAnswers: boolean;
  payoutReported: boolean;
  odds: (number | null)[];
  liquidityUSD: number;
  openInterestUSD: number;
  outcomesSupply: string;
  categories: string[];
  url: string;
  templateId: string;
  encodedQuestions: string[];
  questions: Array<{ id: string; opening_ts: number; finalize_ts: number; best_answer: string; bond: string; min_bond: string; arbitrator: Address; timeout: number; is_pending_arbitration: boolean }>;
  /** `false` on Base, where there is no list: ask only for its .status, which is then undefined */
  verification?: Verification;
  /** the transaction that created the market: its block is where every outcome pool's history starts */
  transactionHash?: string;
  /** unix seconds of the market's creation */
  blockTimestamp?: number;
}

/**
 * One market by its address or its slug (market-ref.ts turns whatever a person pasted into one of those). Undefined only
 * when the site says it has no such market on this chain. A site that is down or slow has said nothing, and that is
 * thrown: read as "there is none", it would let a slug or an address be taken for the only one of its kind.
 *
 * Asked for a slug on a chain that does not have it, the site finds it on the chain that does and answers with whatever
 * stands at the same ADDRESS on this one: a different market. On 23 December 2026 it did so for 10 of 10 slugs of Base and
 * Optimism asked on the other of the two. So an answer with another slug is a no.
 */
export async function fetchSeerMarket(chainId: ChainId, idOrSlug: string): Promise<SeerMarket | undefined> {
  const byAddress = isAddress(idOrSlug, { strict: false });
  const body = byAddress ? { chainId: Number(chainId), id: idOrSlug } : { chainId: Number(chainId), url: idOrSlug };
  const r = await fetch(API + "/get-market", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  // {"error":"Market not found"}; a 404 that is a page says that the function has moved, and nothing about the market
  if (r.status === 404 && ((await r.json().catch(() => null)) as { error?: string } | null)?.error) return undefined;
  if (r.status !== 200) throw new Error("app.seer.pm answered HTTP " + r.status);
  const m = (await r.json()) as SeerMarket | null;
  if (!m || Number(m.chainId) !== Number(chainId) || !isAddress(m.id, { strict: false }) || (byAddress && !isAddressEqual(m.id, idOrSlug))) throw new Error("app.seer.pm answered with another market than the one asked for");
  return byAddress || m.url === idOrSlug ? m : undefined;
}

/** What a website answers, read to its end. It is given up when nothing comes for so many seconds, not when it takes longer: all markets of a chain can be 13 MB, and a slow line needs its time for them. */
async function load(url: string, init: RequestInit, patience: number): Promise<{ r: Response; text: string }> {
  const gone = new AbortController(), timer = setTimeout(() => gone.abort(new Error("nothing came for " + patience + " seconds")), patience * 1000);
  try {
    const r = await fetch(url, { ...init, signal: gone.signal }), parts: Uint8Array[] = [];
    for await (const part of (r.body ?? []) as AsyncIterable<Uint8Array>) {
      parts.push(part);
      timer.refresh();
    }
    return { r, text: Buffer.concat(parts).toString("utf8") };
  } finally {
    clearTimeout(timer);
  }
}

/** One question to a website; a hiccup is given two more chances, and what is not an answer is thrown. */
async function ask(site: string, url: string, body?: object, patience = 60): Promise<unknown> {
  for (let left = 2; ; left--) {
    let wait = 1;
    try {
      const { r, text } = await load(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}, patience);
      if (r.ok) return JSON.parse(text);
      // the index allows 250 questions a minute, to everybody at this address together, and says when the next ones are free
      wait = Math.min(30, Number(r.headers.get("retry-after") ?? r.headers.get("x-ratelimit-reset")) || wait) + 0.5;
      throw new Error("HTTP " + r.status);
    } catch (e) {
      if (!left) throw new Error(site + " did not answer (" + (e as Error).message + ")", { cause: e });
      await new Promise((r) => setTimeout(r, 1000 * wait));
    }
  }
}

/** The app.seer.pm links of a set of markets that somebody launched on seer-lab.netlify.app; undefined when it has no such set. */
export async function labSet(id: string): Promise<{ name: string; links: string[] } | undefined> {
  const r = await fetch("https://seer-lab.netlify.app/api/markets/" + encodeURIComponent(id), { signal: AbortSignal.timeout(20_000) });
  const said = (await r.json().catch(() => null)) as { error?: string; question?: unknown; markets?: Array<{ seer?: unknown } | null> } | null;
  if (r.status === 404 && said?.error) return undefined; // {"error":"No such set."}
  if (!r.ok || !Array.isArray(said?.markets) || !said.markets.length) throw new Error("seer-lab.netlify.app answered HTTP " + r.status + (r.ok ? " without any markets" : ""));
  return { name: cleanName(String(said.question ?? "")), links: said.markets.map((m) => String(m?.seer ?? "")) };
}

/**
 * What foresight.kleros.io calls a session. It stands in a file that the session's own contract names, so nobody else can change
 * it. Undefined when there is none, or when it cannot be had: a name is not worth an error, or a long wait.
 */
export async function sessionTitle(file: string): Promise<string | undefined> {
  if (!/^\/ipfs\/\w+$/.test(file)) return undefined;
  try {
    const r = await fetch("https://cdn.kleros.link" + file, { signal: AbortSignal.timeout(15_000) });
    const title = r.ok ? ((await r.json()) as { session?: { title?: unknown } | null } | null)?.session?.title : undefined;
    return (typeof title === "string" && cleanName(title)) || undefined;
  } catch {
    return undefined;
  }
}

/** A page of data from one of Seer's other sites. */
export const getJson = (site: string, url: string): Promise<unknown> => ask(site, url);

/** The most rows the site gives in one answer, whatever one asks for. */
const PAGE = 1000;
/**
 * Every market of a chain that fits, each once. Markets made in the same second have no order among themselves, so one can slip
 * from page to page and never be seen; the site says how many there are, and a list that comes out shorter is read again with
 * the borders elsewhere. One that stays short is an error: a market missing without a word is money nobody looks at.
 */
async function listed(chainId: ChainId, filter: { parentMarket?: string; marketIds?: string[]; marketName?: string } = {}, maxPages = Infinity): Promise<SeerMarket[]> {
  const got = new Map<string, SeerMarket>();
  let count = 0;
  for (const limit of [PAGE, PAGE - 100, PAGE - 200]) {
    for (let page = 1; page === 1 || ((page - 1) * limit < count && page <= maxPages); page++) {
      const d = (await ask(SITE, API + "/markets-search", { chainsList: [String(chainId)], page, limit, orderBy: "creationDate", ...filter })) as { markets?: SeerMarket[]; count?: number } | null;
      if (!Array.isArray(d?.markets) || typeof d.count !== "number") throw new Error(SITE + " answered with something that is not a list of markets");
      count = d.count;
      for (const m of d.markets) {
        // a filter the site no longer knows is passed over in silence, and then everything comes back
        const fits = isAddress(m.id, { strict: false }) && Number(m.chainId) === Number(chainId) && (!filter.parentMarket || m.parentMarket?.id.toLowerCase() === filter.parentMarket) && (!filter.marketIds || filter.marketIds.includes(m.id.toLowerCase()));
        if (!fits) throw new Error(SITE + " answered with other markets than the ones asked for");
        got.set(m.id.toLowerCase(), m);
      }
    }
    if (got.size >= count || maxPages < Infinity) return [...got.values()];
  }
  throw new Error(SITE + " says it has " + count + " markets here on " + CHAIN_SHORT[chainId] + ", but gave only " + got.size + " of them");
}

/**
 * What the site can look for by itself: a pattern that is only words, or several such with | between them. It takes them as they
 * stand, without minding capitals, and gives at least what fits. Undefined for any other pattern: then all names have to be read.
 * So are letters outside the English ones, because nobody says what the site takes for their capitals.
 */
export function plainWords(pattern: RegExp): string[] | undefined {
  const words = pattern.source.replaceAll("\\/", "/").split("|");
  return pattern.flags.includes("i") && words.every((w) => w.trim().length > 1 && /^[ -~]+$/.test(w) && !/[\\^$.*+?()[\]{}]/.test(w)) ? words : undefined;
}

/**
 * All markets whose name fits, on one chain or on all, those with the most money first. All names of Optimism alone are 13 MB, which
 * took over a minute on a slow line, so the site is asked for the words where it can be. Use it to find every market on a topic
 * before trading any of them: sibling markets on the same event are the best sanity check a single market's price can get.
 * Futarchy proposals are left out: the site lists some of them next to the markets, with no collateral and two kinds of
 * tokens, and scan, portfolio and the redemption sweep would all misread one. futarchy.ts reads those.
 */
export async function searchSeerMarkets(pattern: RegExp, opts: { chainId?: ChainId; maxPages?: number } = {}): Promise<SeerMarket[]> {
  const chains = opts.chainId ? [opts.chainId] : (Object.keys(CHAIN_SHORT).map(Number) as ChainId[]);
  const all: SeerMarket[] = [], words = plainWords(pattern);
  for (const chain of chains) {
    const found = await Promise.all(words ? words.map((marketName) => listed(chain, { marketName }, opts.maxPages)) : [listed(chain, {}, opts.maxPages)]);
    all.push(...new Map(found.flat().map((m) => [m.id.toLowerCase(), m])).values());
  }
  return all.filter((m) => m.type !== "Futarchy" && new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")).test(m.marketName)).sort((a, b) => (b.liquidityUSD ?? 0) - (a.liquidityUSD ?? 0));
}

/** The markets that hang on this one, as the site knows them. Who made one, and whether it belongs to the same thing, is another question (groups.ts). */
export const childrenOf = (chainId: ChainId, parent: Address): Promise<SeerMarket[]> => listed(chainId, { parentMarket: parent.toLowerCase() });

/** These markets, by their address in small letters. One the site does not know is not in the answer. */
export async function marketsById(chainId: ChainId, ids: readonly Address[]): Promise<Map<string, SeerMarket>> {
  const all = [...new Set(ids.map((a) => a.toLowerCase()))], out = new Map<string, SeerMarket>();
  // 600 at once was too much for it. An empty list must not be asked at all: it means "everything" there.
  for (let i = 0; i < all.length; i += 200) for (const m of await listed(chainId, { marketIds: all.slice(i, i + 200) })) out.set(m.id.toLowerCase(), m);
  return out;
}

/** A market's place on Seer's community list. "not_verified" with an itemID was turned down or taken off; without one, nobody ever sent it in. */
export interface Verification {
  status: "verified" | "verifying" | "challenged" | "not_verified" | (string & {});
  itemID?: string;
}
/** The chains with such a list. */
const CURATED: readonly ChainId[] = [100, 1];

/**
 * What Seer's community says about these markets, by address in small letters. Only this question shows that a market was turned
 * down: asked for one market by itself, the site leaves the itemID out. Empty where there is no list; not in the answer: the site
 * does not know the market.
 */
export async function verificationOf(chainId: ChainId, ids: readonly Address[]): Promise<Map<string, Verification>> {
  const out = new Map<string, Verification>();
  if (!CURATED.includes(chainId) || !ids.length) return out;
  for (const [id, m] of await marketsById(chainId, ids)) if (typeof m.verification?.status === "string") out.set(id, m.verification);
  return out;
}

export interface Holding {
  token: Address;
  amount: bigint;
  /** a market this token is an outcome of. Two markets with the same question share their tokens; this is one of them. */
  market?: Address;
}
/**
 * Every outcome token a wallet holds on this chain, in two questions to the public index, up to `block`. It finds what nobody
 * would think of looking for, but it can be behind: read again on the chain what money depends on. The money itself is left
 * out, because the index counts it wrongly (315,472 sDAI for a wallet that had 7,668 on 2026-12-23).
 */
export async function holdingsOf(chainId: ChainId, account: Address): Promise<{ holdings: Holding[]; block: number }> {
  const of = getAddress(account).toLowerCase(), site = "Seer's public index";
  const query = async <T>(q: string): Promise<T> => {
    const d = (await ask(site, SEER_INDEX, { query: q }, 20)) as { data?: T; errors?: Array<{ message: string }> } | null;
    if (!d?.data) throw new Error(site + " did not answer (" + (d?.errors?.[0]?.message ?? "an empty answer") + ")");
    return d.data;
  };
  const rows: Array<{ token: string; balance: string; account: string; chainId: string }> = [];
  let block = 0;
  for (let from = 0; ; from += PAGE) {
    const d = await query<{ TokenBalance: typeof rows; _meta: Array<{ progressBlock: number; isReady: boolean }> }>(
      "{ TokenBalance(where: {chainId: {_eq: " + chainId + "}, account: {_eq: \"" + of + "\"}, balance: {_gt: \"0\"}}, order_by: {token: asc}, limit: " + PAGE + ", offset: " + from + ") { token balance account chainId } _meta(where: {chainId: {_eq: " + chainId + "}}) { progressBlock isReady } }",
    );
    if (!Array.isArray(d.TokenBalance) || !d._meta?.[0]?.isReady) throw new Error(site + " is not ready on " + CHAIN_SHORT[chainId]);
    if (d.TokenBalance.some((r) => r.account !== of || Number(r.chainId) !== Number(chainId) || !isAddress(r.token, { strict: false }))) throw new Error(site + " answered about something else than was asked");
    block = Number(d._meta[0].progressBlock);
    rows.push(...d.TokenBalance);
    if (d.TokenBalance.length < PAGE) break;
  }
  const of1 = new Map<string, Address>();
  for (let i = 0; i < rows.length; i += PAGE) {
    const ids = rows.slice(i, i + PAGE).map((r) => '"' + chainId + ":" + r.token.toLowerCase() + '"');
    const d = await query<{ OutcomeTokenMarket: Array<{ token: string; market: { address: string } | null }> }>("{ OutcomeTokenMarket(where: {id: {_in: [" + ids.join(",") + "]}}, limit: " + PAGE + ") { token market { address } } }");
    for (const t of d.OutcomeTokenMarket ?? []) if (t.market && isAddress(t.market.address, { strict: false })) of1.set(t.token.toLowerCase(), getAddress(t.market.address));
  }
  const money = [SEER_ADDRESSES[chainId].Collateral, ...(MONEY_TOKENS[chainId] ?? [])].map((a) => a.toLowerCase());
  return { holdings: rows.filter((r) => !money.includes(r.token.toLowerCase())).map((r) => ({ token: getAddress(r.token), amount: BigInt(r.balance), ...(of1.has(r.token.toLowerCase()) ? { market: of1.get(r.token.toLowerCase())! } : {}) })), block };
}
