import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { hurry } from "../src/purse.js";
import { CHAINS, PUBLIC_RPC, type ChainId } from "../src/config.js";
import { checkedRpcUrls, eachClient, getPublicClient, getRpcUrls, resolveSigner, tellSoon } from "../src/clients.js";

const MINE = "https://mine.example/";
/** The chain each endpoint serves; every question is kept. */
const ofGnosis = new URL(PUBLIC_RPC[100].read[0]).href;
const serves: Record<string, number | undefined> = { [MINE]: 8453, [new URL(PUBLIC_RPC[10].read[0]).href]: 10, [ofGnosis]: 100 };
/** What an endpoint says to everything but the question for its chain: [HTTP status, error]. */
const refuses: Record<string, [number, object] | undefined> = {};
/** How many seconds old its newest block is (0 when not named), and what it answers instead of a number. */
const age: Record<string, number | undefined> = {};
const odd: Record<string, ((method: string, asksMulticall3: boolean) => object | string | undefined) | undefined> = {};
/** Nothing at all comes back from these, and how long each question to them was waited for, in seconds. */
const mute = new Set<string>();
/** and these do not even take the call: what Node's fetch says after ten seconds on a PC whose packets go nowhere */
const away = new Set<string>();
/** and these take so many seconds for every answer */
const slow: Record<string, number | undefined> = {};
const waited: Array<[method: string, seconds: number]> = [];
const asked: string[] = [];
const said: string[] = [];
const real = { fetch: globalThis.fetch, error: console.error };
globalThis.fetch = async (url, init) => {
  const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params?: Array<{ to?: string }> };
  const chain = serves[String(url)], since = Date.now();
  if (away.has(String(url))) {
    await new Promise<void>((done, no) => {
      const t = setTimeout(done, 10_000);
      init!.signal!.addEventListener("abort", () => (clearTimeout(t), method !== "eth_getBlockByNumber" && waited.push([method, (Date.now() - since) / 1000]), no(new DOMException("nobody listens any more", "AbortError"))));
    });
    if (method !== "eth_getBlockByNumber") waited.push([method, (Date.now() - since) / 1000]);
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("Connect Timeout Error (timeout: 10000ms)"), { name: "ConnectTimeoutError", code: "UND_ERR_CONNECT_TIMEOUT" }) });
  }
  if (mute.has(String(url)) || slow[String(url)])
    await new Promise<void>((done, no) => {
      init!.signal!.addEventListener("abort", () => {
        if (method !== "eth_getBlockByNumber") waited.push([method, (Date.now() - since) / 1000]);
        no(new DOMException("nobody listens any more", "AbortError"));
      });
      if (slow[String(url)]) setTimeout(done, 1000 * slow[String(url)]!);
    });
  if (method !== "eth_getBlockByNumber") asked.push(String(url) + " " + method); // asked beside the first question to each
  if (chain === undefined) return new Response("", { status: 502 });
  if (method === "eth_getBlockByNumber") return Response.json({ jsonrpc: "2.0", id, result: { number: "0x1", timestamp: "0x" + Math.floor(Date.now() / 1000 - (age[String(url)] ?? 0)).toString(16), transactions: [] } });
  const other = odd[String(url)]?.(method, params?.[0]?.to === "0xcA11bde05977b3631167028862bE2a173976CA11");
  if (other !== undefined) return typeof other === "string" ? new Response(other, { headers: { "content-type": "text/plain" } }) : Response.json({ jsonrpc: "2.0", id, ...other });
  const no = refuses[String(url)];
  if (no && method !== "eth_chainId") return Response.json({ jsonrpc: "2.0", id, error: no[1] }, { status: no[0] });
  return Response.json({ jsonrpc: "2.0", id, result: "0x" + (method === "eth_chainId" ? chain : 1_000 + chain).toString(16) });
};
console.error = (line: string) => void said.push(line);
test.after(() => {
  globalThis.fetch = real.fetch;
  console.error = real.error;
});
test.beforeEach(() => void (asked.length = said.length = 0));

