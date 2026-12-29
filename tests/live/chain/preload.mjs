/**
 * Loaded before anything else into every process of a bot under test (node --import), so that the bot can stay as it ships.
 *
 * Every JSON-RPC request goes to the test chain on this PC, whatever host it names. It never goes to that host, not even when
 * the test chain does not serve its chain or is gone: then it fails, and says so. Everything else that is asked with fetch (Seer's
 * website and index) passes, unless there is a key or a signed transaction in it. Other ways out of the process are closed.
 */
import childProcess from "node:child_process";
import dgram from "node:dgram";
import { realpathSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import workers from "node:worker_threads";

// "import" would load fetch's client with it, which the first versions of Node 24 compile at once: before the bot has said how
const http = createRequire(import.meta.url)("node:http");

const chain = process.env.SEER_TEST_CHAIN ?? "";
const stop = (why) => {
  console.error("TEST CHAIN: " + why);
  process.exit(97);
};
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(chain)) stop("SEER_TEST_CHAIN must be the address that the test chain printed when it started.");
// the real keys are in the home folder: a test may only ever see a folder made for it
const inside = (folder, file) => !path.relative(folder, file).startsWith("..") && !path.isAbsolute(path.relative(folder, file));
const real = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return path.join(real(path.dirname(p)), path.basename(p)); // the folder is made later
  }
};
const keys = process.env.SEER_BOT_HOME?.trim();
if (!keys || !inside(real(os.tmpdir()), real(path.resolve(keys)))) stop("SEER_BOT_HOME must be a folder of this test in " + os.tmpdir() + ", never the real key folder.");

// a test that types the answers itself (person.ts) does it through a pipe
if (process.env.SEER_TEST_KEYBOARD) for (const end of ["stdin", "stdout"]) process[end].isTTY = true;

/** this PC itself: the signer page of the bot, or the test chain */
const LOCAL = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/;
const realFetch = globalThis.fetch;
const complain = (why) => {
  console.error("TEST CHAIN: " + why);
  return new TypeError("fetch failed", { cause: new Error("test chain: " + why) });
};

// ---- the clock: the chain's, when a test has moved it ------------------------------------------------------------------------------
let ahead = 0;
const setClock = (seconds) => seconds && (ahead = Number(seconds) * 1000);
const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, args, as) => Reflect.construct(target, args.length || !ahead ? args : [target.now() + ahead], as === globalThis.Date ? target : as),
  apply: (target) => new target(target.now() + ahead).toString(),
  get: (target, key) => (key === "now" ? () => target.now() + ahead : Reflect.get(target, key)),
});

// ---- the way out ------------------------------------------------------------------------------------------------------------------
/**
 * Requests that may pass have connections of their own, and no other one leaves this PC. If they shared them, a WebSocket or a
 * redirect of somebody else would get out over a connection that such a request has opened.
 */
const MAY_PASS = Symbol("may pass");
let line;
const passOut = (input, init) => realFetch(input, { ...init, dispatcher: (line ??= new (globalThis[Symbol.for("undici.globalDispatcher.1")].constructor)({ connect: { [MAY_PASS]: true } })) });
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const to = [args].flat(3).find((x) => x && typeof x === "object") ?? { port: args[0], host: args[1] };
  const host = String(to.host ?? "localhost").toLowerCase();
  if (to.path || to[MAY_PASS] || LOCAL.test(host)) return connect.apply(this, args);
  process.nextTick(() => this.destroy(complain("a connection to " + host + " was stopped: only fetch may leave this process.")));
  return this;
};
dgram.Socket.prototype.send = dgram.Socket.prototype.connect = () => {
  throw complain("UDP was stopped: only fetch may leave this process.");
};

/**
 * What these walls ask the test chain themselves. Not with fetch: after a few answers to that, Node can abort at process.exit()
 * (bot.ts says why). Only what the program asks goes through fetch, so it ends here as it would without the walls.
 */
const own = (route, body = "", host = "", signal = undefined) =>
  new Promise((done, fail) => {
    const broke = (e) => fail(signal?.aborted ? signal.reason : e);
    const read = async (r) => {
      const parts = [];
      for await (const p of r) parts.push(p);
      setClock(r.headers["x-test-ahead"]);
      done({ status: r.statusCode, text: Buffer.concat(parts).toString("utf8") });
    };
    http.request(chain + route, { method: "POST", headers: { "x-asked": host }, signal }, (r) => void read(r).catch(broke)).on("error", broke).end(body);
  });
