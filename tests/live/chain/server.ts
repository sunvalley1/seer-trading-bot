/**
 * The four chains behind one address on this PC, with one clock, the faults a test orders, and the answers of Seer's website
 * and index that would be wrong for a wallet that exists only here.
 *
 *   const net = await startTestNet();
 *   const bot = await net.bot({ chain: 100, cash: "50", gas: "1" });     // bot.ts: a copy of the code with a wallet of its own
 *   const { status, out } = await bot.run("trade", [market, "--chain", "100", ..., "--yes"]);
 *   await net.settle(100, market, "0");
 *   console.log(await net.show());
 *   await net.stop();
 */
import { rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeFunctionData, decodeFunctionResult, encodeFunctionData, formatUnits, getAddress, keccak256, numberToHex as hex, parseAbi, parseAbiItem, parseUnits, toFunctionSelector, zeroAddress, type AbiFunction, type AbiParameter, type Address, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { makeBot, type Bot, type BotOptions } from "./bot.js";
import { TestChain, type Changes, type Tx } from "./chain.js";
import { chainOf, CHAIN_IDS, keys, mustStay, ownsNothing, PLACES, RpcError, type ChainId } from "./endpoints.js";
import { giveFrom, giveOutcomes, makeMoney, purse, settle, token, type Settling } from "./markets.js";

/**
 * What can go wrong on the way to a real chain. The first group is about one transaction: the `tx`-th from now, or the next.
 *  stuck       is taken, and never mined; a new one with the same nonce and a tenth more fee can replace it
 *  late        is mined `seconds` after it was sent
 *  no-receipt  is mined, but no endpoint shows it, for `seconds` or for good
 *  revert      is mined and fails, although every simulation went through
 *  lost        is taken, and the answers to its sender get lost on the way: every connection breaks, or only the first `times`
 *  known       is taken by the first endpoint, and all others answer "already known"
 *  kill        is taken, and the process that sent it ends at that moment, without any clean-up
 *  kill-all    the same, and with it the programs that wait for that process: as if the power went
 * The second is about endpoints: those with `host` in their name, or all. It lasts until `calm`, or for `times` requests.
 *  refuse      answers "rate limit exceeded", to everything or only to `method`
 *  lag         answers as it would have `seconds` ago: it has not heard of anything newer
 */
export interface Fault {
  kind: "stuck" | "late" | "no-receipt" | "revert" | "lost" | "known" | "kill" | "kill-all" | "refuse" | "lag";
  tx?: number;
  seconds?: number;
  host?: string;
  method?: string;
  times?: number;
}
const ABOUT_TX = ["stuck", "late", "no-receipt", "revert", "lost", "known", "kill", "kill-all"];
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export type TestNet = Awaited<ReturnType<typeof startTestNet>>;

/** Starts a server on this PC only, and says its address. fetch refuses some ports, such as 6000 and 10080, but Windows may hand them out: then it takes another. */
export async function listen(server: http.Server, host = "127.0.0.1", port = 0, tries = 5): Promise<string> {
  await new Promise<void>((ready, fail) => server.once("error", fail).listen(port, host, ready));
  const url = "http://" + host + ":" + (server.address() as AddressInfo).port;
  const why = await fetch(url, { headers: { connection: "close" } }).then(() => "", (e) => String(e.cause?.message ?? e.message));
  if (!why) return url;
  await new Promise((r) => server.close(r));
  if (port || tries < 2) throw new Error("fetch does not reach " + url + ": " + why + ".");
  return listen(server, host, 0, tries - 1);
}

/** `at`: the block of each chain to go on from; without it a chain starts from the newest one when it is first asked something. */
export async function startTestNet(options: { at?: Partial<Record<ChainId, bigint>>; port?: number } = {}) {
  let ahead = 0;
  const now = () => Date.now() / 1000 + ahead;
  const wallets = new Map<string, number>();
  const chains = new Map<ChainId, Promise<TestChain>>();
  const faults: Array<Fault & { left: number }> = [];
  const settled = new Map<string, number[]>();
  const held = new Map<string, Set<string>>();
  const askedHosts = new Set<string>();
  const bots: Bot[] = [];
  /** the chain that is meant when a command names none: the one of the first bot */
  let home: ChainId = 100;

  async function begin(id: ChainId): Promise<TestChain> {
    const at = options.at?.[id];
    const chain = await TestChain.start(id, now, wallets, at);
    if (at !== undefined && now() - chain.fork.time > 60) ahead = chain.fork.time - Date.now() / 1000; // an old block: the clock starts there
    return chain;
  }
  function chain(id: ChainId): Promise<TestChain> {
    if (!CHAIN_IDS.includes(id)) throw new Error("The test chain has Ethereum (1), Optimism (10), Gnosis (100) and Base (8453), not chain " + id + ".");
    let c = chains.get(id);
    if (!c) {
      chains.set(id, (c = begin(id)));
      c.catch(() => chains.delete(id));
    }
    return c;
  }

  /** A key that a test brings along may only be that of a wallet of this test, or of one that owns nothing. */
  async function checkKeys(settings: string[]): Promise<void> {
    for (const x of settings) {
      const key = /^\s*(?:0x)?([0-9a-f]{64})\s*$/i.exec(x)?.[1].toLowerCase();
      if (!key || keys.has(key) || !BigInt("0x" + key)) continue;
      await ownsNothing(privateKeyToAddress(`0x${key}`));
      keys.add(key); // it is watched like the others from now on
    }
  }

  // ---- what a tester does -----------------------------------------------------------------------------------------------------------

  /** Lets a wallet take part and gives it money. It must own nothing on any real chain: that is asked first, every time a new one comes. */
  async function fund(id: ChainId, wallet: Address, money: { cash?: string; gas?: string; token?: Address; from?: Address } = {}): Promise<void> {
    if (!wallets.has(wallet.toLowerCase())) {
      await ownsNothing(wallet);
      wallets.set(wallet.toLowerCase(), 0);
    }
    const c = await chain(id);
    const what = money.token ?? PLACES[id].cash;
    const coins: Changes = money.gas ? { [wallet]: { balance: hex((await c.balance(wallet)) + parseUnits(money.gas, 18)) } } : {};
    const made = money.cash && !money.from ? await makeMoney(c, what, wallet, parseUnits(money.cash, (await token(c, what)).decimals)) : {};
    // in a block of its own, with a call that does nothing: an endpoint that is behind later on must know since when it is there
    if (money.gas || money.cash) await c.happen([{ from: wallet, to: wallet }], { ...coins, ...made });
    if (money.cash && money.from) await giveFrom(c, money.from, what, wallet, money.cash);
    if (money.cash) remember(id, wallet, what);
  }
  /** Outcome tokens of a market, really minted: positions counted from 0 (the last is Invalid), or "all". */
  async function give(id: ChainId, wallet: Address, market: Address, outcomes: number[] | "all", amount: string, cash?: Address): Promise<void> {
    if (!wallets.has(wallet.toLowerCase())) await fund(id, wallet);
    for (const t of await giveOutcomes(await chain(id), wallet, market, outcomes, amount, cash)) remember(id, wallet, t);
  }
  /** Answers and settles a market; markets.ts says how an answer is written. Returns what each outcome pays. */
  async function settleMarket(id: ChainId, market: Address, answer: string, how: Settling = {}): Promise<number[]> {
    return settle(await chain(id), market, answer, how, jump, (one, pays) => settled.set(id + one.toLowerCase(), pays));
  }
  function jump(seconds: number): void {
    if (!(seconds > 0)) throw new Error("Time only goes forward.");
    ahead += seconds;
  }
  function fault(f: Fault): void {
    if (![...ABOUT_TX, "refuse", "lag"].includes(f.kind)) throw new Error('There is no fault "' + f.kind + '".');
    if ((f.kind === "late" || f.kind === "lag") && !f.seconds) throw new Error("Say for how many seconds.");
    faults.push({ ...f, left: ABOUT_TX.includes(f.kind) ? (f.tx ?? 1) : (f.times ?? Infinity) });
  }
  /** No more faults: what was stuck or late is mined, what was hidden is shown. */
  async function calm(): Promise<void> {
    faults.length = 0;
    for (const c of await Promise.all(chains.values())) {
      for (const t of c.txs) t.stuck = t.due = t.hiddenUntil = t.lose = undefined;
      await c.mineWaiting();
    }
  }
  /** What one gas costs from now on, in gwei: a busy chain. A transaction that offers less waits. */
  async function gasPrice(id: ChainId, gwei: string): Promise<void> {
    (await chain(id)).baseFee = parseUnits(gwei, 9);
  }
  /** A call as anybody, without a signature: `as(100, holder, token, "transfer(address,uint256)", [to, "1000000"])`. Says what it did to whom. */
  async function as(id: ChainId, from: Address, to: Address, signature: string, args: string[] = [], coin = "0"): Promise<string> {
    const c = await chain(id);
    const f = parseAbiItem("function " + signature) as AbiFunction;
    if ((await c.handle("eth_getCode", [to, "latest"])) === "0x") throw new Error(PLACES[id].name + " has no contract at " + to + ".");
    const [r] = await c.happen([{ from, to, value: parseUnits(coin, 18), data: encodeFunctionData({ abi: [f], functionName: f.name, args: f.inputs.map((p, i) => fromText(p, args[i])) }) }]);
    const moved = r.logs.filter((l) => l.topics[0] === TRANSFER && l.topics.length === 3);
    return Number(r.gasUsed) + " gas" + (await Promise.all(moved.map(async (l) => { const { symbol, decimals } = await token(c, l.address); return "\n  " + trim(formatUnits(BigInt(l.data), decimals)) + " " + symbol + " from 0x" + l.topics[1].slice(26) + " to 0x" + l.topics[2].slice(26); }))).join("");
  }
  /** What a contract answers here: `read(100, token, "balanceOf(address) returns (uint256)", [wallet])`. */
  async function read(id: ChainId, to: Address, signature: string, args: string[] = []): Promise<unknown> {
    const f = parseAbiItem("function " + signature.replace(/\) *(view *)?returns/, ") view returns")) as AbiFunction;
    const data = await (await chain(id)).read(to, encodeFunctionData({ abi: [f], functionName: f.name, args: f.inputs.map((p, i) => fromText(p, args[i])) }));
    if (data === "0x") throw new Error(PLACES[id].name + " has nothing at " + to + " that knows " + f.name + "().");
    return decodeFunctionResult({ abi: [f], functionName: f.name, data });
  }
  const remember = (id: ChainId, wallet: string, t: string) => {
    const key = id + wallet.toLowerCase();
    held.set(key, (held.get(key) ?? new Set()).add(t.toLowerCase()));
  };

  /** The tokens a wallet has or had here, and how many of each. */
  async function holdings(id: ChainId, wallet: Address): Promise<Array<{ token: Address; amount: bigint; symbol: string; decimals: number }>> {
    const c = await chain(id);
    const own = wallet.slice(2).toLowerCase();
    for (const t of c.txs) for (const l of t.logs ?? []) if (l.topics[0] === TRANSFER && l.topics.length === 3 && l.topics.slice(1).some((x) => x.toLowerCase().endsWith(own))) remember(id, wallet, l.address);
    const known = [...(held.get(id + wallet.toLowerCase()) ?? [])] as Address[];
    return purse(c, wallet, known);
  }

  /** Everything that was sent, in words, and what the wallets have now. */
  async function show(): Promise<string> {
    const lines: string[] = [];
    for (const id of chains.keys()) {
      const c = await chain(id);
      const { name, coin } = PLACES[id];
      const tip = c.tip();
      lines.push(name + ", from block " + c.fork.number + " on, now at block " + tip.number + ", " + new Date(tip.time * 1000).toISOString().slice(0, 19) + " UTC" + (Math.abs(ahead) > 1 ? " (this PC's clock " + (ahead > 0 ? "+" : "") + span(ahead) + ")" : ""));
      const several = new Set(c.txs.map((t) => t.from)).size > 1;
      for (const t of c.txs) lines.push("  " + String(t.n).padStart(3) + "  " + (several ? "from " + t.from.slice(0, 8) + "  " : "") + (await inWords(c, t)));
      if (!c.txs.length) lines.push("       nothing was sent");
      for (const w of wallets.keys()) {
        const has = (await holdings(id, w as Address)).filter((h) => h.amount).map((h) => trim(formatUnits(h.amount, h.decimals)) + " " + h.symbol);
        const gas = await c.balance(w as Address);
        if (gas || has.length) lines.push("  " + getAddress(w as Address) + " has " + [trim(formatUnits(gas, 18)) + " " + coin, ...has].join(", "));
      }
      for (const t of new Set(c.trouble)) lines.push("  TROUBLE with the real endpoints, not the bot's fault: " + t);
    }
    if (faults.length) lines.push("Faults waiting: " + faults.map((f) => f.kind + (ABOUT_TX.includes(f.kind) ? " at transaction " + f.left + " from now" : " " + (f.host ?? "all endpoints") + (f.method ? " " + f.method : ""))).join("; "));
    if (askedHosts.size) lines.push("Endpoints the bot asked: " + [...askedHosts].join(", "));
    return lines.join("\n") || "Nothing has happened yet.";
  }

  // ---- what a bot's process meets ----------------------------------------------------------------------------------------------------

  /** One JSON-RPC request; `then` is what happens to the connection or the process after the answer. */
  async function answer(id: ChainId, q: any, asked: string): Promise<{ reply: any; then?: "lose" | "self" | "all"; complaint?: string; status?: number }> {
    const c = await chain(id);
    let then: "lose" | "self" | "all" | undefined;
    const concerns = (f: Fault) => !ABOUT_TX.includes(f.kind) && asked.includes(f.host ?? "") && (!f.method || f.method === q.method);
    const refused = faults.find((f) => f.kind === "refuse" && f.left > 0 && concerns(f));
    if (refused) {
      refused.left--;
      return { status: 429, reply: { jsonrpc: "2.0", id: q.id, error: { code: -32005, message: "rate limit exceeded" } } };
    }
    const lag = faults.find((f) => f.kind === "lag" && f.left > 0 && concerns(f));
    if (lag) lag.left--;
    try {
      const order = (t: Tx) => {
        for (const f of faults.filter((f) => ABOUT_TX.includes(f.kind) && --f.left === 0)) {
          const until = now() + (f.seconds ?? Infinity);
          if (f.kind === "stuck") t.stuck = true;
          if (f.kind === "late") t.due = until;
          if (f.kind === "no-receipt") t.hiddenUntil = until;
          if (f.kind === "revert") t.fails = true;
          if (f.kind === "known") t.heard = true;
          if (f.kind === "lost") t.lose = f.times ?? Infinity;
          if (f.kind === "kill") then = "self";
          if (f.kind === "kill-all") then = "all";
        }
        for (let i = faults.length - 1; i >= 0; i--) if (faults[i].left <= 0) faults.splice(i, 1);
      };
      const result = q.method === "eth_sendRawTransaction" ? await c.send(q.params[0], asked, order) : await c.handle(q.method, q.params, asked, lag?.seconds);
      if (loses(c, q)) then = "lose";
      return { reply: { jsonrpc: "2.0", id: q.id, result }, then };
    } catch (e) {
      if (loses(c, q)) then = "lose";
      const known = e instanceof RpcError;
      const message = known ? e.message : "test chain: " + (e as Error).message;
      return { reply: { jsonrpc: "2.0", id: q.id, error: { code: known ? e.code : -32603, message, ...(known && e.data !== undefined ? { data: e.data } : {}) } }, then, complaint: message.startsWith("test chain:") ? message.slice(12) : undefined };
    }
  }

  /** Whether the answer to this broadcast is one that a fault takes away. */
  function loses(c: TestChain, q: any): boolean {
    const t = q.method === "eth_sendRawTransaction" ? c.txs.find((t) => t.hash === keccak256(q.params[0])) : undefined;
    return !!t?.lose && t.lose-- > 0;
  }

  /** What the public index says about a wallet of this test: it has never heard of it, so the rows are made here. */
  async function indexed(url: string, body: string): Promise<{ status: number; text: string }> {
    const wallet = [...wallets.keys()].find((w) => body.toLowerCase().includes(w));
    if (!wallet) return { status: [...settled].length && /(^|\.)seer\.pm$/.test(new URL(url).hostname) ? 206 : 204, text: "" };
    if (!/\bTokenBalance\s*\(/.test(body) || /\b(Transfer|Market|Token|Trade)\s*\(/.test(body)) {
      const message = "test chain: it can tell what a wallet of this test holds (TokenBalance), but not answer this question of the index about it";
      return { status: 200, text: JSON.stringify({ errors: [{ message }] }) };
    }
    const asked = JSON.parse(body) as { query: string; variables?: Record<string, unknown> };
    const numbers = [...asked.query.matchAll(/chainId\s*:\s*{\s*_eq\s*:\s*"?(\d+)/g)].map((m) => Number(m[1])).concat(Object.values(asked.variables ?? {}).map(Number));
    const ids = CHAIN_IDS.filter((id) => numbers.includes(id));
    const about = ids.length ? ids : [...chains.keys()];
    const later = /offset\s*:\s*[1-9]/.test(asked.query) || Number(asked.variables?.offset ?? asked.variables?.o ?? 0) > 0; // everything is on the first page
    const rows = later ? [] : (await Promise.all(about.map(async (id) => (await holdings(id, wallet as Address)).filter((h) => h.amount && h.token !== PLACES[id].cash).map((h) => ({ id: [id, h.token.toLowerCase(), wallet].join(":"), chainId: String(id), account: wallet, token: h.token.toLowerCase(), balance: String(h.amount), updatedAtBlock: "0", updatedAtTimestamp: String(Math.floor(now())), lastDailyDayStart: "0" }))))).flat();
    // how far it has read, for whoever asks that along with it
    const _meta = await Promise.all(about.map(async (id) => ({ chainId: id, progressBlock: Number((await chain(id)).tip().number), isReady: true })));
    return { status: 200, text: JSON.stringify({ data: { TokenBalance: rows.sort((a, b) => (BigInt(b.balance) > BigInt(a.balance) ? 1 : -1)), _meta } }) };
  }
  /** Seer's website does not know that a market was settled here: its answers are corrected, wherever such a market is in them. */
  function corrected(text: string): string {
    const walk = (x: any, around?: number): void => {
      if (!x || typeof x !== "object") return;
      const id = x.chainId ?? around; // the market above stands inside the one below it, without its chain
      const pays = typeof x.id === "string" && settled.get(id + x.id.toLowerCase());
      if (pays) Object.assign(x, { payoutReported: true, hasAnswers: true, payoutNumerators: pays.map((p) => String(Math.round(p * 1e6))) });
      for (const inside of Object.values(x)) walk(inside, id);
    };
    try {
      const all = JSON.parse(text);
      walk(all);
      return JSON.stringify(all);
    } catch {
      return text; // a page, not data
    }
  }

  const act = { fund, give, settle: settleMarket, jump, fault, calm, show, gasPrice, as, read, holdings: async (id: ChainId, w: Address) => (await holdings(id, w)).map((h) => ({ ...h, amount: formatUnits(h.amount, h.decimals) })) };

  /** "me" is the first bot's wallet, "me2" the second's; in a command that a bot runs, "me" is its own (bot.ts) */
  const named = (x: unknown): unknown => (Array.isArray(x) ? x.map(named) : typeof x === "string" && /^me\d*$/.test(x) ? (bots[Number(x.slice(2) || 1) - 1]?.address ?? x) : x);

  let lastQuestion = Date.now();
  const server = http.createServer(async (req, res) => {
    lastQuestion = Date.now();
    const say = (status: number, text = "", more: Record<string, string> = {}) => res.writeHead(status, { "content-type": "application/json", "x-test-ahead": String(ahead), ...more }).end(status === 204 ? undefined : text);
    try {
      const parts: Buffer[] = [];
      for await (const p of req) parts.push(p as Buffer);
      const body = Buffer.concat(parts).toString("utf8");
      const { pathname, searchParams } = new URL(req.url!, "http://127.0.0.1");
      if (pathname.startsWith("/rpc/")) {
        const asked = String(req.headers["x-asked"] ?? "a test");
        askedHosts.add(asked);
        const id = Number(pathname.slice(5)) as ChainId;
        const q = JSON.parse(body);
        const all = await Promise.all([q].flat().map((one) => answer(id, one, asked)));
        const then = all.find((a) => a.then)?.then;
        if (then === "lose") return void say(200, "", { "x-test-lost": "1" });
        const complaint = all.find((a) => a.complaint)?.complaint;
        return void say(all.find((a) => a.status)?.status ?? 200, JSON.stringify(Array.isArray(q) ? all.map((a) => a.reply) : all[0].reply), { ...(then ? { "x-test-kill": then } : {}), ...(complaint ? { "x-test-complaint": encodeURIComponent(complaint.slice(0, 600)) } : {}) });
      }
      if (pathname === "/hello") {
        await checkKeys(body.split("\n"));
        return void say(200);
      }
      if (pathname === "/chain-of") return void say(200, String(await chainOf(searchParams.get("url")!)));
      if (pathname === "/about") {
        const why = mustStay(body);
        if (why) return void say(403, why);
        const [asked, , ...rest] = body.split("\n");
        const { status, text } = await indexed(asked, rest.join("\n"));
        return void say(status, text);
      }
      if (pathname === "/correct") return void say(200, corrected(body));
      if (pathname === "/do" && req.method === "POST") {
        const { what, args } = JSON.parse(body) as { what: keyof typeof act | "stop"; args: unknown[] };
        if (args[0] === null) args[0] = home;
        if (what === "stop") {
          res.on("finish", () => void stop());
          return void say(200, "null");
        }
        if (!Object.hasOwn(act, what)) throw new Error('The test chain cannot "' + what + '".');
        return void say(200, JSON.stringify((await (act[what] as (...a: any[]) => unknown)(...args.map(named))) ?? null, plain));
      }
      if (pathname === "/bot") {
        const wanted = JSON.parse(body) as BotOptions;
        const b = await bot({ ...wanted, chain: wanted.chain ?? home });
        return void say(200, JSON.stringify({ number: bots.length, folder: b.folder, address: b.address }));
      }
      if (pathname === "/run") {
        const { number = 1, name, args, ...how } = JSON.parse(body) as { number?: number; name: string; args: string[] } & Omit<NonNullable<Parameters<Bot["run"]>[2]>, "print" | "signal">;
        if (!bots[number - 1]) throw new Error("There is no bot " + number + ".");
        const gone = new AbortController();
        res.on("close", () => gone.abort());
        const ran = bots[number - 1].run(name, args.map((a) => (a === "me" ? a : String(named(a)))), { ...how, print: (text) => res.write(text), signal: gone.signal }); // a wrong name fails here, before the answer has begun
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        const { status, seconds } = await ran;
        return void res.end("\0" + JSON.stringify({ status, seconds })); // what comes after the zero is not the bot's
      }
      say(404, "nothing here");
    } catch (e) {
      if (res.headersSent || res.destroyed) return void res.destroy(); // it was in the middle of the answer, or who asked is gone
      say(500, (e as Error).message, { "x-test-complaint": encodeURIComponent((e as Error).message.slice(0, 600)) });
    }
  });
  // closing a quiet connection at the moment when a program asks again would look to it as if the chain were gone
  server.keepAliveTimeout = 0;
  const url = await listen(server, "127.0.0.1", options.port);
  /** A copy of the bot with a new wallet of its own; bot.ts. It is removed when the test chain stops. */
  async function bot(o: BotOptions): Promise<Bot> {
    await checkKeys(Object.values(o.env ?? {}));
    const b = await makeBot(url, o);
    if (!bots.length) home = o.chain;
    bots.push(b);
    await fund(o.chain, b.address, o);
    return b;
  }
  // one that was forgotten does not stay for ever
  const idle = setInterval(() => Date.now() - lastQuestion > 3 * 3600_000 && void stop(), 60_000).unref();
  let ended = () => {};
  const stopped = new Promise<void>((r) => (ended = r));
  async function stop(): Promise<void> {
    clearInterval(idle);
    const left = await Promise.allSettled(bots.splice(0).map((b) => b.remove()));
    for (const l of left) if (l.status === "rejected") console.error("A bot's folder is still there: " + l.reason.message);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    ended();
  }
  return { ...act, url, chain, now, holdings, bot, stop, stopped };
}

/** What stands on a command line as a value of this type; lists and structs as JSON. */
function fromText(p: AbiParameter, x: unknown): unknown {
  if (x === undefined) throw new Error("A value for " + p.type + " " + (p.name ?? "") + " is missing.");
  const list = /^(.*)\[\d*\]$/.exec(p.type);
  const parts = () => (typeof x === "string" ? JSON.parse(x) : x) as unknown[];
  if (list) return parts().map((one) => fromText({ ...p, type: list[1] } as AbiParameter, one));
  if ("components" in p) return Object.fromEntries(p.components.map((c, i) => [c.name, fromText(c, parts()[i])]));
  return /^u?int/.test(p.type) ? BigInt(x as string) : p.type === "bool" ? String(x) === "true" : x;
}
const plain = (_: string, x: unknown) => (typeof x === "bigint" ? String(x) : x);

// ---- in words ----------------------------------------------------------------------------------------------------------------------

const DEEDS = Object.fromEntries(
  Object.entries({
    approve: ["approve(address,uint256)"],
    send: ["transfer(address,uint256)"],
    split: ["splitPosition(address,address,uint256)", "splitFromBase(address)", "splitFromDai(address,uint256)"],
    merge: ["mergePositions(address,address,uint256)", "mergeToBase(address,uint256)", "mergeToDai(address,uint256)"],
    redeem: ["redeemPositions(address,address,uint256[],uint256[])", "redeemPositions(address,address,uint256)", "redeemToBase(address,uint256[],uint256[])", "redeemToDai(address,uint256[],uint256[])", "redeemConditionalToCollateral(address,address,uint256[],uint256[],uint256[])"],
    "swap (Swapr)": ["exactInputSingle((address,address,address,uint256,uint256,uint256,uint160))", "exactOutputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))"],
    "swap (v3)": ["exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))", "exactOutputSingle((address,address,uint24,address,uint256,uint256,uint160))"],
    "swap (v4)": ["swapExactTokensForTokens(uint256,uint256,bool,(address,address,uint24,int24,address),bytes,address,uint256)"],
    "hand on": ["sweepToken(address,uint256,address)"],
    convert: ["depositXDAI(address)", "redeemXDAI(uint256,address)", "deposit(uint256,address)", "redeem(uint256,address,address)", "swapExactIn(address,address,uint256,uint256,address,uint256)", "withdraw(uint256)"],
  }).flatMap(([deed, all]) => all.map((sig) => [toFunctionSelector("function " + sig), deed])),
);
const SEVERAL = parseAbi(["function multicall(uint256, bytes[])", "function multicall(bytes[])"]);
function deedOf(data: Hex): string {
  if (data === "0x") return "plain transfer";
  const four = data.slice(0, 10);
  if (!SEVERAL.some((f) => toFunctionSelector(f) === four)) return DEEDS[four] ?? "call " + four;
  const calls = decodeFunctionData({ abi: SEVERAL, data }).args.at(-1) as Hex[];
  return [...new Set(calls.map(deedOf))].join(" + ");
}

/** One transaction in one line: what it was, what it moved in and out of its wallet, and how it ended. */
export async function inWords(c: TestChain, t: Tx): Promise<string> {
  const deed = deedOf(t.data);
  const moved = new Map<Address, bigint>();
  const own = (x: string) => x.toLowerCase().endsWith(t.from.slice(2).toLowerCase());
  for (const l of t.logs ?? []) if (l.topics[0] === TRANSFER && l.topics.length === 3) moved.set(l.address, (moved.get(l.address) ?? 0n) + (own(l.topics[2]) ? BigInt(l.data) : 0n) - (own(l.topics[1]) ? BigInt(l.data) : 0n));
  const said = await Promise.all([...moved].filter(([, n]) => n).map(async ([a, n]) => { const { symbol, decimals } = await token(c, a); return (n > 0n ? "+" : "") + trim(formatUnits(n, decimals)) + " " + symbol; }));
  if (deed === "approve") said.push((await token(c, t.to)).symbol + " for " + (["router", "conditionalTokens"].find((k) => PLACES[c.id][k as "router"].toLowerCase() === "0x" + t.data.slice(34, 74).toLowerCase()) ?? "0x" + t.data.slice(34, 42)));
  const end = t.block ? (t.ok ? "ok" : "FAILED") + ", " + t.gasUsed + " gas, " + trim(formatUnits(t.gasUsed! * t.price! + t.dataFee!, 18)) + " " + PLACES[c.id].coin + ", block " + t.block.number + (t.hiddenUntil && t.hiddenUntil > c.now() ? ", hidden from everybody" : "") : t.replaced ? "replaced by another" : "NOT MINED: " + c.waitsFor(t);
  return deed.padEnd(14) + " " + (said.join(", ") || (t.to === zeroAddress ? "" : "to " + t.to)).padEnd(58) + "  " + end + "  " + t.hash.slice(0, 12);
}

const trim = (x: string) => (x.includes(".") ? String(Number(Number(x).toPrecision(8))) : x);
const span = (s: number) => (Math.abs(s) >= 86400 ? (s / 86400).toFixed(1) + " days" : Math.abs(s) >= 3600 ? (s / 3600).toFixed(1) + " hours" : Math.round(s) + " s");

// started by cli.mjs, with a bot; it goes on until it is told to stop
if (process.send && process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { at, log, ...o } = JSON.parse(process.argv[2]) as BotOptions & { at?: Partial<Record<ChainId, string>>; log: string };
  try {
    const net = await startTestNet({ at: Object.fromEntries(Object.entries(at ?? {}).map(([id, block]) => [id, BigInt(block)])) });
    const { folder, address } = await net.bot(o);
    process.send({ url: net.url, folder, address });
    await net.stopped;
    process.on("exit", () => rmSync(log, { recursive: true, force: true }));
  } catch (e) {
    process.send({ error: (e as Error).message });
  }
  setTimeout(() => process.exit(), 250); // what was said must get out first
}