test("an endpoint of another chain, in the wrong line of .env, is not used and that is said once", async () => {
  // One address can be a market on two chains: asked about Optimism, an endpoint of Base answers with Base's market.
  process.env.RPC_URL_10 = MINE;
  const balance = () => getPublicClient(10).getBalance({ address: "0x0000000000000000000000000000000000000001" });
  assert.deepEqual([await balance(), await balance()], [1010n, 1010n], "the public endpoint of the right chain answered");
  assert.deepEqual(asked.filter((a) => a.startsWith(MINE)), [MINE + " eth_chainId"], "asked once what it serves, and nothing else");
  assert.deepEqual(said, ["The endpoint " + new URL(MINE).host + " is for Base, not for Optimism, so it is not used. Correct RPC_URL_10."]);
});

test("the right endpoint is used, and one that is down is left alone for a minute and then asked again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  delete process.env.RPC_URL_10;
  process.env.RPC_URL_100 = "https://right.example/";
  const block = () => getPublicClient(100).getBlockNumber({ cacheTime: 0 });
  assert.equal(await block(), 1100n);
  assert.ok(asked.includes(ofGnosis + " eth_blockNumber"), "down: the public one answered");
  serves["https://right.example/"] = 100;
  asked.length = 0;
  assert.equal(await block(), 1100n);
  assert.deepEqual(asked, [ofGnosis + " eth_blockNumber"], "a moment later the one that failed is not even asked");
  t.mock.timers.tick(61_000);
  asked.length = 0;
  assert.deepEqual([await block(), await block()], [1100n, 1100n]);
  assert.deepEqual(asked, ["https://right.example/ eth_chainId", "https://right.example/ eth_blockNumber", "https://right.example/ eth_blockNumber"]);
  assert.deepEqual(said, []);
});

test("a limit on requests puts an endpoint to rest however it is worded; a refused question or a revert does not", async () => {
  // word for word what public endpoints answered in December 2026
  const cases: Array<[rests: boolean, status: number, error: object]> = [
    [true, 429, { code: -32016, message: "Your IP has exceeded its requests per second capacity. Please consider using a dedicated API provider" }],
    [true, 429, { code: -32005, message: "rate limit exceeded" }],
    [true, 200, { code: -32005, message: "Rate limit exceeded for keyless access. Use a free API key for higher limits" }],
    [true, 401, { code: -32000, message: "Unauthorized: You must authenticate your request with an API key." }],
    [false, 200, { code: -32005, message: "Log response size exceeded. Maximum allowed number of requested blocks is 1000" }],
    [false, 200, { code: -32602, message: "invalid params", data: "Block range too large: maximum 9000 blocks without an access key." }],
    [false, 413, { code: -32614, message: "eth_getLogs is limited to a 10,000 range" }],
    [false, 200, { code: -32701, message: "exceed maximum block range: 50000" }],
    [false, 400, { code: -32600, message: "Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range." }],
    [false, 200, { code: 3, message: "execution reverted: quota exceeded", data: "0x" }],
    [false, 200, { code: 3, message: "execution reverted: out of range", data: "0x" }],
  ];
  for (const [i, [rests, status, error]] of cases.entries()) {
    const url = "https://case-" + i + ".example/";
    serves[url] = 100;
    refuses[url] = [status, error];
    const ask = () => getPublicClient(100, url).getBlockNumber({ cacheTime: 0 }).catch((e: Error) => e);
    const first = await ask();
    if ("code" in error && error.code === 3) assert.ok(first instanceof Error, "a revert is an answer, not a reason to ask the next one");
    else assert.equal(first, 1100n, "the next one answered");
    asked.length = 0;
    await ask();
    assert.equal(asked.includes(url + " eth_blockNumber"), !rests, JSON.stringify(error));
  }
});

test("when every endpoint has just failed, all of them are asked again instead of none", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 10 * 60_000 });
  delete process.env.RPC_URL_100;
  const back = serves[ofGnosis];
  serves[ofGnosis] = undefined;
  const block = () => getPublicClient(100).getBlockNumber({ cacheTime: 0 });
  await assert.rejects(block());
  serves[ofGnosis] = back;
  assert.equal(await block(), 1100n);
});

/** Whether there was an answer at last, and the seconds that were waited for each that did not come. */
const asking = (t: TestContext) => async (question: Promise<unknown>): Promise<[answered: boolean, waited: number[]]> => {
  let answered: boolean | undefined;
  waited.length = 0;
  question.then(() => (answered = true), () => (answered = false));
  while (answered === undefined) {
    await new Promise(setImmediate);
    t.mock.timers.tick(100);
  }
  return [answered, waited.map(([, s]) => Math.round(s))];
};

