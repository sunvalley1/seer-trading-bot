/**
 * A run sends up to 25 trades, one after the other, for most of an hour. What a person changes meanwhile with npm run setup counts from the next trade on. The
 * trade command of this copy only notes with which settings it was called, and the first call changes .env, as somebody at the keyboard does just then.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { Item } from "../src/queue-file.js";
import { codeCopy, NOTHING_SETTLED } from "./code-copy.js";
import { addr, fakeRpc } from "./fake-rpc.js";

const [WALLET, RAIN, SNOW] = [addr(0xa1), addr(0xb1), addr(0xb2)], SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701";
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } }), copy = codeCopy(), at = (...f: string[]) => path.join(copy.root, ...f);
rpc.wallet(100, WALLET, { coin: "1", tokens: { [SDAI]: "20" } });
for (const market of [RAIN, SNOW]) rpc.market(100, market), rpc.prices(100, market, [0.4, 0.57]);
test.after(async () => (await rpc.close(), copy.remove()));
copy.write("agents/opus/agent.json", JSON.stringify({ wallet: WALLET }));
copy.write("markets.json", JSON.stringify({ markets: [RAIN, SNOW].map((address) => ({ ref: address, chain: 100, address, kind: "market", site: "app", name: address, active: true, addedAt: "" })) }));
// the wallet of this test has no key, and nothing here signs
copy.write("src/botkey.ts", readFileSync(at("src", "botkey.ts"), "utf8").replace(/export function canSignFor\([^)]*\): boolean \{/, "$& if (process) return true;"));
copy.write("src/redeem-sweep.ts", NOTHING_SETTLED);
const [CALLS, THEN] = [at("calls.txt"), at("then.env")];
copy.write("src/trade-run.ts", `import "./env.js";
import { appendFileSync, existsSync, renameSync } from "node:fs";
import { beginStep, endStep, noteHash, openSteps } from "./steps.js";
openSteps("trade");
const step = beginStep({ label: "buy Yes", to: "${RAIN}", does: "0x12345678", nonce: 0, chain: 100, wallet: "${WALLET}" });
noteHash(step, "0x" + "ab".repeat(32));
appendFileSync(${JSON.stringify(CALLS)}, ["$" + process.env.MAX_TRADE, "$" + process.env.MAX_DAILY, process.env.BOT_MODE].join(" ") + "\\n");
if (existsSync(${JSON.stringify(THEN)})) renameSync(${JSON.stringify(THEN)}, ${JSON.stringify(at(".env"))});
endStep(step, "done");
`);
const item = (id: string, market: string): Item => ({ id, createdAt: new Date().toISOString(), agent: "opus", chain: 100, market, outcome: 0, route: "direct", size: "1", allowAdd: true, reasons: ["--own", "0=0.9,1=0.08", "--bankroll", "20"] });
const settings = (changed: Record<string, string> = {}) => Object.entries({ BOT_MODE: "budget", AGENTS: "opus,fable", BANKROLL_MAX: "20", MAX_TRADE: "5", MAX_DAILY: "10", ...changed }).map(([k, v]) => k + "=" + v + "\n").join("");
/** Two trades wait, and this is changed while the first is sent. Returns with which settings each was called, what still waits, and what was said. */
const whileSending = async (changed: Record<string, string>, more: Record<string, string> = {}) => {
  rmSync(CALLS, { force: true });
  rmSync(at("agents", "opus", ".queue"), { recursive: true, force: true });
  copy.write(".env", settings());
  copy.write("then.env", settings(changed));
  copy.write("agents/opus/.queue/pending.jsonl", [item("one", RAIN), item("two", SNOW)].map((i) => JSON.stringify(i) + "\n").join(""));
  const r = await copy.start("queue", ["execute", "--chain", "100", "--agent", "opus", "--yes"], { ...rpc.env, ...more });
  assert.ok(!existsSync(THEN), r.out + r.err);
  return { calls: readFileSync(CALLS, "utf8").trim().split("\n"), waits: readFileSync(at("agents", "opus", ".queue", "pending.jsonl"), "utf8").trim().split("\n").filter(Boolean).length, said: r.out + r.err, status: r.status };
};
const T = { timeout: 300_000 };

test("a limit that a person lowers counts for the next trade of the same run, and one that is raised does not: that may have been an AI", T, async () => {
  assert.deepEqual((await whileSending({ MAX_TRADE: "1", MAX_DAILY: "300" })).calls, ["$5 $10 budget", "$1 $10 budget"]);
});

test("so does the switch to approve mode: nothing more is begun from the wallet that rests then, no trade seems to wait for a yes, and the record says why", T, async () => {
  const { calls, waits, said } = await whileSending({ BOT_MODE: "approve", LIQUIDITY_WALLET: addr(0x5e) }, { COLLECT: SNOW });
  assert.deepEqual([calls, waits], [["$5 $10 budget"], 0], said);
  const why = "not traded: it was decided for the bot's own wallet " + WALLET + ", and the bot was switched to approve mode";
  assert.deepEqual(readFileSync(at("agents", "opus", ".queue", "executed.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((e) => [e.id, e.status, e.reason]), [["one", "done", undefined], ["two", "stale", why]], said);
  assert.deepEqual((await whileSending({ BOT_MODE: "approve", LIQUIDITY_WALLET: addr(0x5e) }, { BOT_MODE: "budget" })).calls, ["$5 $10 budget", "$5 $10 budget"], "a mode that the terminal has set holds");
});

test("an agent that a person leaves out begins no further trade, and it is said why", T, async () => {
  const { calls, waits, said, status } = await whileSending({ AGENTS: "fable" });
  assert.deepEqual([calls, waits, status], [["$5 $10 budget"], 1, 5], said);
  assert.match(said, /STOPPED {2}Opus does not trade any more: it was left out with npm run setup\. So nothing more of what it has decided is sent\./);
});
