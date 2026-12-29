/**
 * `npm run odds -- "<words of the question>" [--limit 5] [--kalshi-pages 40]`
 *
 * Looks for the same question on Polymarket and Kalshi and prints what they say now, with links. Polymarket has a search; Kalshi's public
 * API has none, so its open events are gone through for the words. Reads only, and needs no keys. Titles and names there are written by
 * strangers, like everywhere, so they are cleaned before they are printed.
 */
import "./env.js";
import { amountArg, readCommand } from "./estimate.js";
import { cleanName } from "./names.js";
import { count } from "./words.js";

/** What was typed is read here: a mistake in it ends the command with a sentence that shows the right form. */
function typed(): { query: string; most: number; pages: number } {
  try {
    const args = readCommand(process.argv.slice(2), { values: ["limit", "kalshi-pages"], flags: [] }), query = args._.join(" ").trim();
    if (!query) throw new Error('usage: npm run odds -- "<words of the question>" [--limit 5] [--kalshi-pages 40]');
    return { query, most: amountArg(args, "limit", "5") ?? 5, pages: amountArg(args, "kalshi-pages", "40") ?? 40 };
  } catch (e) {
    console.error((e as Error).message);
    return process.exit(2);
  }
}
const { query, most, pages } = typed();

/** A site that does not answer must not hold up the other one. */
async function ask<T>(url: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return (await r.json()) as T;
}
const pct = (p: number | undefined) => (p === undefined || !Number.isFinite(p) ? "-" : (100 * p).toFixed(1) + "%"), whole = (x: unknown) => Math.round(Number(x ?? 0)).toLocaleString("en-US");
/** An event, and its answers with the likeliest first. */
function event(title: string, link: string, rows: Array<{ says: string; label: string; more: string; sort?: number }>): void {
  const sorted = [...rows].sort((a, b) => (b.sort ?? -1) - (a.sort ?? -1)), wide = Math.max(...sorted.slice(0, 15).map((r) => r.says.length));
  console.log("\n  " + cleanName(title) + "\n  " + link);
  for (const r of sorted.slice(0, 15)) console.log("    " + r.says.padStart(wide) + "  " + cleanName(r.label, 120) + "  (" + r.more + ")");
  if (rows.length > 15) console.log("    and " + count(rows.length - 15, "more answer"));
}

interface PolyMarket {
  question?: string;
  groupItemTitle?: string;
  /** two lists as text */
  outcomes?: string;
  outcomePrices?: string;
  volume?: string;
  closed?: boolean;
  /** not yet, for a place that is kept free for an answer to come: nobody can trade it, and the price in it means nothing */
  active?: boolean;
}
async function polymarket(): Promise<void> {
  const { events = [] } = await ask<{ events?: Array<{ title: string; slug: string; closed: boolean; volume?: string; endDate?: string; markets?: PolyMarket[] }> }>("https://gamma-api.polymarket.com/public-search?q=" + encodeURIComponent(query) + "&limit_per_type=" + most);
  const open = events.filter((e) => !e.closed), texts = (x?: string): string[] => {
    try {
      return (JSON.parse(x ?? "[]") as unknown[]).map(String);
    } catch {
      return [];
    }
  };
  if (!open.length) console.log("  no open event matches");
  for (const e of open)
    event(e.title, "https://polymarket.com/event/" + encodeURIComponent(e.slug) + "   volume " + whole(e.volume) + ", ends " + (e.endDate ?? "?").slice(0, 10), (e.markets ?? []).filter((m) => !m.closed && m.active !== false).map((m) => {
      const outcomes = texts(m.outcomes), prices = texts(m.outcomePrices).map(Number), yes = outcomes.indexOf("Yes");
      return { says: yes >= 0 ? pct(prices[yes]) : outcomes.map((o, i) => cleanName(o, 40) + " " + pct(prices[i])).join(", "), label: m.groupItemTitle || m.question || "?", more: "volume " + whole(m.volume), sort: yes >= 0 ? prices[yes] : undefined };
    })); // prettier-ignore
}

