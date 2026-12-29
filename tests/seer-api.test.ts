import assert from "node:assert/strict";
import test from "node:test";
import { getAddress, type Address } from "viem";
import { SEER_ADDRESSES, SEER_INDEX, type ChainId } from "../src/config.js";
import { childrenOf, fetchSeerMarket, holdingsOf, marketsById, plainWords, searchSeerMarkets, verificationOf, type SeerMarket } from "../src/seer-api.js";
import { withoutPauses } from "./fake-chain.js";

const A = getAddress("0x" + "a1".repeat(20));
const B = getAddress("0x" + "b2".repeat(20));
const real = globalThis.fetch;
test.after(() => (globalThis.fetch = real));
/** What Seer's website answers; every question is kept. */
function site(answer: Response | object | null) {
  const asked: unknown[] = [];
  globalThis.fetch = async (_url, init) => {
    asked.push(JSON.parse(String(init?.body)));
    return answer instanceof Response ? answer : Response.json(answer);
  };
  return asked;
}

test("a market is asked for by its address or by its name, on one chain", async () => {
  const asked = site({ id: A.toLowerCase(), chainId: 10, url: "a-market" });
  assert.equal((await fetchSeerMarket(10, A))?.id, A.toLowerCase());
  assert.equal((await fetchSeerMarket(10, "a-market"))?.id, A.toLowerCase());
  assert.deepEqual(asked, [{ chainId: 10, id: A }, { chainId: 10, url: "a-market" }]);
});

test("the namesake the site gives for a name of another chain is not that market", async () => {
  // what it answered on Optimism for the name of a market on Base: the market with the same address there
  site({ id: A, chainId: 10, url: "something-else-entirely" });
  assert.equal(await fetchSeerMarket(10, "a-market-on-base"), undefined);
});

test("no such market is a no; a site that is down or answers something else is an error", async () => {
  site(Response.json({ error: "Market not found" }, { status: 404 }));
  assert.equal(await fetchSeerMarket(100, A), undefined);
  // the last is what the site says when the function that is asked has moved: it knows nothing about the market
  for (const [status, text] of [[400, ""], [429, ""], [500, ""], [502, ""], [404, "<!DOCTYPE html>Page not found"], [404, "{}"]] as const) {
    site(new Response(text, { status }));
    await assert.rejects(fetchSeerMarket(100, A), new RegExp("HTTP " + status));
  }
  for (const other of [{ id: B, chainId: 100, url: "x" }, { id: A, chainId: 10, url: "x" }, { error: "?" }, null, []]) {
    site(other);
    await assert.rejects(fetchSeerMarket(100, A), /another market than the one asked for/);
  }
});

const id = (n: number) => getAddress("0x" + n.toString(16).padStart(40, "0"));
const row = (n: number, more: object = {}) => ({ id: id(n).toLowerCase(), chainId: 10, marketName: "Market " + n, type: "Generic", liquidityUSD: 0, parentMarket: { id: id(0) }, ...more }) as unknown as SeerMarket;
interface Asked {
  chainsList: string[];
  page: number;
  limit: number;
  parentMarket?: string;
  marketIds?: string[];
  marketName?: string;
}
/** The site's list as it works: it filters, gives at most 1,000 rows, and says how many there are in all. `slip` changes the rows of a page. */
function list(rows: SeerMarket[], slip: (page: SeerMarket[], asked: Asked) => SeerMarket[] = (p) => p) {
  const asked: Asked[] = [];
  globalThis.fetch = async (url, init) => {
    const a = JSON.parse(String(init?.body)) as Asked;
    assert.match(String(url), /markets-search$/);
    asked.push(a);
    const fit = rows.filter((m) => a.chainsList.includes(String(m.chainId)) && (!a.parentMarket || m.parentMarket!.id.toLowerCase() === a.parentMarket) && (!a.marketIds?.length || a.marketIds.includes(m.id.toLowerCase())) && (!a.marketName || m.marketName.toLowerCase().includes(a.marketName.toLowerCase())));
    const n = Math.min(a.limit, 1000);
    return Response.json({ markets: slip(fit.slice((a.page - 1) * n, a.page * n), a), count: fit.length });
  };
  return asked;
}

