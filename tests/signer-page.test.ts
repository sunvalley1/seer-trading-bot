/** The signing page: a browser can open it wherever it is, and what the wallet answers there is written down for what it is. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, beforeEach } from "node:test";
import vm from "node:vm";
import { HOUR, sleeper } from "./asleep.js";
import { node } from "./fake-node.js";
import { FakeChain, type FakeTx } from "./fake-mempool.js";
import type { Address, Hex } from "viem";
import { browsersOpen } from "../src/ports.js";
import { openSteps, readRun } from "../src/steps.js";
import { openAnywhere } from "./any-port.js";
import { addr } from "./fake-rpc.js";

for (const name of Object.keys(process.env)) if (name.startsWith("RPC_URL")) delete process.env[name];
const dir = mkdtempSync(path.join(os.tmpdir(), "seer-signer-"));
Object.assign(process.env, { SEER_BOT_HOME: dir, SIGNER_FILE: path.join(dir, "signer.json"), SIGNER_PORT: "6664", BRIDGE_NO_BROWSER: "1" });
const { answerOf, attachToSigner, signerPorts, startMetaMaskBridge, startSignerService } = await import("../src/metamask-bridge.js");

/** A request to this PC; the test's own node answers everything else. */
const ask = (url: string, body?: unknown) => new Promise<string>((done, fail) => {
  const r = http.request(url, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json" }, agent: false }, async (res) => {
    let text = "";
    for await (const part of res) text += part;
    done(text);
  });
  r.once("error", fail).end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
});
const pretended = globalThis.fetch;
/** so many of the next questions to this PC find no connection */
let broken = 0;
globalThis.fetch = async (input, init) => {
  if (new URL(String(input)).hostname !== "127.0.0.1") return pretended(input, init);
  if (broken > 0 && broken--) throw new TypeError("fetch failed");
  return new Response(await ask(String(input), init?.body ?? undefined));
};

