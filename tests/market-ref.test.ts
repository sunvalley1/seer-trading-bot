import "./no-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ContractFunctionRevertedError, getAddress, parseAbi, type Address, type PublicClient } from "viem";
import { CHAIN_SHORT, type ChainId } from "../src/config.js";
import { NoGroup } from "../src/groups.js";
import { cleanName, lookAt, looksLikeMarketRef, MarketRefError, refParts, resolveMarket, resolveMarkets, splitRefs, type OnChain, type Sources } from "../src/market-ref.js";
import { withoutPauses } from "./fake-chain.js";

const at = (byte: string) => getAddress("0x" + byte.repeat(20));
/** a market on Gnosis alone */
const ONE = at("a1");
/** a market on Base, and a different one on Optimism */
const TWIN = at("b2");
/** a proposal on Gnosis */
const PROPOSAL = at("c3");
/** a proposal on Ethereum, and a different one on Base */
const TWIN_PROPOSAL = at("c5");
/** one of Seer's first markets on Gnosis, and a proposal on Ethereum */
const MIXED = at("d6");
const OLD = at("d7");
/** a token on two chains */
const TOKEN = at("e8");
const NOTHING = at("f9");
/** a market with many answers to tick, as Riskline's is */
const RISK = at("ab");

const market = (name: string, template = 2): OnChain => ({ is: "market", name, template });
const WORLD: Record<string, OnChain> = {
  ["100:" + ONE]: market("One"),
  ["8453:" + TWIN]: market("Twin on Base"),
  ["10:" + TWIN]: market("Twin on Optimism", 1),
  ["100:" + PROPOSAL]: { is: "futarchy", name: "Proposal" },
  ["1:" + TWIN_PROPOSAL]: { is: "futarchy", name: "Proposal on Ethereum" },
  ["8453:" + TWIN_PROPOSAL]: { is: "futarchy", name: "Proposal on Base" },
  ["100:" + MIXED]: { is: "old market", name: "Old", template: 2 },
  ["1:" + MIXED]: { is: "futarchy", name: "Proposal" },
  ["100:" + OLD]: { is: "old market", name: "Old", template: 2 },
  ["100:" + TOKEN]: { is: "other contract", name: "" },
  ["1:" + TOKEN]: { is: "other contract", name: "" },
  ["100:" + RISK]: market("Risk", 3),
};
const SLUGS: Record<string, Address> = { "100:one-market": ONE, "8453:twin": TWIN, "10:twin": TWIN, "100:proposal": PROPOSAL, "10:-odd--slug-": TWIN, "100:élan": ONE };

const unasked = (what: string) => async () => assert.fail(what + " was asked");

/** Everything a resolver may ask, answered from the tables above. `down`: chains that do not answer. */
function fake(over: Partial<Sources> & { down?: ChainId[] } = {}) {
  const asked: string[] = [];
  const { down = [], ...rest } = over;
  const sources: Sources = {
    origin: async () => ({ may: "trade" }),
    // a command works on one market, so what belongs to it is asked only where a test says so
    around: unasked("what belongs to a market"),
    contest: unasked("a contest"),
    lab: unasked("seer-lab"),
    allOf: unasked("a set of markets"),
    look: async (chain, address) => {
      asked.push(CHAIN_SHORT[chain]);
      if (down.includes(chain)) throw new Error("fetch failed");
      return WORLD[chain + ":" + address] ?? { is: "nothing", name: "" };
    },
    lookUp: async (chain, slug) => {
      asked.push("Seer " + CHAIN_SHORT[chain]);
      return SLUGS[chain + ":" + slug] && { address: SLUGS[chain + ":" + slug] };
    },
    riskline: async () => {
      asked.push("Riskline");
      return { chain: 100, address: RISK.toLowerCase(), quarter: "2099-Q3", ends: 4_094_000_000 };
    },
    listed: () => [],
    chainOf: async () => 100,
    ...rest,
  };
  return { asked, sources };
}
const resolve = (ref: string, chain?: ChainId, sources = fake().sources, rpc?: string) => resolveMarket(ref, { chain, sources, rpc });