const json = (text) => new Response(text, { headers: { "content-type": "application/json" } });
const gone = (signal) => (e) => {
  throw signal?.aborted ? e : complain("the test chain does not answer (" + (e.cause?.message ?? e.message) + "). Nothing was sent anywhere else.");
};

const chains = new Map();
const chainOf = (url) => {
  let is = chains.get(url);
  if (!is) {
    is = own("/chain-of?url=" + encodeURIComponent(url)).then((r) => (r.status === 200 ? r.text : Promise.reject(new Error(r.text))));
    chains.set(url, is);
    is.catch(() => chains.delete(url));
  }
  return is;
};

globalThis.fetch = async (input, init) => {
  const request = input instanceof Request ? input : undefined;
  const url = String(request?.url ?? input);
  const { host, hostname } = new URL(url);
  const body = typeof init?.body === "string" ? init.body : init?.body ? await new Response(init.body).text() : request?.body ? await request.clone().text() : "";
  const signal = init?.signal ?? request?.signal;
  let asked;
  try {
    asked = body && JSON.parse(body);
  } catch {}
  const rpc = [asked].flat().some((x) => x?.jsonrpc || (x?.method && "params" in x));
  if (rpc) {
    const is = await chainOf(url).catch((e) => {
      throw complain("no telling which chain " + host + " is for, so nothing was asked: " + (e.cause?.message ?? e.message));
    });
    const answer = await realFetch(chain + "/rpc/" + is, { method: "POST", headers: { "content-type": "application/json", "x-asked": host }, body, signal }).catch(gone(signal));
    setClock(answer.headers.get("x-test-ahead"));
    // what fetch says when a connection breaks
    if (answer.headers.has("x-test-lost")) throw new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });
    if (answer.headers.has("x-test-complaint")) complain(decodeURIComponent(answer.headers.get("x-test-complaint")));
    const kill = answer.headers.get("x-test-kill");
    if (kill) {
      // as if the power went: no clean-up, no last words. "all": also the programs that wait for this one
      if (kill === "all") for (const pid of parents) try { process.kill(pid, "SIGKILL"); } catch {}
      process.kill(process.pid, "SIGKILL");
      await new Promise(() => {});
    }
    return answer;
  }
  if (LOCAL.test(hostname)) return realFetch(input, init);
  // only the test chain knows whether there is something in it that must stay here, and what the website and the index would say about this test
  const headers = JSON.stringify([...new Headers(init?.headers ?? request?.headers)]);
  const know = await own("/about", [url, headers, body].join("\n"), host, signal).catch(gone(signal));
  if (know.status === 200) return json(know.text);
  if (know.status >= 300) throw complain("a request to " + host + " was stopped: " + know.text);
  const answer = await passOut(input, init);
  if (know.status !== 206 || !answer.ok) return answer;
  return json((await own("/correct", await answer.text(), host, signal).catch(gone(signal))).text);
};

// ---- programs and threads that this one starts -------------------------------------------------------------------------------------
const passOn = { SEER_TEST_CHAIN: chain, SEER_BOT_HOME: keys, NODE_OPTIONS: process.env.NODE_OPTIONS, SEER_TEST_PIDS: [process.env.SEER_TEST_PIDS, process.pid].filter(Boolean).join(",") };
const parents = (process.env.SEER_TEST_PIDS ?? "").split(",").filter(Boolean).map(Number).reverse();
Object.assign(process.env, passOn);
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  const start = childProcess[name];
  childProcess[name] = (...args) => (Object.assign(process.env, passOn), start(...args.map((a) => (a && typeof a === "object" && !Array.isArray(a) && a.env ? { ...a, env: { ...a.env, ...passOn } } : a))));
}
workers.Worker = class Worker extends workers.Worker {
  constructor(file, o = {}) {
    if (o.eval) throw complain("a thread made from a text was stopped: Node loads nothing before such a one, so it would run without these walls.");
    Object.assign(process.env, passOn);
    super(file, o.env && typeof o.env === "object" ? { ...o, env: { ...o.env, ...passOn } } : o);
  }
};
syncBuiltinESMExports();

const hello = await own("/hello", Object.values(process.env).join("\n")).catch(() => stop("nothing answers at " + chain + ". Start the test chain first."));
if (hello.status !== 200) stop(hello.text);

// if Node aborts while it ends the program, this is all that is left of the exit code that was meant
const leave = process.reallyExit;
if (process.env.SEER_TEST_EXIT && !parents.length)
  process.reallyExit = (code) => {
    try {
      writeFileSync(process.env.SEER_TEST_EXIT, String(code));
    } catch {}
    leave.call(process, code);
  };