const [WALLET, ROUTER, TOKEN] = [addr(0xa1), addr(0xb2), addr(0xc3)];
/** Something that the bot does send, wherever it goes: resolve(). A page that is asked over HTTP takes nothing else (only-ours.ts). */
const REAL: Hex = "0x2810e1d6";
let chain: FakeChain, file = "", nth = 0;
beforeEach(() => {
  node.reset();
  chain = new FakeChain().serve();
  node.methods.eth_chainId = () => "0xa";
  file = path.join(dir, ++nth + ".jsonl");
  writeFileSync(file, "");
  process.env.SEER_STEPS = file;
  openSteps("trade");
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("the list of ports that no browser opens is the one that Node's own web client goes by, and none of them is ever chosen", () => {
  // a client that never gets as far as a connection: what is refused before that is refused for its port
  const r = spawnSync(process.execPath, ["-e", `
    const never = { dispatch() { throw new Error("it would have connected"); } }, bad = [];
    (async () => {
      for (let p = 1024; p <= 65535; p++) await fetch("http://127.0.0.1:" + p, { dispatcher: never }).catch((e) => { if (/bad port/.test(e.cause?.message ?? e.message)) bad.push(p); });
      console.log(JSON.stringify(bad));
    })()`], { encoding: "utf8", windowsHide: true, timeout: 300_000 });
  const bad = JSON.parse(r.stdout) as number[];
  assert.ok(bad.length > 10, r.stdout + r.stderr);
  assert.deepEqual(Array.from({ length: 65536 - 1024 }, (_, i) => 1024 + i).filter((p) => !browsersOpen(p)), bad);
  assert.deepEqual([80, 0, 65536, 8571.5, NaN].map(browsersOpen), [false, false, false, false, false]);
  for (const usual of [8571, 6660, 6664, 10070, 65530]) {
    const ports = signerPorts(usual);
    assert.ok(ports.length > 20 && ports.every(browsersOpen), usual + ": " + ports);
    assert.equal(ports[0], usual);
  }
});

test("a server that a test makes up does not stay at a port of which Node's web client asks nothing, when the PC gives it such a one", async () => {
  const given = [6000, 10080, 49201], closed: number[] = [];
  let port = 0;
  const server = Object.assign(new EventEmitter(), {
    listen: (_: number, __: string, ready: () => void) => ((port = given.shift()!), setImmediate(ready)),
    address: () => ({ port }),
    close: (done: () => void) => (closed.push(port), setImmediate(done)),
  });
  assert.deepEqual([await openAnywhere(server as unknown as http.Server), closed, server.listenerCount("error")], [49201, [6000, 10080], 0]);
});

test("with its usual port taken the page opens at another one that browsers open; a port that they refuse is not taken when somebody asks for it", async () => {
  const other = http.createServer();
  await new Promise<void>((done) => other.once("error", () => done()).listen(6664, "127.0.0.1", done));
  const bridge = await startMetaMaskBridge(10, "https://unused.example/");
  try {
    const port = Number(new URL(bridge.url).port);
    assert.ok(port !== 6664 && browsersOpen(port), String(port));
    assert.match(await ask(bridge.url), /<title>Seer trading bot<\/title>/);
  } finally {
    bridge.close();
    other.close();
  }
  await assert.rejects(startSignerService(10, "https://unused.example/", { port: 6666, openBrowser: false }), /^Error: No browser opens a page at port 6666\. Choose another one, 6664 for example\.$/);
});

const until = async (is: () => unknown, what: string) => {
  for (let i = 0; !(await is()); i++) {
    if (i > 600) assert.fail(what);
    await new Promise((r) => setTimeout(r, 50));
  }
};
/**
 * The page's own script, in as much of a browser as it needs. `storage` is what a tab keeps when it is reloaded, and `sends` what the
 * wallet does when it is asked to send something, `more` what else it can. `at` finds what is on the page, and with `choose` the person
 * takes another account in the wallet.
 */
async function tab(url: string, storage: Map<string, string>, sends: () => Hex | Promise<Hex>, lost: (path: string) => boolean = () => false, more: Record<string, (params: any[]) => unknown> = {}) {
  const element = (hidden = false) => ({ className: "", innerHTML: "", textContent: "", hidden, onclick: () => {}, prepend() {}, querySelectorAll: () => [] });
  const html = await ask(url), elements = new Map([...html.matchAll(/ id="(\w+)"( hidden)?/g)].map(([, id, hidden]) => [id, element(!!hidden)]));
  const at = (id: string) => elements.get(id);
  const keep = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) };
  const wallet: Record<string, (params: any[]) => unknown> = { eth_chainId: () => "0xa", eth_accounts: () => [WALLET], eth_sendTransaction: sends, ...more };
  const chosen: Array<(accounts: Address[]) => unknown> = [];
  const timers: NodeJS.Timeout[] = [], timed = (set: typeof setTimeout) => (work: () => void, ms: number) => (timers.push(set(work, ms) as NodeJS.Timeout), timers.at(-1));
  let closed = false;
  vm.runInNewContext(/<script>([^]*)<\/script>/.exec(html)![1], {
    window: { ethereum: { isMetaMask: true, request: async ({ method, params }: { method: string; params: any[] }) => wallet[method]?.(params), on: (_: string, heard: (accounts: Address[]) => unknown) => chosen.push(heard) }, addEventListener() {}, dispatchEvent() {}, focus() {} },
    document: { title: "", visibilityState: "visible", getElementById: at, createElement: () => element(), addEventListener() {} },
    location: { href: url, reload() {} }, sessionStorage: keep, localStorage: keep, URL, Event, crypto, clearTimeout, clearInterval,
    setTimeout: timed(((work: () => void, ms: number) => setTimeout(work, ms === 2_000 ? 0 : ms)) as typeof setTimeout), setInterval: timed(setInterval as never),
    fetch: (path: string, init?: RequestInit) => (closed ? new Promise(() => {}) : lost(path) ? Promise.reject(new TypeError("Failed to fetch")) : fetch(new URL(path, url), init)),
  });
  return { at, choose: (account: Address) => Promise.all(chosen.map((heard) => heard([account]))), close: () => ((closed = true), timers.forEach((t) => clearInterval(t))) };
}

test("what the wallet has answered gets through to the command, also when the first connection fails", { timeout: 300_000 }, async () => {
  const bridge = await startMetaMaskBridge(10, "https://unused.example/"), hash = ("0x" + "ef".repeat(32)) as Hex;
  let asked = 0, fails = 0, says: () => Hex = () => hash;
  const page = await tab(bridge.url, new Map(), () => (asked++, says()), (path) => path.startsWith("/api/result") && fails-- > 0);
  const send = () => bridge.provider.request({ method: "eth_sendTransaction", params: [{ to: ROUTER }] } as never) as Promise<Hex>;
  try {
    fails = 1;
    assert.equal(await send(), hash, "it was sent, whatever became of the first try to say so");
    fails = 2;
    says = () => { throw Object.assign(new Error("User rejected the request."), { code: 4001 }); }; // prettier-ignore
    const no = await send().then(() => assert.fail("it was refused"), (e) => answerOf(e, "sell No"));
    assert.deepEqual([no.sent, asked], [false, 2], no.text);
  } finally {
    page.close();
    bridge.close();
  }
});