interface KalshiMarket {
  title?: string;
  yes_sub_title?: string;
  status?: string;
  /** dollars; older answers have whole cents under the short names */
  yes_bid_dollars?: string;
  yes_ask_dollars?: string;
  last_price_dollars?: string;
  yes_bid?: number;
  yes_ask?: number;
  last_price?: number;
  volume_fp?: string;
  volume?: number;
}
interface KalshiEvent {
  title: string;
  event_ticker: string;
  series_ticker: string;
  markets?: KalshiMarket[];
}
/** What the orders say: the middle between bid and ask. Where nobody bids or nobody asks it is the last price, which can be days old, so it counts only as far as what is bid and asked now lets it. */
function between(bid = 0, ask = 1, last = 0): number | undefined {
  const top = ask || 1;
  if (last && !(bid && top < 1)) return Math.min(top, Math.max(bid, last));
  return bid || top < 1 ? (bid + top) / 2 : undefined;
}
const SMALL = new Set(["the", "a", "an", "of", "in", "on", "at", "to", "for", "will", "who", "which", "what", "be", "by", "is", "are", "and", "or", "vs", "next"]);
async function kalshi(): Promise<void> {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !SMALL.has(w)), api = "https://api.elections.kalshi.com/trade-api/v2/", hits: KalshiEvent[] = [];
  if (!words.length) return console.log("  these words are too short to look for");
  let cursor = "", seen = 0;
  for (let page = 0; page < pages; page++) {
    const d = await ask<{ cursor?: string; events?: KalshiEvent[] }>(api + "events?status=open&limit=200&with_nested_markets=true" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""));
    seen += d.events?.length ?? 0;
    hits.push(...(d.events ?? []).filter((e) => words.every((w) => (e.title ?? "").toLowerCase().includes(w))));
    cursor = d.cursor ?? "";
    if (!cursor) break;
  }
  console.log("  " + hits.length + (hits.length === 1 ? " match among " : " matches among ") + count(seen, "open event") + (cursor ? ", and there are more: --kalshi-pages " + 2 * pages : "") + (hits.length ? "" : ". It lists mostly topics of the United States."));
  for (const e of hits.slice(0, most)) {
    // the list of events comes without prices
    const asked = await ask<{ markets?: KalshiMarket[] }>(api + "markets?event_ticker=" + encodeURIComponent(e.event_ticker) + "&limit=200").catch(() => ({ markets: undefined }));
    const markets = (asked.markets?.length ? asked.markets : e.markets ?? []).filter((m) => !m.status || m.status === "active" || m.status === "open");
    const num = (d?: string, c?: number) => (d ? Number(d) : c === undefined || c === null ? undefined : c / 100);
    event(e.title, "https://kalshi.com/markets/" + encodeURIComponent((e.series_ticker ?? "").toLowerCase()) + "   event " + cleanName(e.event_ticker, 60), markets.map((m) => {
      const bid = num(m.yes_bid_dollars, m.yes_bid), ask = num(m.yes_ask_dollars, m.yes_ask), last = num(m.last_price_dollars, m.last_price), middle = between(bid, ask, last);
      return { says: pct(middle), label: m.yes_sub_title || m.title || "?", more: "bid " + pct(bid) + ", ask " + pct(ask) + ", last " + pct(last) + ", volume " + whole(m.volume_fp ?? m.volume), sort: middle };
    })); // prettier-ignore
  }
}

for (const [name, look] of [["POLYMARKET", polymarket], ["KALSHI", kalshi]] as const) {
  console.log((name === "KALSHI" ? "\n" : "") + name + "  " + JSON.stringify(query));
  await look().catch((e: Error) => console.log("  It did not answer (" + e.message + "). Try again later, or look at its page yourself."));
}
console.log("\nThe question there has rules and an end of its own: read them next to those of the Seer market before you lean on a price, and put the link into your report.");
console.log("Where one outcome wins, a price there is a chance you can compare with. Leave something for Invalid, which those sites do not have.");
console.log("Where several outcomes can win, or a number is asked for, work your own numbers out of it: npm run plan says what a market needs.");