test("the whole list is read in big pages, one chain at a time, and those with the most money come first", async () => {
  const asked = list([...Array.from({ length: 2300 }, (_, i) => row(i + 1, { liquidityUSD: i % 7 })), row(1, { chainId: 100 })]);
  const got = await searchSeerMarkets(/./, { chainId: 10 });
  assert.equal(got.length, 2300);
  assert.deepEqual(asked.map((a) => [a.chainsList, a.page, a.limit]), [1, 2, 3].map((p) => [["10"], p, 1000]));
  assert.ok(got.every((m, i) => !i || m.liquidityUSD <= got[i - 1].liquidityUSD));
  asked.length = 0;
  assert.equal((await searchSeerMarkets(/market 1$/i)).length, 2, "without a chain: all four");
  assert.deepEqual([...new Set(asked.flatMap((a) => a.chainsList))].sort(), ["1", "10", "100", "8453"]);
  assert.equal((await searchSeerMarkets(/Market \d/g, { chainId: 10, maxPages: 1 })).length, 1000, "a g in the pattern does not skip every second one");
});

test("the site is asked for plain words, and what it gives is looked at all the same", async () => {
  for (const [pattern, words] of [[/zcash/i, ["zcash"]], [/zcash|shielded pool/i, ["zcash", "shielded pool"]], [/flashbots\/mev-boost/i, ["flashbots/mev-boost"]], [/zcash/, undefined], [/^zcash/i, undefined], [/v1.0/i, undefined], [/a|/i, undefined], [/zürich/i, undefined], [/^/, undefined]] as const) assert.deepEqual(plainWords(pattern), words, String(pattern)); // prettier-ignore
  const rows = [row(1, { marketName: "Zcash price", liquidityUSD: 1 }), row(2, { marketName: "The price of ZCASH and Monero", liquidityUSD: 2 }), row(3, { marketName: "Monero" }), row(4, { marketName: "Something else" })];
  const asked = list(rows);
  assert.deepEqual((await searchSeerMarkets(/zcash|monero/i, { chainId: 10 })).map((m) => m.marketName), ["The price of ZCASH and Monero", "Zcash price", "Monero"], "each once");
  assert.deepEqual(asked.map((a) => a.marketName), ["zcash", "monero"]);
  // a site that has forgotten what a name is gives everything, and then only what fits is taken
  globalThis.fetch = async () => Response.json({ markets: rows, count: 4 });
  assert.equal((await searchSeerMarkets(/monero/i, { chainId: 10 })).length, 2);
});

test("a market that slips from one page to the next is found by reading again; a list that stays short is an error", async () => {
  const all = Array.from({ length: 1500 }, (_, i) => row(i + 1));
  // at the border of the first two pages one row is given twice, and another one not at all
  const asked = list(all, (p, a) => (a.limit === 1000 && a.page === 2 ? [all[999], ...p.slice(1)] : p));
  assert.equal((await searchSeerMarkets(/./, { chainId: 10 })).length, 1500);
  assert.deepEqual(asked.map((a) => a.limit), [1000, 1000, 900, 900]);
  list(all, (p) => p.filter((m) => m.id !== all[1200].id));
  await assert.rejects(searchSeerMarkets(/./, { chainId: 10 }), /says it has 1500 markets here on Optimism, but gave only 1499 of them/);
});

test("proposals are left out of a search", async () => {
  list([row(1), row(2, { type: "Futarchy" })]);
  assert.deepEqual((await searchSeerMarkets(/./, { chainId: 10 })).map((m) => m.marketName), ["Market 1"]);
});

test("a market's children, and an answer about others is not believed", async () => {
  const rows = [row(1), row(2, { parentMarket: { id: A.toLowerCase() } }), row(3, { parentMarket: { id: A.toLowerCase() } })];
  const asked = list(rows);
  assert.deepEqual((await childrenOf(10, A)).map((m) => m.marketName), ["Market 2", "Market 3"]);
  assert.equal(asked[0].parentMarket, A.toLowerCase());
  assert.deepEqual(await childrenOf(10, B), []);
  // a site that has forgotten the filter answers with everything there is
  globalThis.fetch = async () => Response.json({ markets: rows, count: 3 });
  await assert.rejects(childrenOf(10, A), /other markets than the ones asked for/);
  await assert.rejects(marketsById(10, [A]), /other markets than the ones asked for/);
});