test("MetaMask takes nothing from a page for a minute after three times no: the page says that and asks again now and then, and does not ask for a password", { timeout: 300_000 }, async () => {
  const bridge = await startMetaMaskBridge(10, "https://unused.example/"), hash = ("0x" + "ef".repeat(32)) as Hex, said = new Set<string>();
  let asked = 0, over = 0;
  // word for word and number for number what it answers then, to a request for a transaction and to one for another network
  const filter = () => { asked++; if (Date.now() < over) throw Object.assign(new Error("Request blocked due to spam filter."), { code: 4100 }); }; // prettier-ignore
  const page = await tab(bridge.url, new Map(), () => (filter(), hash), undefined, { wallet_switchEthereumChain: filter });
  const watch = setInterval(() => said.add(page.at("status")!.innerHTML), 10);
  try {
    await until(() => /^Connected /.test(page.at("status")!.innerHTML), "it did not connect");
    [asked, over] = [0, Date.now() + 3_000];
    assert.equal(await bridge.provider.request({ method: "eth_sendTransaction", params: [{ to: ROUTER }] } as never), hash);
    assert.ok(asked <= 4, "asked " + asked + " times within a few seconds");
    assert.ok([...said].some((s) => /^<span class="wait">MetaMask takes no request from this page for a minute, because you said no several times\.<\/span> It is asked again by itself: /.test(s)), [...said].join("\n"));
    assert.ok(![...said].some((s) => /is locked/.test(s)), [...said].join("\n"));
  } finally {
    clearInterval(watch);
    page.close();
    bridge.close();
  }
});

test("a page that is reloaded while the wallet asks does not put the same request to it again before the person has looked", { timeout: 300_000 }, async () => {
  const bridge = await startMetaMaskBridge(10, "https://unused.example/"), storage = new Map<string, string>();
  const hash = ("0x" + "cd".repeat(32)) as Hex, never = new Promise<Hex>(() => {}); // its window is open, and nobody answers
  let asked = 0, answer: Hex | Promise<Hex> = never;
  const open = () => tab(bridge.url, storage, () => (asked++, answer)), send = () => bridge.provider.request({ method: "eth_sendTransaction", params: [{ to: ROUTER }] } as never) as Promise<Hex>;
  let page = await open();
  const reload = async () => {
    const before = asked;
    page.close();
    page = await open();
    await until(() => asked > before || page.at("twice")?.hidden === false, "nothing happened after the reload");
    assert.equal(asked, before, "the wallet still shows the first one: whoever confirms both pays twice");
    assert.match(page.at("status")!.innerHTML, /^<b>Look in MetaMask before this goes on:<\/b> it was asked for this already, and then this page was reloaded or closed\./);
  };
  try {
    const first = send();
    await until(() => asked === 1, "the wallet was not asked");
    await reload();
    answer = hash;
    page.at("again")!.onclick();
    assert.equal(await first, hash);
    assert.deepEqual([asked, page.at("twice")!.hidden], [2, true]);

    answer = never;
    const second = send().then(() => assert.fail("nobody knows its hash"), (e) => answerOf(e, "sell No"));
    await until(() => asked === 3, "the wallet was not asked for the next one");
    await reload();
    page.at("sent")!.onclick();
    assert.deepEqual(await second, { sent: undefined, text: 'Your wallet did not say whether it has sent "sell No": you confirmed it before the signing page was reloaded, so its answer did not arrive. Look there under Activity before you go on.' });

    answer = hash;
    assert.equal(await send(), hash, "and the one after that is asked for at once");
    assert.equal(asked, 4);
  } finally {
    page.close();
    bridge.close();
  }
});