test("when nobody says a word, every other small question is given up soon; one that is work, and a transaction, are waited for as before", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 3_600_000 }); // an hour later: nothing that was tried before counts
  delete process.env.RPC_URL_8453;
  const all = getRpcUrls(8453).map((u) => new URL(u).href), client = getPublicClient(8453), ask = asking(t);
  all.forEach((u) => mute.add(u));
  t.after(() => mute.clear());
  const each = (seconds: number) => all.map(() => seconds), somebody = "0x0000000000000000000000000000000000000001", block = () => ask(client.getBlockNumber({ cacheTime: 0 }));
  assert.deepEqual(await block(), [false, [...each(12), ...each(3)]]);
  assert.deepEqual(await ask(client.getBalance({ address: somebody })), [false, [...each(12), ...each(3)]]);
  assert.deepEqual(await ask(client.estimateGas({ to: somebody })), [false, [...each(12), ...each(12)]]);
  assert.deepEqual(await ask(client.sendRawTransaction({ serializedTransaction: "0x02" })), [false, each(12)]);
  // a slow line, where every answer takes longer than the short time: it must not stay with that
  mute.clear();
  for (const u of all) [serves[u], slow[u]] = [8453, 5];
  assert.deepEqual(await block(), [true, each(3)]);
  for (const u of all) [serves[u], slow[u]] = [undefined, undefined];
  all.forEach((u) => mute.add(u));
  await block();
  // one that answers again has all of its time again
  mute.delete(all[0]);
  serves[all[0]] = 8453;
  assert.deepEqual(await block(), [true, []]);
  mute.add(all[0]);
  const [answered, [first, second]] = await block();
  assert.deepEqual([answered, first, second], [false, 12, 12]);
});

test("in approve mode no key signs, whatever is typed and whatever is left of budget mode", async () => {
  const names = ["BOT_MODE", "LIQUIDITY_SIGNER", "PRIVATE_KEY", "LIQUIDITY_WALLET"], before = names.map((n) => process.env[n]);
  try {
    Object.assign(process.env, { BOT_MODE: "approve", LIQUIDITY_SIGNER: "metamask", PRIVATE_KEY: "0x" + "11".repeat(32) });
    delete process.env.LIQUIDITY_WALLET;
    await assert.rejects(resolveSigner(100, { signer: "key" }), /approve mode/);
    await assert.rejects(resolveSigner(100, { signer: "key", dryRun: true }), /approve mode/, "and the rehearsal says so, too");
    process.env.LIQUIDITY_SIGNER = "key";
    await assert.rejects(resolveSigner(100, {}), /approve mode/);
    process.env.BOT_MODE = "budget";
    assert.equal((await resolveSigner(100, {})).mode, "key");
  } finally {
    names.forEach((n, i) => (before[i] === undefined ? delete process.env[n] : (process.env[n] = before[i])));
  }
});

test("nobody takes the call: that is silence, too, and where a person waits the next questions are told at once", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 2 * 3_600_000 });
  delete process.env.RPC_URL_10;
  const all = getRpcUrls(10).map((u) => new URL(u).href), was = all.map((u) => serves[u]), client = getPublicClient(10), ask = asking(t), each = (seconds: number) => all.map(() => seconds), block = () => ask(client.getBlockNumber({ cacheTime: 0 }));
  all.forEach((u) => away.add(u));
  t.after(() => (away.clear(), tellSoon(false), all.forEach((u, i) => (serves[u] = was[i]))));
  assert.deepEqual(await block(), [false, [...each(10), ...each(3)]]);

  t.mock.timers.tick(120_000);
  hurry(true); // a command that sends money has the time that a PC needs to find its network again
  assert.deepEqual(await block(), [false, [...each(10), ...each(3)]]);

  t.mock.timers.tick(120_000);
  hurry();
  assert.deepEqual(await block(), [false, each(10)], "asked once, and not again after that");
  let why = "";
  assert.deepEqual(await ask(client.getBalance({ address: "0x0000000000000000000000000000000000000001" }).catch((e: Error) => Promise.reject((why = e.message)))), [false, []]);
  assert.match(why, /no endpoint answers/);
  assert.deepEqual(await block(), [false, []]);
  assert.deepEqual(await ask(client.estimateGas({ to: "0x0000000000000000000000000000000000000001" })), [false, [...each(10), ...each(10)]]);
  assert.deepEqual(await ask(client.sendRawTransaction({ serializedTransaction: "0x02" })), [false, each(10)]);
  t.mock.timers.tick(20_000);
  assert.deepEqual(await block(), [false, each(3)], "a moment later somebody may be there again");
  t.mock.timers.tick(20_000);
  away.delete(all[1]);
  serves[all[1]] = 10;
  assert.deepEqual(await block(), [true, [10]]);
  assert.deepEqual(await block(), [true, []]);
});