test("markets by their addresses: in parts, each once, and never with an empty question, which means everything", async () => {
  const asked = list(Array.from({ length: 450 }, (_, i) => row(i + 1)));
  const ids = [...Array.from({ length: 450 }, (_, i) => id(i + 1)), id(1), id(9999)];
  const got = await marketsById(10, ids);
  assert.equal(got.size, 450);
  assert.equal(got.get(id(7).toLowerCase())?.marketName, "Market 7");
  assert.equal(got.get(id(9999).toLowerCase()), undefined);
  assert.deepEqual(asked.map((a) => a.marketIds!.length), [200, 200, 51]);
  asked.length = 0;
  assert.equal((await marketsById(10, [])).size, 0);
  assert.equal((await verificationOf(100, [])).size, 0);
  assert.equal((await verificationOf(10, [id(1)])).size, 0, "Optimism has no community list");
  assert.equal(asked.length, 0);
});

test("what the community says of a market, turned down included", async () => {
  list([row(1, { chainId: 100, verification: { status: "not_verified", itemID: "0x1" } }), row(2, { chainId: 100, verification: { status: "verified", itemID: "0x2" } }), row(3, { chainId: 100, verification: false }), row(4, { chainId: 100 })]);
  assert.deepEqual([...(await verificationOf(100, [1, 2, 3, 4].map(id)))], [[id(1).toLowerCase(), { status: "not_verified", itemID: "0x1" }], [id(2).toLowerCase(), { status: "verified", itemID: "0x2" }]]);
});

test("a site that stumbles once is asked again; one that is down is an error that says so", async () => {
  let asked = 0;
  globalThis.fetch = async () => (++asked === 1 ? new Response("busy", { status: 503 }) : Response.json({ markets: [row(1)], count: 1 }));
  assert.equal((await withoutPauses(() => searchSeerMarkets(/./, { chainId: 10 }))).length, 1);
  // the index says how long to wait when too much was asked
  const waits: number[] = [], real = globalThis.setTimeout;
  asked = 0;
  globalThis.fetch = async () => (++asked < 3 ? new Response("", { status: 429, headers: { "x-ratelimit-reset": asked === 1 ? "5" : "4000" } }) : Response.json({ data: { TokenBalance: [], _meta: [{ progressBlock: 1, isReady: true }] } }));
  globalThis.setTimeout = ((f: () => void, ms: number) => (waits.push(ms), real(f, 0))) as typeof setTimeout;
  try {
    await holdingsOf(10, A);
  } finally {
    globalThis.setTimeout = real;
  }
  assert.deepEqual(waits.filter((ms) => ms !== 20_000), [5500, 30_500], "apart from the 20 seconds that each try may take");
  for (const answer of [() => new Response("", { status: 500 }), () => Response.json({ error: "x" }), () => Response.json(null), () => new Response("<html>")]) {
    globalThis.fetch = async () => answer();
    await assert.rejects(withoutPauses(() => childrenOf(10, A)), /^Error: app\.seer\.pm (did not answer|answered with something that is not a list)/);
  }
});