test("after the PC has slept, a request is still there for the command that waits for it, and no other page puts it to the wallet", async (t) => {
  const sleep = sleeper(t), service = await startSignerService(10, "https://unused.example/", { openBrowser: false }), hash = ("0x" + "ef".repeat(32)) as Hex;
  try {
    const { origin, search } = new URL(service.url), put = async (what: string, body: object) => JSON.parse(await ask(origin + "/api/" + what + search, body));
    const pending = async (page: string) => JSON.parse(await ask(origin + "/api/state" + search + "&page=" + page)).pending;
    await put("connected", { account: WALLET, atomic: false });
    const bridge = (await attachToSigner(10, "https://unused.example/"))!, sent = bridge.provider.request({ method: "eth_sendTransaction", params: [{ to: ROUTER, data: REAL }] } as never);
    sent.catch(() => {});
    await put("hello", { page: "one", status: "", hasWallet: true });
    await until(() => pending("one"), "nothing was asked for");
    const { id } = await pending("one");
    const may = async (body: object) => (await put("asked", { id, page: "one", ...body })).wanted;
    assert.deepEqual([await may({ page: "two" }), await may({ id: "another" }), await may({}), await may({}), await may({ again: true })], [false, false, true, false, true], "a tab that was duplicated goes by the same name");
    sleep(HOUR);
    broken = 3; // for the command, whose connections are over when the PC wakes
    assert.equal(await pending("two"), null, "put to the wallet by two pages it could be paid twice");
    assert.deepEqual([(await pending("one"))?.id, (await pending("one"))?.asked], [id, true]);
    await until(() => !broken, "the command does not ask any more");
    await put("result", { id, hash });
    assert.equal(await sent, hash);
    const next = bridge.provider.request({ method: "eth_sendTransaction", params: [{ to: ROUTER, data: REAL }] } as never);
    await until(() => pending("one"), "nothing was asked for");
    broken = Infinity;
    await assert.rejects(next, /^Error: the signer page stopped while waiting for ".+" \(fetch failed\); start it again with npm run signer$/);
  } finally {
    broken = 0;
    service.close();
  }
});

type Says = { hash?: Hex; hashes?: Hex[]; error?: string; code?: number };
/** The page in a browser, with a wallet that answers each question in its turn. Returns what it was asked. */
async function page(url: string, ...says: Says[]): Promise<Array<{ kind: string; label: string; calls?: unknown[] }>> {
  const { origin, search } = new URL(url), asked = [];
  await ask(origin + "/api/connected" + search, { account: WALLET, atomic: true });
  for (const answer of says) {
    const { pending } = JSON.parse(await ask(origin + "/api/wait" + search + "&page=one"));
    asked.push(pending);
    await ask(origin + "/api/result" + search, { id: pending.id, ...answer });
  }
  return asked;
}
const calls = [["approve sDAI", TOKEN, REAL], ["split 3", ROUTER, REAL], ["sell No", ROUTER, REAL]].map(([label, to, data]) => ({ label, to: to as Address, data: data as Hex, value: 0n }));
const sent = (nonce: number, to: Address): FakeTx => {
  const t = chain.other(WALLET, nonce, to);
  chain.mine(t);
  return t;
};
/** what was written down of a question for all of the calls that the wallet has answered so */
async function batch(says: Says): Promise<{ said: string; steps: Array<[string, number, string | undefined]>; went?: Hex[] }> {
  const bridge = await startMetaMaskBridge(10, "https://unused.example/");
  try {
    const asked = page(bridge.url, says);
    let went: Hex[] | undefined;
    const said = await bridge.sendCalls(calls, "3 calls").then((h) => h.join(), (e: Error & { hashes?: Hex[] }) => ((went = e.hashes), e.message));
    const [q] = await asked;
    assert.deepEqual([q.kind, q.label, q.calls?.length], ["batch", "3 calls", 3]);
    return { said, steps: readRun(file)!.steps.map((s) => [s.label, s.hashes.length, s.is]), ...(went ? { went } : {}) };
  } finally {
    bridge.close();
  }
}

test("several calls that a wallet makes one transaction of are one step", async () => {
  const one = sent(7, WALLET);
  assert.deepEqual(await batch({ hashes: [one.hash] }), { said: one.hash, steps: [["3 calls", 1, undefined]] });
  assert.equal(readRun(file)!.steps[0].next, 8, "the number that was the next one when the wallet was asked: from there on it is looked for");
  const named = await batch({ hashes: [one.hash, one.hash, one.hash] });
  assert.deepEqual([named.said, named.steps.slice(1)], [one.hash, [["3 calls", 1, undefined]]], "named once for each call it is still one, and what it has moved counts once");
});