/** The error for a reference that must not resolve: one plain sentence or two, on one line, with the texts given. */
async function refused(ref: string, texts: RegExp[], chain?: ChainId, sources = fake().sources, rpc?: string): Promise<MarketRefError> {
  const got = await resolve(ref, chain, sources, rpc).then((m) => assert.fail(ref + " became " + JSON.stringify(m)), (e: unknown) => e);
  assert.ok(got instanceof MarketRefError, ref + ": " + String(got));
  assert.match(got.message, /^[^\n]+\.$/, ref);
  assert.doesNotMatch(got.message, /undefined|\[object|NaN|!/, ref);
  for (const t of texts) assert.match(got.message, t, ref);
  return got;
}

// ---------------------------------------------------------------- links

test("a link is read in every spelling people paste", async () => {
  const bare = "app.seer.pm/markets/8453/" + TWIN;
  const spellings = [
    "https://" + bare, "http://" + bare, "https://www." + bare, bare, "www." + bare, "//" + bare,
    "https://" + bare + "/", "https://" + bare + "//", "https://" + bare + "?outcome=1&ref=x", "https://" + bare + "#comments", "https://" + bare + "/?a=b#c",
    "HTTPS://APP.SEER.PM/MARKETS/8453/" + TWIN.toUpperCase(), "https://" + bare.toLowerCase(), "  https://" + bare + "\n",
    "<https://" + bare + ">", '"https://' + bare + '"', "'" + bare + "'", "(https://" + bare + ").", "`" + bare + "`", "“https://" + bare + "”", "https://" + bare + ",", "https://" + bare + "?", "**https://" + bare + "**",
    "https://app.seer.pm/markets/8453/%30x" + TWIN.slice(2), "https://\u200Bapp.seer.pm/markets/8453/" + TWIN + "\u200B", "https:\\\\app.seer.pm\\markets\\8453\\" + TWIN,
  ];
  for (const s of spellings) {
    const m = await resolve(s);
    assert.deepEqual([m.chainId, m.address, m.kind, m.site, m.name, m.link], [8453, TWIN, "market", "app", "Twin on Base", "https://app.seer.pm/markets/8453/" + TWIN], s);
  }
});

test("the chain in a link is final: --chain that says another is refused, not obeyed", async () => {
  const link = "https://app.seer.pm/markets/8453/" + TWIN;
  assert.equal((await resolve(link, 8453)).name, "Twin on Base");
  // the same address is another market on Optimism: obeying --chain would trade that one
  await refused(link, [/a market on Base, not on Optimism/, /--chain/], 10);
  await refused("https://app.seer.pm/markets/8453/twin", [/Base, not on Optimism/], 10);
  await refused("https://risk.seer.pm", [/Riskline's market is on Gnosis, not on Base/], 8453);
});

test("only Seer's own hosts count, after real URL parsing", async () => {
  const path = "/markets/100/" + ONE;
  const { asked, sources } = fake();
  for (const bad of [
    "https://app.seer.pm.evil.com" + path, "https://evil.com/?x=app.seer.pm" + path, "https://evil.com/app.seer.pm" + path, "https://evil.com/#https://app.seer.pm" + path, "https://evilapp.seer.pm.co" + path,
    "https://app-seer.pm" + path, "https://app.seer.pm@evil.com" + path, "https://evil.com\\@app.seer.pm" + path, "https://xapp.seer-pm.com" + path, "https://app.s\u0435er.pm" + path, "https://gnosisscan.io/address/" + ONE,
    "evil.com" + path, "ftp://app.seer.pm" + path, "https://127.0.0.1" + path,
  ]) await refused(bad, [/is not one of Seer's sites\. Paste the link/], undefined, sources);
  for (const odd of ["evil.app.seer.pm", "new.seer.pm"]) await refused("https://" + odd + path, [new RegExp("does not take links to " + odd.replace(/\./g, "\\."))], undefined, sources);
  for (const near of ["seer-pm.netlify.app.evil.com", "seerpm.netlify.app", "xforesight.kleros.io", "kleros.io", "netlify.app"]) await refused("https://" + near + path, [/is not one of Seer's sites/], undefined, sources);
  for (const odd of ["https://me:pw@app.seer.pm" + path, "https://app.seer.pm:8443" + path]) await refused(odd, [/not an ordinary link to app\.seer\.pm/], undefined, sources);
  assert.deepEqual(asked, [], "nobody is asked about a link that is refused for its host");
});

test("a page that is not a market's, another chain and a damaged link are said to be so", async () => {
  for (const page of ["", "/", "/markets", "/markets/100", "/create-market", "/markets/new/" + ONE, "/profile/" + ONE]) await refused("https://app.seer.pm" + page, [/not the page of a market/]);
  await refused("https://app.seer.pm/markets/137/" + ONE, [/chain 137, which this bot does not trade.*Gnosis, Optimism, Base and Ethereum/]);
  await refused("https://app.seer.pm/markets/100/%E0%A4%A", [/link is damaged/]);
  await refused("https://app.seer.pm/markets/100/a%2Fb", [/does not look like a market/]);
  await refused("https://app.seer.pm/markets/100/" + ONE.slice(0, -2), [/not complete: it has 38 characters after 0x, and it needs 40/]);
  await refused("https://app.seer.pm/markets/100/" + ONE + "0", [/too long: it has 41 characters after 0x, and it needs 40/]);
  for (const cut of ["https://app.seer.pm/markets/100/0xa1a1...", "https://app.seer.pm/markets/100/one-mar…", "0xa1a1…a1a1"]) await refused(cut, [/cut short/]);
});

test("a link that goes on after the market is not taken for that market", async () => {
  const { asked, sources } = fake();
  for (const more of ["/" + TWIN, "/x", "/markets/10/" + TWIN, "/verify/" + TWIN]) await refused("https://app.seer.pm/markets/100/" + ONE + more, [/not the page of a market/], undefined, sources);
  for (const two of ["/markets/" + PROPOSAL + "/" + TWIN_PROPOSAL, "/market/" + TWIN_PROPOSAL + "?proposalId=" + PROPOSAL]) await refused("https://futarchy.seer.pm" + two, [/not the page of a proposal/], undefined, sources);
  assert.deepEqual(asked, []);
  assert.equal((await resolve("https://app.seer.pm/markets/100/" + ONE + "/verify/")).address, ONE, "the page a market is verified on is about that market");
});

test("a very long text is answered at once", async () => {
  const n = 40_000;
  const began = performance.now();
  for (const text of [")".repeat(n) + "x", ".)".repeat(n / 2) + "x", "a".repeat(n) + "?", "a".repeat(n) + '"b', "a-".repeat(n / 2), "https://app.seer.pm/markets/100/" + "a".repeat(n)]) {
    assert.ok(splitRefs(text).length <= 2);
    looksLikeMarketRef(text);
    assert.deepEqual(refParts(text), {});
    const e = await resolve(text).then(() => assert.fail("a market"), (e: Error) => e);
    assert.ok(e instanceof MarketRefError && e.message.length < 400, e.message.slice(0, 400));
  }
  assert.ok(performance.now() - began < 3_000, "it took " + Math.round(performance.now() - began) + " ms");
});

test("the other sites that show Seer's markets are read too, each in its own way", async () => {
  for (const host of ["seer.pm", "seer-pm.netlify.app", "seer-landing.netlify.app", "seer-circles.netlify.app", "circles-markets.netlify.app"])
    for (const page of ["/markets/8453/" + TWIN, "/#/markets/8453/" + TWIN.toLowerCase() + "?outcome=1", "/verification-check/8453/" + TWIN + "/"]) {
      const m = await resolve("https://" + host + page);
      assert.deepEqual([m.chainId, m.address, m.site], [8453, TWIN, "app"], host + page);
    }
  // a page of the app is what stands before the #; what stands behind it is not looked at there
  assert.equal((await resolve("https://app.seer.pm/markets/8453/" + TWIN + "#/markets/10/" + TWIN)).chainId, 8453);
  for (const host of ["futarchy.seer.pm", "seer-futarchy.netlify.app"]) assert.equal((await resolve("https://" + host + "/market?proposalId=" + PROPOSAL)).kind, "futarchy");
  assert.equal((await resolve("https://risk-pricing-ui.netlify.app/predict")).site, "riskline");
});

test("Seer's pages that are about no market, or about no real money, say so", async () => {
  const { asked, sources } = fake();
  const no = (ref: string, text: RegExp) => refused(ref, [text], undefined, sources);
  for (const host of ["testnet.seer.pm", "seer-testnet.netlify.app"]) await no("https://" + host + "/markets/100/" + ONE, /Seer's test site\. Nothing there has a value/);
  for (const chain of [11155111, 10200]) await no("https://app.seer.pm/markets/" + chain + "/" + ONE, /on a test network\. Nothing there has a value/);
  for (const host of ["docs.seer.pm", "seer-3.gitbook.io"]) await no("https://" + host + "/" + ONE, /Seer's documentation, not a market/);
  for (const host of ["api.futarchy.seer.pm", "seer-futarchy-api.netlify.app", "seer-api-gateway.netlify.app"]) await no("https://" + host + "/markets/" + PROPOSAL, /is for programs, not the page of a market/);
  await no("https://impact-futures.netlify.app/markets/some-name", /cannot tell which market that page is about\. Follow the page's own link to Seer/);
  await no("https://app.seer.pm/collections/some-name", /a list of markets\. Open the ones you want/);
  for (const page of ["", "/markets", "/markets/100", "/create", "/contests/x"]) await no("https://opportunity.seer.pm" + page, /not the page of an opportunity\. Open one on opportunity\.seer\.pm/);
  for (const page of ["", "/contests", "/contests/", "/contests/a/b", "/run", "/run?contest=a", "/contests/a%20b", "/contests/%3Cb%3E", "/run?id=../x", "/contests/" + "a".repeat(61), "/anything"]) await no("https://deep.seer.pm" + page, /not the page of a contest\. Open one on deep\.seer\.pm/);
  for (const page of ["", "/market", "/market/0x12", "/market/" + ONE + "/x", "/create", "/markets/100/" + ONE]) await no("https://foresight.kleros.io" + page, /not the page of a session\. Open one on foresight\.kleros\.io/);
  for (const page of ["", "/s", "/s/a", "/s/abcd1234/x", "/s/..%2F..%2Fx", "/admin/abcd1234"]) await no("https://seer-lab.netlify.app" + page, /not the page of a market\. Open the market on seer-lab\.netlify\.app/);
  for (const page of ["/f/abcd1234", "/forecast"]) await no("https://seer-lab.netlify.app" + page, /play money, so there is nothing to trade/);
  assert.deepEqual(asked, [], "nobody is asked about any of these");
});

test("the end of an app link, the chain and the address, is enough", async () => {
  assert.equal((await resolve("8453/" + TWIN)).name, "Twin on Base");
  assert.equal((await resolve("10:" + TWIN.toLowerCase())).name, "Twin on Optimism");
  await refused("137/" + TWIN, [/chain 137, which this bot does not trade/]);
  await refused("10/0x12", [/it has 2 characters after 0x/]);
  await refused("8453/" + TWIN, [/a market on Base, not on Optimism/], 10);
});

// ---------------------------------------------------------------- links that stand for several markets

/** What groups.ts would find: these markets, as one group. */
const group = (...markets: Address[]) => ({ group: { id: "g:1", name: "The group" }, markets: markets.map((address, i) => ({ address, name: "Market " + (i + 1) })), note: "Said once." });

test("each kind of link asks for what it stands for, and the note of a group stands on its first market only", async () => {
  const how: string[] = [];
  const sources = fake({ around: async (chain, address, h) => (how.push(chain + " " + address + " " + h), group(ONE, TWIN)) }).sources;
  for (const [ref, site, asks] of [
    ["https://app.seer.pm/markets/100/" + ONE, "app", "any"], ["https://app.seer.pm/markets/100/one-market?outcome=1", "app", "any"], [ONE, "address", "any"], ["100/" + ONE, "app", "any"],
    ["https://opportunity.seer.pm/markets/100/" + ONE + "?outcome=97", "opportunity", "part"], ["https://opportunity-markets.netlify.app/markets/100/" + ONE, "opportunity", "part"],
    ["https://foresight.kleros.io/market/" + ONE, "foresight", "session"], ["https://kleros-foresight.netlify.app/market/" + ONE.toLowerCase() + "/?x=1", "foresight", "session"],
  ]) {
    how.length = 0;
    const all = await resolveMarkets(ref, { sources });
    assert.deepEqual(how, ["100 " + ONE + " " + asks], ref);
    assert.deepEqual(all.map((m) => [m.chainId, m.address, m.kind, m.site, m.name, m.link, m.group, m.note]), [ONE, TWIN].map((a, i) => [100, a, "market", site, "Market " + (i + 1), "https://app.seer.pm/markets/100/" + a, { id: "g:1", name: "The group" }, i ? undefined : "Said once."]), ref);
  }
  // a market that stands for itself has no group
  assert.deepEqual(await resolveMarkets(ONE, { sources: fake({ around: async () => ({ markets: [{ address: ONE, name: "One" }] }) }).sources }), [{ chainId: 100, address: ONE, kind: "market", site: "address", name: "One", link: "https://app.seer.pm/markets/100/" + ONE }]);
  assert.equal((await resolveMarkets(PROPOSAL, { sources: fake().sources }))[0].kind, "futarchy", "a proposal is always one");
});

test("a command gets the market in the link and nothing near it; a link that means several is refused there", async () => {
  // fake() fails the test when anybody asks what belongs to the market
  for (const ref of ["https://app.seer.pm/markets/100/" + ONE, "one-market", ONE, "100/" + ONE]) assert.deepEqual([(await resolve(ref)).address, (await resolve(ref)).group], [ONE, undefined], ref);
  const two = fake({ around: async () => group(ONE, TWIN), contest: async () => group(ONE, TWIN, RISK) }).sources;
  for (const ref of ["https://opportunity.seer.pm/markets/100/" + ONE, "https://foresight.kleros.io/market/" + ONE]) await refused(ref, [/stands for 2 markets\. Give the app\.seer\.pm link or the address of one of them\. npm run group with the same link shows all of them\.$/], undefined, two);
  await refused("https://deep.seer.pm/contests/round3", [/stands for 3 markets/], undefined, two);
  assert.equal((await resolve("https://foresight.kleros.io/market/" + ONE, undefined, fake({ around: async () => ({ ...group(TWIN), left: 0 }) }).sources)).address, TWIN, "one that means a single market is that market");
  // two that are over belong to it as well: somebody who wants to redeem there must not get the third one instead
  const last = fake({ around: async () => ({ ...group(TWIN), left: 2 }) }).sources;
  await refused("https://foresight.kleros.io/market/" + ONE, [/stands for 3 markets\. Give the app\.seer\.pm link/], undefined, last);
  assert.equal((await resolveMarkets("https://foresight.kleros.io/market/" + ONE, { sources: last })).length, 1, "the list of markets takes what can be traded of it");
});

test("a contest is looked up in the table, never by its name", async () => {
  const ids: string[] = [];
  const sources = fake({ contest: async (c) => (ids.push(c.id + " " + c.state), group(ONE)) }).sources;
  for (const ref of ["https://deep.seer.pm/contests/round3", "https://deep.seer.pm/run?id=ROUND3", "deep-pm.netlify.app/contests/Round3/"]) assert.deepEqual((await resolveMarkets(ref, { sources })).map((m) => [m.chainId, m.site, m.address]), [[10, "deep", ONE]], ref);
  assert.deepEqual(ids, Array(3).fill("round3 open"));
  await refused("https://deep.seer.pm/contests/round9", [/does not know the contest "round9" yet/, /Open the ones you want on app\.seer\.pm/], undefined, sources);
  await refused("https://deep.seer.pm/contests/constructor", [/does not know the contest "constructor" yet/], undefined, sources);
  await refused("https://deep.seer.pm/contests/round3", [/a market on Optimism, not on Gnosis/], 100, sources);
  assert.equal(ids.length, 3);
});

test("nothing to trade is final; something that did not answer is not", async () => {
  const over = fake({ around: async () => { throw new NoGroup("It is over."); }, contest: async () => { throw new NoGroup("It is over."); } }).sources;
  const down = fake({ around: async () => { throw new Error("app.seer.pm did not answer"); }, contest: async () => { throw new Error("RPC failed after 4 attempts"); }, lab: async () => { throw new Error("HTTP 502"); } }).sources;
  for (const ref of ["https://foresight.kleros.io/market/" + ONE, "https://opportunity.seer.pm/markets/100/" + ONE, "https://deep.seer.pm/contests/round3"]) {
    const e = await refused(ref, [/^It is over\.$/], undefined, over);
    assert.equal(e.later, false);
    assert.equal((await refused(ref, [/^Not everything this link stands for could be read just now, so nothing was taken\. Try again in a few minutes\.$/], undefined, down)).later, true);
  }
  assert.equal((await refused("https://seer-lab.netlify.app/s/abcd1234", [/did not say which market that is\. Try again/], undefined, down)).later, true);
  await refused("https://foresight.kleros.io/market/" + PROPOSAL, [/a futarchy proposal, not a session/]);
  await refused("https://foresight.kleros.io/market/" + NOTHING, [/There is no market at 0x\w{40} on Gnosis/]);
  await refused("https://foresight.kleros.io/market/" + ONE, [/a market on Gnosis, not on Base/], 8453);
});

test("a set of seer-lab is what its links to app.seer.pm say, and nothing else it says is believed", async () => {
  const app = (chain: number, a: Address) => "https://app.seer.pm/markets/" + chain + "/" + a;
  const lab = (links: string[] | undefined, more: Partial<Sources> = {}) => fake({ lab: async (id) => (assert.equal(id, "Abcd1234"), links && { name: "The set", links }), ...more }).sources;
  const ref = "https://seer-lab.netlify.app/s/Abcd1234";
  const m = await resolve(ref, undefined, lab([app(8453, TWIN)]));
  assert.deepEqual([m.chainId, m.address, m.site, m.name], [8453, TWIN, "lab", "Twin on Base"]);
  const all = await resolveMarkets(ref, { sources: lab([app(8453, TWIN), app(8453, ONE)], { allOf: async (chain, addresses, g) => ({ group: g, markets: addresses.map((address) => ({ address, name: "On " + chain })) }) }) });
  assert.deepEqual(all.map((x) => [x.chainId, x.address, x.site, x.group]), [TWIN, ONE].map((a) => [8453, a, "lab", { id: "lab:Abcd1234", name: "The set" }]));
  await refused(ref, [/has no market with that link/], undefined, lab(undefined));
  for (const links of [["https://evil.com/markets/8453/" + TWIN], [app(8453, TWIN), ""], [app(8453, TWIN), app(10, TWIN)], ["https://app.seer.pm/markets/8453/twin"], ["https://futarchy.seer.pm/market?proposalId=" + PROPOSAL], [app(137, TWIN)]])
    await refused(ref, [/named a market this bot cannot read/], undefined, lab(links));
  await refused(ref, [/a market on Base, not on Gnosis/], 100, lab([app(8453, TWIN)]));
});

// ---------------------------------------------------------------- names

test("a link with the market's name in it is looked up on its own chain only", async () => {
  const { asked, sources } = fake();
  const m = await resolve("https://app.seer.pm/markets/8453/twin?x=1", undefined, sources);
  assert.deepEqual([m.chainId, m.address, m.name], [8453, TWIN, "Twin on Base"]);
  assert.deepEqual(asked, ["Seer Base", "Base"]);
  assert.equal((await resolve("https://app.seer.pm/markets/100/ONE-Market")).address, ONE, "upper case");
  assert.equal((await resolve("https://app.seer.pm/markets/100/%C3%A9lan")).address, ONE, "percent-encoded");
  assert.equal((await resolve("https://app.seer.pm/markets/10/-odd--slug-/")).address, TWIN, "a dash at the edge belongs to it");
});

test("a name by itself is taken only when one chain has it", async () => {
  assert.deepEqual([(await resolve("one-market")).address, (await resolve("one-market")).chainId], [ONE, 100]);
  assert.equal((await resolve("twin", 10)).name, "Twin on Optimism");
  await refused("twin", [/a market called "twin" on Optimism and Base/, /--chain 10 for Optimism or --chain 8453 for Base/]);
  await refused("no-such-market", [/Seer has no market called "no-such-market"\./, /Paste the link/]);
  await refused("one-market", [/no market called "one-market" on Base/, /It has one on Gnosis/, /--chain 100/], 8453);
  await refused("https://app.seer.pm/markets/10/one-market", [/no market called "one-market" on Optimism/, /It has one on Gnosis/]);
});

test("a website that is down is not a market that does not exist", async () => {
  const down = fake({ lookUp: async (chain) => { if (chain === 8453) throw new Error("HTTP 502"); return undefined; } }).sources;
  for (const ref of ["no-such-market", "https://app.seer.pm/markets/8453/twin"]) assert.equal((await refused(ref, [/did not answer/, /Try again/], undefined, down)).later, true);
  // one chain has the name, another did not answer: it may have it too
  const half = fake({ lookUp: async (chain) => { if (chain === 1) throw new Error("timeout"); return chain === 100 ? { address: ONE } : undefined; } }).sources;
  await refused("one-market", [/did not answer/], undefined, half);
});

// ---------------------------------------------------------------- addresses

test("an address that is a different market on two chains is refused, naming both", async () => {
  await refused(TWIN, [/is one market on Optimism \("Twin on Optimism"\) and another on Base \("Twin on Base"\)/, /--chain 10 for Optimism or --chain 8453 for Base/]);
  assert.equal((await resolve(TWIN, 8453)).name, "Twin on Base");
  assert.equal((await resolve(TWIN.toLowerCase(), 10)).name, "Twin on Optimism");
  await refused(TWIN_PROPOSAL, [/one market on Base \("Proposal on Base"\) and another on Ethereum \("Proposal on Ethereum"\)/]);
});

test("an address in the bot's own list has the chain it is listed on, and nobody else is asked", async () => {
  const { asked, sources } = fake({ listed: (a) => (a === TWIN ? [8453] : []), down: [10] });
  assert.equal((await resolve(TWIN, undefined, sources)).name, "Twin on Base");
  assert.deepEqual(asked, ["Base"]);
  await refused(TWIN, [/one market on Optimism \("Twin on Optimism"\) and another on Base \("Twin on Base"\)/], undefined, fake({ listed: () => [10, 8453] }).sources);
  await refused(TWIN, [/one market on Optimism and another on Base \("Twin on Base"\)\. Paste/], undefined, fake({ listed: () => [10, 8453], down: [10] }).sources);
  assert.equal((await resolve(TWIN, 10, fake({ listed: () => [8453] }).sources)).chainId, 10, "--chain comes before the list");
});

test("an address that is a market on one chain is found there, once every chain has answered", async () => {
  const m = await resolve(ONE);
  assert.deepEqual([m.chainId, m.site, m.link], [100, "address", "https://app.seer.pm/markets/100/" + ONE]);
  const e = await refused(ONE, [/Could not read Base and Ethereum just now, and the same address can be a different market there/], undefined, fake({ down: [8453, 1] }).sources);
  assert.equal(e.later, true);
  // the chain that was named is the only one asked
  const { asked, sources } = fake({ down: [10, 8453, 1] });
  assert.equal((await resolve(ONE, 100, sources)).chainId, 100);
  assert.deepEqual(asked, ["Gnosis"]);
  assert.equal((await refused(ONE, [/Could not read Gnosis just now/], 100, fake({ down: [100] }).sources)).later, true);
});

test("an address that is no market says what it is, and where the market is if there is one", async () => {
  await refused(NOTHING, [/There is no market at 0x[\w]{40} on Gnosis, Optimism, Base or Ethereum/]);
  await refused(TOKEN, [/is a contract on Gnosis and Ethereum, but not a Seer market/]);
  await refused(OLD, [/one of Seer's first markets, on Gnosis, which this bot cannot trade/]);
  await refused(ONE, [/There is no market at 0x\w{40} on Base/, /There is one on Gnosis: .*--chain 100/], 8453);
  await refused("https://app.seer.pm/markets/1/" + ONE, [/no market at 0x\w{40} on Ethereum/, /There is one on Gnosis/]);
  await refused("https://app.seer.pm/markets/100/" + TOKEN, [/is a contract on Gnosis, but not a Seer market/]);
  await refused("https://app.seer.pm/markets/100/" + MIXED, [/one of Seer's first markets/, /There is one on Ethereum/]);
});

const EVERY_WAY = [ONE, "one-market", "https://app.seer.pm/markets/100/" + ONE, "https://app.seer.pm/markets/100/one-market", "https://opportunity.seer.pm/markets/100/" + ONE, "https://foresight.kleros.io/market/" + ONE, PROPOSAL, "https://futarchy.seer.pm/markets/" + PROPOSAL, "https://risk.seer.pm", "https://seer-lab.netlify.app/s/abcd1234"];
const oneOf = (more: Partial<Sources>) => fake({ lab: async () => ({ name: "", links: ["https://app.seer.pm/markets/100/" + ONE] }), around: async (_, address) => ({ markets: [{ address, name: "One" }] }), ...more }).sources;

test("a contract that only looks like a market is refused, whatever link it came with", async () => {
  const why = "This market was made by none of Seer's factories.";
  const asked: string[] = [];
  const fakes = oneOf({ origin: async (chain, address) => (asked.push(chain + " " + address), { may: "never", why }), around: unasked("what belongs to a false market") });
  for (const ref of EVERY_WAY) assert.equal((await refused(ref, [/made by none of Seer's factories/], undefined, fakes)).later, false);
  assert.deepEqual(asked, EVERY_WAY.map((ref) => "100 " + (/futarchy/.test(ref) || ref === PROPOSAL ? PROPOSAL : /risk/.test(ref) ? RISK : ONE)));
  const silent = oneOf({ origin: async () => { throw new Error("RPC failed after 4 attempts"); } });
  for (const ref of EVERY_WAY) assert.equal((await refused(ref, [/Could not check on Gnosis just now whether this market is one of Seer's/], undefined, silent)).later, true);
});

test("a market in which nothing may be opened is taken with a note, because what is held there can be sold", async () => {
  const leave = oneOf({ origin: async () => ({ may: "leave", why: "This market comes from a test." }) });
  for (const ref of [ONE, "https://app.seer.pm/markets/100/" + ONE, PROPOSAL, "https://risk.seer.pm"]) assert.equal((await resolve(ref, undefined, leave)).note, "This market comes from a test.", ref);
});

test("a private key pasted by mistake is not repeated and not sent anywhere", async () => {
  const { asked, sources } = fake();
  for (const key of ["0x" + "7e".repeat(32), "7E".repeat(32), "https://app.seer.pm/markets/100/0x" + "7e".repeat(32)]) {
    const e = await refused(key, [/Never paste a private key/], undefined, sources);
    assert.doesNotMatch(e.message, /7e7e/i);
  }
  // it looks like the name of a market, and Seer would be asked for one that is called so
  for (const secret of ["sk-ant-oat01-" + "A1b2_C3-".repeat(9), "sk-proj-" + "A1b2".repeat(12), "sk-" + "A1b2".repeat(12), "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzb21lYm9keSJ9.c2lnbmF0dXJl"]) {
    const e = await refused(secret, [/^That looks like a sign-in or a key of Claude or ChatGPT\./], undefined, sources);
    assert.doesNotMatch(e.message, /A1b2|eyJ/);
  }
  assert.deepEqual(asked, []);
});

// ---------------------------------------------------------------- futarchy

test("a proposal is never taken for an ordinary market, however it is pasted", async () => {
  for (const ref of [
    PROPOSAL, "https://app.seer.pm/markets/100/" + PROPOSAL, "https://app.seer.pm/markets/100/proposal", "proposal",
    "https://futarchy.seer.pm/markets/" + PROPOSAL, "https://futarchy.seer.pm/market?proposalId=" + PROPOSAL, "futarchy.seer.pm/market/?tab=x&proposalId=" + PROPOSAL.toLowerCase() + "#pools",
    "https://futarchy.fi/markets/" + PROPOSAL, "https://app.futarchy.fi/market?address=" + PROPOSAL, "https://www.futarchy.fi/market?marketId=" + PROPOSAL, "<https://futarchy.fi/market?proposal=" + PROPOSAL + ">",
  ]) {
    const m = await resolve(ref);
    assert.deepEqual([m.chainId, m.address, m.kind, m.name], [100, PROPOSAL, "futarchy", "Proposal"], ref);
    assert.match(m.link, new RegExp("^https://futarchy\\.seer\\.pm/.*" + PROPOSAL, "i"));
  }
  const m = await resolve(MIXED);
  assert.deepEqual([m.chainId, m.kind], [1, "futarchy"], "what it is on another chain does not matter");
});

test("a futarchy link names no chain, so it is taken only when one chain has the proposal", async () => {
  const link = "https://futarchy.seer.pm/markets/" + TWIN_PROPOSAL;
  await refused(link, [/is one proposal on Ethereum \("Proposal on Ethereum"\) and another on Base \("Proposal on Base"\), and its link does not say which\. Add --chain 1 for Ethereum or --chain 8453 for Base/]);
  assert.equal((await resolve(link, 1)).name, "Proposal on Ethereum");
  await refused("https://futarchy.seer.pm/markets/" + MIXED, [/Could not read Base just now/], undefined, fake({ down: [8453] }).sources);
  // Gnosis's factories are on no other chain
  assert.equal((await resolve("https://futarchy.seer.pm/markets/" + PROPOSAL, undefined, fake({ down: [1, 8453] }).sources)).chainId, 100);
  await refused("https://futarchy.seer.pm/markets/" + PROPOSAL, [/no futarchy proposals on Optimism/], 10);
  await refused("https://futarchy.seer.pm/markets/" + ONE, [/an ordinary market on Gnosis, not a futarchy proposal/]);
  await refused("https://futarchy.seer.pm/markets/" + NOTHING, [/no futarchy proposal at 0x\w{40}/, /does not trade/]);
  await refused("https://futarchy.seer.pm/market?proposalId=" + PROPOSAL + "&address=" + MIXED, [/two different proposals/]);
  for (const page of ["", "/markets", "/market", "/create?proposalId=" + PROPOSAL, "/market?proposalId=0x12"]) await refused("https://futarchy.seer.pm" + page, [/not the page of a proposal/]);
});

// ---------------------------------------------------------------- Riskline

test("Riskline's page stands for its current market, to be asked again at every pass", async () => {
  for (const ref of ["https://risk.seer.pm", "https://risk.seer.pm/predict", "risk.seer.pm/history/?x=1", "https://www.risk.seer.pm/quarters"]) {
    const m = await resolve(ref);
    assert.deepEqual([m.chainId, m.address, m.kind, m.site, m.follow, m.link, m.note], [100, RISK, "market", "riskline", true, "https://app.seer.pm/markets/100/" + RISK, undefined], ref);
  }
  assert.match((await resolve("https://risk.seer.pm/asset/some-asset")).note ?? "", /one market for all its assets/);
  const ended = fake({ riskline: async () => ({ chain: 100, address: RISK, quarter: "2020-Q1", ends: 1_585_699_200 }) }).sources;
  assert.match((await resolve("https://risk.seer.pm", undefined, ended)).note ?? "", /quarter this market is about \(2020-Q1\) has ended/);
  assert.equal((await resolve("https://app.seer.pm/markets/100/" + RISK)).follow, undefined, "its own link stays with that market");
});

test("what Riskline's page says is checked before it is believed", async () => {
  assert.equal((await refused("https://risk.seer.pm", [/did not say which market/], undefined, fake({ riskline: async () => { throw new Error("HTTP 500"); } }).sources)).later, true);
  await refused("https://risk.seer.pm", [/not the type of market Riskline has/], undefined, fake({ riskline: async () => ({ chain: 100, address: ONE }) }).sources);
  await refused("https://risk.seer.pm", [/not the type of market Riskline has/], undefined, fake({ riskline: async () => ({ chain: 100, address: PROPOSAL }) }).sources);
  for (const answer of [{ chain: 137, address: RISK }, { chain: 100, address: "0x12" }]) await refused("https://risk.seer.pm", [/named no market this bot can trade/], undefined, fake({ riskline: async () => answer }).sources);
  await refused("https://risk.seer.pm/predict?market=" + ONE, [/names one particular market/]);
  await refused("https://risk.seer.pm/quarters/2026-Q1", [/does not know that Riskline page/]);
});

// ---------------------------------------------------------------- --rpc

test("an endpoint given with --rpc settles the chain when nothing else does, and may not contradict it", async () => {
  const base = fake({ chainOf: async () => 8453 }).sources;
  assert.equal((await resolve(TWIN, undefined, base, "https://node")).name, "Twin on Base");
  await refused("https://app.seer.pm/markets/10/" + TWIN, [/--rpc is for Base, and this market is on Optimism/], undefined, base, "https://node");
  await refused(TWIN, [/--rpc is for Base, and this market is on Optimism/], 10, base, "https://node");
  await refused(TWIN, [/--rpc is for chain 137, which this bot does not trade/], undefined, fake({ chainOf: async () => 137 }).sources, "https://node");
  await refused(TWIN, [/--rpc could not be used/], undefined, fake({ chainOf: async () => { throw new Error("dead"); } }).sources, "https://node");
});

// ---------------------------------------------------------------- reading without asking

test("a pasted text is split into its references", () => {
  const a = "https://app.seer.pm/markets/100/" + ONE;
  const b = "https://futarchy.seer.pm/market?proposalId=" + PROPOSAL;
  assert.deepEqual(splitRefs(a + "\n" + b + "\r\n" + a), [a, b]);
  assert.deepEqual(splitRefs(a + "," + b + ", " + ONE + ";twin-market, 10/" + TWIN), [a, b, ONE, "twin-market", "10/" + TWIN]);
  assert.deepEqual(splitRefs("Please trade this one: <" + a + ">, and (" + b + ")."), [a, b]);
  assert.deepEqual(splitRefs("- [a well-known market](" + a + ")\n- [b](" + b + ")"), [a, b], "Markdown; words with a dash are no markets in a sentence");
  assert.deepEqual(splitRefs("start " + a + " --chain 100"), [a]);
  assert.deepEqual(splitRefs("one-market two-market"), ["one-market", "two-market"]);
  assert.deepEqual(splitRefs("anything"), ["anything"], "a single word is left for the resolver to refuse");
  assert.deepEqual(splitRefs(a + " https://evil.com/x"), [a, "https://evil.com/x"], "a stranger's link is kept, so that it is refused aloud");
  assert.deepEqual(splitRefs("https://app.seer.pm/mark… " + b), ["https://app.seer.pm/mark…", b]);
  assert.deepEqual([splitRefs(""), splitRefs(" \n ")], [[], []]);
});

test("whether a text is meant as a market, and what it says by itself", () => {
  for (const yes of ["app.seer.pm/markets/100/x", "https://risk.seer.pm", "https://deep.seer.pm/x", "foresight.kleros.io/market/x", ONE, "100/" + ONE, "0xa1a1a1", "one-market", "<https://futarchy.fi/x>"]) assert.ok(looksLikeMarketRef(yes), yes);
  for (const no of ["", "yes", "--markets", "https://evil.com/x", "https://app.seer.pm.evil.com/markets/100/" + ONE, "two words-here", "report.pdf", "100"]) assert.ok(!looksLikeMarketRef(no), no);
  assert.deepEqual(refParts("https://app.seer.pm/markets/10/" + TWIN), { chain: 10, address: TWIN, link: true });
  assert.deepEqual(refParts("https://app.seer.pm/markets/10/twin"), { chain: 10, address: undefined, link: true });
  assert.deepEqual(refParts("https://futarchy.fi/markets/" + PROPOSAL), { chain: undefined, address: PROPOSAL, link: true });
  assert.deepEqual(refParts(TWIN.toLowerCase()), { chain: undefined, address: TWIN, link: false });
  assert.deepEqual(refParts("https://evil.com/" + TWIN), {});
  assert.deepEqual(refParts("https://opportunity.seer.pm/markets/100/" + ONE + "?outcome=3"), { chain: 100, address: ONE, link: true });
  assert.deepEqual(refParts("https://foresight.kleros.io/market/" + ONE), { chain: 100, address: undefined, link: true }, "the market in the link is not one of those it stands for");
  assert.deepEqual(refParts("https://deep.seer.pm/contests/x"), { chain: undefined, address: undefined, link: true });
  assert.deepEqual(refParts("10/" + TWIN), { chain: 10, address: TWIN, link: true });
});

test("a name anyone may have given a market is made safe to print", async () => {
  assert.equal(cleanName('  a \\"b\\"\n\u001b[31mc\u202Ed\u200B  '), 'a "b" [31mcd');
  assert.equal(cleanName("x".repeat(300)).length, 200);
  await assert.rejects(resolveMarkets("two words", { sources: fake().sources }), /one market at a time/);
  await assert.rejects(resolveMarkets(" ", { sources: fake().sources }), /There is no market in that/);
});

// ---------------------------------------------------------------- the contract's own word

/** A contract that answers these functions and reverts on every other. */
function contract(answers: Record<string, unknown>, code: string | null = "0x60"): PublicClient {
  return {
    getCode: async ({ address }: { address: Address }) => (address === ONE ? code : "0x60") ?? undefined,
    readContract: async ({ functionName }: { functionName: string }) => {
      if (!(functionName in answers)) throw new ContractFunctionRevertedError({ abi: parseAbi(["function x()"]), functionName });
      if (answers[functionName] instanceof Error) throw answers[functionName];
      return answers[functionName];
    },
  } as unknown as PublicClient;
}

test("the contract itself says what it is", async () => {
  assert.deepEqual(await lookAt(contract({ marketName: "Q", questionsIds: [], templateId: 3n }), ONE), { is: "market", name: "Q", template: 3 });
  assert.deepEqual(await lookAt(contract({ marketName: "Q", collateralToken2: ONE }), ONE), { is: "futarchy", name: "Q", template: undefined });
  assert.equal((await lookAt(contract({ marketName: "Q", collateralToken2: ONE, questionsIds: [], templateId: 2n }), ONE)).is, "futarchy", "in doubt, not an ordinary market");
  assert.equal((await lookAt(contract({ marketName: "Q", templateId: 2n }), ONE)).is, "old market");
  assert.equal((await lookAt(contract({}), ONE)).is, "other contract");
  assert.equal((await lookAt(contract({ questionsIds: [] }, null), ONE)).is, "nothing");
  assert.equal((await lookAt(contract({ collateralToken2: ONE }, null), ONE)).is, "nothing", "without a contract there is no proposal either");
});

test("an endpoint that has lost its data finds nothing anywhere: that is no answer about this market", async () => {
  // read as a no, an address that is a market on two chains would be taken for the only one of its kind
  const blank = { getCode: async () => undefined } as unknown as PublicClient;
  await assert.rejects(withoutPauses(() => lookAt(blank, ONE)), /finds no contract at all/);
});

test("an endpoint that fails is not a contract that says no", async () => {
  await assert.rejects(lookAt(contract({ marketName: "Q", questionsIds: [], templateId: 2n, collateralToken2: new Error("fetch failed") }), ONE), /RPC failed after/);
});