test("every chain has several public endpoints for each job, and a configured one goes before them, but not to check a trade at its own prices", () => {
  for (const chain of [1, 10, 100, 8453] as ChainId[])
    for (const job of ["read", "simulate", "logs"] as const) {
      const urls = PUBLIC_RPC[chain][job];
      assert.ok(urls.length > 1 && new Set(urls).size === urls.length, chain + " " + job);
      assert.ok(urls.every((u) => u.startsWith("https://")));
      const [first, ...rest] = urls, checks = job === "simulate";
      assert.deepEqual(getRpcUrls(chain, MINE, job), checks ? [first, MINE, ...rest] : [MINE, ...urls]);
      assert.deepEqual(getRpcUrls(chain, urls[1], job), checks ? urls : [urls[1], ...urls.filter((u) => u !== urls[1])], "named twice, asked once");
      assert.deepEqual(getRpcUrls(chain, "http://127.0.0.1:8545", job), ["http://127.0.0.1:8545", ...urls], "a node on this PC is the person's own");
      // whichever is configured, also the public one that is asked first for this, or a second one for the day the first is down
      if (checks) for (const own of [MINE, first, rest[0], PUBLIC_RPC[chain].read[0], MINE + "," + first, "https://localhost.example/"]) {
        const all = getRpcUrls(chain, own, job);
        assert.notEqual(all[0], getRpcUrls(chain, own)[0], CHAINS[chain].name + ", " + own + ": one that is wrong would check itself");
        assert.deepEqual([...all].sort(), [...new Set([...own.split(","), ...urls])].sort(), "and all of them can be asked");
      }
    }
});

test("a trade is checked by another endpoint than the one that its prices come from, on every chain", () => {
  for (const chain of [1, 10, 100, 8453] as ChainId[]) assert.notEqual(PUBLIC_RPC[chain].simulate[0], PUBLIC_RPC[chain].read[0], CHAINS[chain].name + ": one that is wrong would check itself");
});

test("an address that is used on its own is checked for its chain first", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 20 * 60_000 });
  serves["https://mine-too.example/"] = 10;
  process.env.RPC_URL_10 = MINE + ",https://mine-too.example/,https://down.example/";
  assert.deepEqual(await checkedRpcUrls(10), ["https://mine-too.example/", ...PUBLIC_RPC[10].read], "one is Base's, one is down");
  assert.deepEqual(await checkedRpcUrls(10, undefined, "simulate"), [PUBLIC_RPC[10].simulate[0], "https://mine-too.example/", ...PUBLIC_RPC[10].simulate.slice(1)]);
  delete process.env.RPC_URL_10;
  assert.deepEqual(await checkedRpcUrls(10), [...PUBLIC_RPC[10].read]);
  assert.deepEqual(asked.filter((a) => !a.endsWith("eth_chainId")), [], "asked for nothing but the chain");
});

test("a client for one endpoint refuses it when it serves another chain", async () => {
  const [first] = eachClient(10, MINE, "read");
  assert.equal(first.host, "mine.example");
  await assert.rejects(first.client.getBlockNumber({ cacheTime: 0 }), /is for Base, not for Optimism/);
});