test("a wallet that sends them one by one has a step for each, and when it has stopped among them nothing goes on", async () => {
  const each = [sent(7, TOKEN), sent(8, ROUTER), sent(9, ROUTER)].map((t) => t.hash);
  assert.deepEqual(await batch({ hashes: each }), { said: each.join(), steps: [["3 calls", 0, "not sent"], ["approve sDAI", 1, undefined], ["split 3", 1, undefined], ["sell No", 1, undefined]] });
  const half = await batch({ hashes: each.slice(0, 2) });
  assert.equal(half.said, 'Your wallet has sent 2 of the 3 transactions of "3 calls", up to "split 3", and not the others.');
  assert.deepEqual(half.steps.slice(4), [["3 calls", 0, "not sent"], ["approve sDAI", 1, undefined], ["split 3", 1, undefined]]);
  assert.deepEqual(half.went, each.slice(0, 2), "whoever has asked gets them, and counts what they have moved");
  const first = await batch({ hashes: each.slice(0, 1) });
  assert.match(first.said, /^Your wallet has sent 1 of the 3 transactions/, "one transaction that is not the wallet's own to itself is the first call alone");
});

test("a wallet that sends them one by one and is still at it after a quarter of an hour: what it has sent so far is not taken for all that it will send", { timeout: 300_000 }, async () => {
  const bridge = await startMetaMaskBridge(10, "https://unused.example/"), receipts = [sent(7, TOKEN), sent(8, ROUTER)].map((t) => ({ transactionHash: t.hash, status: "0x1" }));
  let status = 100;
  const page = await tab(bridge.url, new Map(), () => assert.fail("all of them are asked for at once"), undefined, { wallet_getCapabilities: () => ({ "0xa": {} }), wallet_sendCalls: () => ({ id: "0x1" }), wallet_getCallsStatus: () => ({ status, receipts }) });
  const said = () => bridge.sendCalls(calls, "3 calls").then(() => "all", (e: Error) => e.message), steps = () => readRun(file)!.steps.map((s) => [s.label, s.hashes.length, s.is]);
  try {
    assert.match(await said(), /^Your wallet did not say whether it has sent "3 calls": after a quarter of an hour it has sent 2 of its 3 transactions, and it is still at it\. Look there under Activity before you go on\.$/);
    assert.deepEqual(steps(), [["3 calls", 0, undefined]], "the third may be on its way: what became of it is asked of the chain");
    status = 600;
    assert.match(await said(), /^Your wallet has sent 2 of the 3 transactions of "3 calls", up to "split 3", and not the others\.$/, "it has said that this is all");
  } finally {
    page.close();
    bridge.close();
  }
});

test("the person takes another account in the wallet in the middle of a trade: the rest of it is still asked of the one that the trade is for, and the page says so", { timeout: 300_000 }, async () => {
  const one = sent(7, WALLET), service = await startSignerService(10, "https://unused.example/", { openBrowser: false }), seen: Array<[Address, string]> = [];
  // a page for one command alone, and that of npm run signer
  for (const open of [() => startMetaMaskBridge(10, "https://unused.example/", { port: signerPorts(8571)[0] }), async () => (await attachToSigner(10, "https://unused.example/"))!]) {
    const bridge = await open();
    const page = await tab(bridge.url, new Map(), () => assert.fail("all of them are asked for at once"), undefined, {
      wallet_getCapabilities: () => ({ "0xa": { atomic: { status: "supported" } } }),
      wallet_sendCalls: ([asked]) => (seen.push([asked.from, page.at("status")!.innerHTML]), { id: "0x1" }),
      wallet_getCallsStatus: () => ({ status: 200, receipts: [{ transactionHash: one.hash, status: "0x1" }] }),
    });
    try {
      assert.equal(await bridge.account, WALLET);
      await page.choose(addr(0xd4));
      assert.deepEqual(await bridge.sendCalls(calls, "3 calls"), [one.hash]);
    } finally {
      page.close();
      bridge.close();
    }
  }
  service.close();
  assert.deepEqual(seen.map(([from]) => from), [WALLET, WALLET]);
  for (const [, status] of seen) assert.match(status, new RegExp("This is for " + WALLET + "\\."));
});