test("a long answer over a slow line is read to its end, and one that stops in the middle is given up", async () => {
  const text = JSON.stringify({ markets: [row(1), row(2)], count: 2 }), parts = text.match(/[^]{1,40}/g)!, before = [globalThis.setTimeout, globalThis.clearTimeout] as const;
  // a clock that only the parts below move; the pauses between two tries take no time
  let now = 0;
  const due = new Map<object, { at: number; ring: () => void }>();
  const pass = (ms: number) => ((now += ms), [...due].filter(([, d]) => d.at <= now).forEach(([timer, d]) => (due.delete(timer), d.ring())));
  globalThis.setTimeout = ((ring: () => void, ms: number) => {
    if (ms < 20_000) return before[0](ring, 0);
    const timer = { refresh: () => void due.set(timer, { at: now + ms, ring }) };
    timer.refresh();
    return timer;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer: object) => void due.delete(timer)) as typeof clearTimeout;
  /** A part every 40 seconds, and after so many of them nothing more. */
  const slowly = (most: number) => (globalThis.fetch = async (_url, init) => {
    let sent = 0;
    return new Response(new ReadableStream({
      start: (c) => init!.signal!.addEventListener("abort", () => c.error(init!.signal!.reason)),
      pull: (c) => (pass(40_000), sent < most ? c.enqueue(new TextEncoder().encode(parts[sent++])) : sent === parts.length ? c.close() : pass(40_000)),
    }, { highWaterMark: 0 }));
  }); // prettier-ignore
  try {
    slowly(parts.length);
    assert.equal((await searchSeerMarkets(/./, { chainId: 10 })).length, 2);
    assert.ok(now > 300_000, "it took " + now / 1000 + " s");
    slowly(3);
    await assert.rejects(searchSeerMarkets(/./, { chainId: 10 }), /^Error: app\.seer\.pm did not answer \(nothing came for 60 seconds\)$/);
    // the index has its answer after a second or two, or not at all: whoever waits for it can look elsewhere
    slowly(0);
    await assert.rejects(holdingsOf(10, A), /^Error: Seer's public index did not answer \(nothing came for 20 seconds\)$/);
    assert.equal(due.size, 0);
  } finally {
    [globalThis.setTimeout, globalThis.clearTimeout] = before;
  }
});

/** The index: balances and the market of each token. */
function index(balances: Array<[token: Address, amount: string]>, of: Record<string, Address> = {}, change: (d: Record<string, unknown>) => object = (d) => d) {
  const asked: string[] = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), SEER_INDEX);
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    asked.push(query);
    if (query.includes("OutcomeTokenMarket")) return Response.json({ data: { OutcomeTokenMarket: Object.entries(of).filter(([t]) => query.includes(t.toLowerCase())).map(([token, m]) => ({ token: token.toLowerCase(), market: { address: m.toLowerCase() } })) } });
    const from = Number(/offset: (\d+)/.exec(query)![1]);
    return Response.json({ data: change({ TokenBalance: balances.slice(from, from + 1000).map(([token, balance]) => ({ token: token.toLowerCase(), balance, account: A.toLowerCase(), chainId: "10" })), _meta: [{ progressBlock: 123, isReady: true }] }) });
  };
  return asked;
}

test("everything a wallet holds, with a market for each token", async () => {
  const asked = index([[id(5), "1000000000000000000000001"], [id(6), "1"]], { [id(5)]: B });
  assert.deepEqual(await holdingsOf(10, A), { holdings: [{ token: id(5), amount: 1000000000000000000000001n, market: B }, { token: id(6), amount: 1n }], block: 123 });
  assert.equal(asked.length, 2);
  index([[SEER_ADDRESSES[10].Collateral, "55557120600885001767417"]]);
  assert.deepEqual(await holdingsOf(10, A), { holdings: [], block: 123 }, "the index counts money wrongly, so it is not given on");
  const many = Array.from({ length: 2000 }, (_, i): [Address, string] => [id(i + 1), "7"]);
  index(many);
  assert.equal((await holdingsOf(10, A)).holdings.length, 2000);
});

test("an index that is not ready, or answers about something else, is an error and never an empty wallet", async () => {
  const refuse = async (change: (d: Record<string, unknown>) => object, says: RegExp) => {
    index([[id(5), "1"]], {}, change);
    await assert.rejects(withoutPauses(() => holdingsOf(10 as ChainId, A)), says);
  };
  await refuse((d) => ({ ...d, _meta: [{ progressBlock: 1, isReady: false }] }), /is not ready on Optimism/);
  await refuse((d) => ({ ...d, _meta: [] }), /is not ready/);
  await refuse(() => ({ _meta: [{ progressBlock: 1, isReady: true }] }), /is not ready/);
  await refuse((d) => ({ ...d, TokenBalance: [{ token: id(5), balance: "1", account: B.toLowerCase(), chainId: "10" }] }), /about something else/);
  globalThis.fetch = async () => Response.json({ errors: [{ message: "field not found" }] });
  await assert.rejects(withoutPauses(() => holdingsOf(10, A)), /did not answer \(field not found\)/);
});