test("an endpoint that is behind the others is not used, whichever clock is wrong", async (t) => {
  // on 23 December 2026 a trade was made twice on a copy of Gnosis whose first endpoint stood half an hour back
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 40 * 60_000 });
  const [first, second, ...rest] = PUBLIC_RPC[8453].read.map((u) => new URL(u).href);
  for (const u of [first, second]) serves[u] = 8453;
  const balance = () => getPublicClient(8453).getBalance({ address: "0x0000000000000000000000000000000000000001" });
  odd[first] = () => ({ result: "0x0" });
  assert.equal(await balance(), 0n, "the first one is believed");
  t.mock.timers.tick(61_000);
  age[first] = 3 * 3_600;
  assert.equal(await balance(), 9453n, "three hours behind: the second one is");
  assert.ok(asked.includes(first + " eth_getBalance"));
  asked.length = 0;
  assert.equal(await balance(), 9453n);
  assert.deepEqual(asked, [second + " eth_getBalance"], "and the first one is left alone for a minute");
  t.mock.timers.tick(61_000);
  odd[first] = () => ({ error: { code: 3, message: "execution reverted: too early" } });
  assert.equal(await balance(), 9453n, "nor is its no a no");
  // this PC's clock is two hours fast: every endpoint looks old, and none is behind another
  t.mock.timers.tick(61_000);
  for (const u of [first, second]) age[u] = 2 * 3_600;
  odd[first] = undefined;
  asked.length = 0;
  assert.equal(await balance(), 9453n);
  assert.deepEqual(asked, [first + " eth_getBalance"]);
  // nobody else can be asked which of the two is wrong
  t.mock.timers.tick(61_000);
  serves[second] = undefined;
  await assert.rejects(balance(), /is 120 minutes behind the chain, so it is not used|failed a moment ago|HTTP request failed/);
  await assert.rejects(eachClient(8453, undefined, "simulate").find((one) => first.includes(one.host))!.client.getBlockNumber({ cacheTime: 0 }), /mainnet\.base\.org is 120 minutes behind the chain/);
  for (const u of [first, second, ...rest]) delete age[u], delete serves[u];
});

test("one endpoint that names a later time than all others does not put them out of use", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 70 * 60_000 });
  const urls = PUBLIC_RPC[8453].read.map((u) => new URL(u).href), [first, second, third] = urls;
  const balance = () => getPublicClient(8453).getBalance({ address: "0x0000000000000000000000000000000000000001" });
  for (const u of [first, second, third]) serves[u] = 8453;
  try {
    // the clock of this PC is two minutes fast, and one endpoint goes along with it: all others looked two minutes late
    for (const u of [first, second]) age[u] = 120;
    assert.equal(await balance(), 9453n);
    assert.deepEqual(asked, [first + " eth_getBalance"], "the first one is asked, and its answer is taken");
    // two that stand still are not used as long as two others are newer
    t.mock.timers.tick(61_000);
    serves[urls[3]] = 8453;
    age[first] = age[second] = 3600;
    age[third] = age[urls[3]] = 2;
    asked.length = 0;
    assert.equal(await balance(), 9453n);
    assert.ok(asked.includes(third + " eth_getBalance"), asked.join("\n"));
  } finally {
    for (const u of urls) delete age[u], delete serves[u];
  }
});

test("an answer with nothing in it is no answer: the next endpoint is asked, and when all do so it is an error", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60 * 60_000 });
  const [first, second] = PUBLIC_RPC[8453].read.map((u) => new URL(u).href);
  for (const u of [first, second]) serves[u] = 8453;
  const call = () => getPublicClient(8453).request({ method: "eth_call", params: [{ to: "0x0000000000000000000000000000000000000001", data: "0x" }, "latest"] });
  const nothing: Array<NonNullable<(typeof odd)[string]>> = [
    () => "",
    () => ({}),
    () => ({ result: null }),
    () => ({ result: "0x" }),
    (method) => ({ result: method === "eth_getCode" ? "0x6001" : "0x" }), // it shows what stands there and still gets nothing from it
    (_, asksMulticall3) => (asksMulticall3 ? { error: { code: -32005, message: "rate limit exceeded" } } : { result: "0x" }),
  ];
  for (const says of nothing) {
    odd[first] = says;
    odd[second] = undefined;
    assert.equal(await call(), "0x24ed");
    t.mock.timers.tick(61_000);
    odd[second] = says;
    await assert.rejects(call());
    t.mock.timers.tick(61_000);
  }
  // but an address without a contract says "0x" on a good endpoint too, and a transaction may not be there yet
  odd[first] = (method, asksMulticall3) => ({ result: method !== "eth_call" ? null : asksMulticall3 ? "0x" + "2105".padStart(64, "0") : "0x" });
  assert.equal(await call(), "0x");
  assert.equal(await getPublicClient(8453).request({ method: "eth_getTransactionReceipt", params: ["0x01"] }), null);
  for (const u of [first, second]) delete odd[u], delete serves[u];
});