test("a program that has read how to reach the signing page cannot have it ask the wallet for anything but what the bot makes itself, whatever it calls it", { timeout: 300_000 }, async () => {
  const service = await startSignerService(10, "https://unused.example/", { openBrowser: false }), { origin, search } = new URL(service.url), stranger = addr(0xbad);
  try {
    await ask(origin + "/api/connected" + search, { account: WALLET, atomic: true });
    const bridge = (await attachToSigner(10, "https://unused.example/"))!;
    const pending = async () => JSON.parse(await ask(origin + "/api/state" + search + "&page=one")).pending;
    /** what the one who asks hears, unless the wallet gets to see it first */
    const answer = (asked: Promise<unknown>) => Promise.race([asked.then(() => "it was sent", (e: Error) => answerOf(e, "sell No")), until(pending, "nothing happened").then(() => "the wallet was asked for it")]);
    const transfer = ("0xa9059cbb" + stranger.slice(2).padStart(64, "0") + "f".repeat(64)) as Hex;
    const one = (tx: object) => bridge.provider.request({ method: "eth_sendTransaction", params: [{ from: WALLET, ...tx }] } as never);
    assert.deepEqual(await answer(one({ to: stranger, value: "0x4563918244f40000" })), { sent: false, text: 'Your wallet has not sent "sell No": This bot does not make that transaction: it pays ' + stranger + " in the chain's own coin." });
    assert.deepEqual(await answer(one({ to: TOKEN, data: transfer })), { sent: false, text: 'Your wallet has not sent "sell No": This bot does not make that transaction: it goes to ' + TOKEN + ", where the bot has nothing to do." });
    assert.equal(await answer(bridge.sendCalls([...calls, { label: "split 3", to: TOKEN, data: transfer, value: 0n }], "4 calls").catch((e) => Promise.reject(new Error(e.message)))).then((a) => /the bot has nothing to do/.test(JSON.stringify(a))), true);
    assert.equal(readRun(file)!.steps.at(-1)!.is, "declined", "surely not sent, so nobody is asked to look in the wallet");
    assert.equal(await pending(), null);
    const good = one({ to: ROUTER, data: REAL });
    await until(pending, "the bot's own is not asked for any more");
    await ask(origin + "/api/result" + search, { id: (await pending()).id, hash: "0x" + "ab".repeat(32) });
    assert.equal(await good, "0x" + "ab".repeat(32));
  } finally {
    service.close();
  }
});

test("nothing is put in front of the wallet while no endpoint says which of its numbers is free", async () => {
  node.methods.eth_getTransactionCount = () => { throw new Error("no answer"); }; // prettier-ignore
  const bridge = await startMetaMaskBridge(10, "https://unused.example/");
  try {
    const { origin, search } = new URL(bridge.url);
    await ask(origin + "/api/connected" + search, { account: WALLET, atomic: true });
    await assert.rejects(bridge.sendCalls(calls, "3 calls"), /^Error: "3 calls" was not sent, because no endpoint says how many transactions this wallet has sent\. Try again in a few minutes\.$/);
    assert.equal(JSON.parse(await ask(origin + "/api/info" + search)).queued, 0);
    assert.deepEqual(readRun(file)!.steps, []);
  } finally {
    bridge.close();
  }
});

test("a no in the wallet is a no, and an answer that says nothing leaves the step open", async () => {
  assert.deepEqual(await batch({ error: "User rejected the request.", code: 4001 }), { said: 'You said no to "3 calls" in your wallet, so it was not sent.', steps: [["3 calls", 0, "declined"]] });
  const odd = await batch({ error: "the wallet has not sent it within a quarter of an hour, or does not say so" });
  assert.match(odd.said, /^Your wallet did not say whether it has sent "3 calls": .* Look there under Activity before you go on\.$/);
  assert.deepEqual(odd.steps[1], ["3 calls", 0, undefined]);
});

test("the wallet's own number for a no reaches a command whose page is that of npm run signer, in whatever language the no is", async () => {
  const service = await startSignerService(10, "https://unused.example/", { openBrowser: false });
  try {
    const connected = page(service.url, { error: "Abgelehnt.", code: 4001 }, { error: "Abgelehnt." }, { hash: ("0x" + "ab".repeat(32)) as Hex });
    const bridge = (await attachToSigner(10, "https://unused.example/"))!;
    const send = () => bridge.provider.request({ method: "eth_sendTransaction", params: [{ to: ROUTER, data: REAL }] } as never);
    const why = async () => answerOf(await send().then(() => assert.fail("it was sent"), (e) => e), "sell No");
    assert.deepEqual(await why(), { sent: false, text: 'You said no to "sell No" in your wallet, so it was not sent.' });
    assert.equal((await why()).sent, undefined, "without the number nobody knows what that means");
    assert.equal(await send(), "0x" + "ab".repeat(32));
    await connected;
  } finally {
    service.close();
  }
});
