/**
 * A pass that had decided, and whose trades were not sent before the PC went off: what the next scheduled run does with them. On a copy
 * of the code with an endpoint that is made up; queue.ts is a stand-in that notes what it is asked and ends as it is told.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { codeCopy } from "./code-copy.js";
import { fakeAis } from "./fake-ai.js";
import { addr, fakeRpc } from "./fake-rpc.js";

const [OPUS, RAIN] = [addr(0xa1), addr(0xb1)], SDAI = "0xaf204776c7245bF4147c2612BF6e5972Ee483701";
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" } });
rpc.market(100, RAIN, { marketName: "Will it rain?" });
rpc.wallet(100, OPUS, { coin: "1", tokens: { [SDAI]: "15" } });
const copy = codeCopy();
test.after(async () => {
  await rpc.close();
  copy.remove();
});
const ai = fakeAis(path.join(copy.root, "ai"), { claude: { version: "999.0.0" } });
// without PowerShell: a run asks it to keep the PC awake, which is slow to start and nothing to do with this
const env = { ...ai.env, ...rpc.env, PATH: ai.env.PATH.split(path.delimiter).filter((p) => !/PowerShell/i.test(p)).join(path.delimiter) };
const [CALLS, ENDS, QUEUE] = ["queue-calls.txt", "queue-ends.json", "agents/opus/.queue/pending.jsonl"].map((f) => path.join(copy.root, f));
copy.write(
  "src/queue.ts",
  `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
appendFileSync(${JSON.stringify(CALLS)}, process.argv.slice(2).join(" ") + "\\n");
const { sends, code } = JSON.parse(readFileSync(${JSON.stringify(ENDS)}, "utf8"));
if (sends) writeFileSync(${JSON.stringify(QUEUE)}, "");
process.exit(code);
`,
);
// the wallet of this test has no key, which would only matter where something is signed
const botkey = readFileSync(path.join(copy.root, "src", "botkey.ts"), "utf8"), canSign = /export function canSignFor\([^)]*\): boolean \{/;
assert.match(botkey, canSign);
copy.write("src/botkey.ts", botkey.replace(canSign, "$& if (process) return true;"));
copy.write(".env", ["BOT_MODE=budget", "AGENTS=opus", "BANKROLL_MAX=20", "MAX_TRADE=5", "MAX_DAILY=10", "CYCLE_STARTS=00:00", "NOTIFICATIONS=off"].join("\n") + "\n");
copy.write("agents/opus/agent.json", JSON.stringify({ wallet: OPUS }));
copy.write("markets.json", JSON.stringify({ markets: [{ ref: RAIN, chain: 100, address: RAIN, kind: "market", site: "app", name: "Will it rain?", active: true, addedAt: "2026-12-01T00:00:00.000Z" }] }));

/** One scheduled run, after a pass that has decided something and whose program is gone. `sends`: the executor gets everything out of the queue. */
async function run(sends: boolean, code: number): Promise<{ calls: string[]; all: string; status: unknown }> {
  const pass = new Date(Math.max(Date.now() - 60_000, new Date().setHours(0, 0, 0, 0))).toISOString().replace(/[:.]/g, "-") + "-chain100", folder = "agents/opus/.passes/" + pass;
  rmSync(path.join(copy.root, "agents", "opus", ".passes"), { recursive: true, force: true });
  copy.write(folder + "/report.md", "It buys.");
  copy.write(folder + "/result.json", JSON.stringify({ status: "running", runnerGoneAt: new Date().toISOString() }));
  copy.write("agents/opus/.queue/pending.jsonl", JSON.stringify({ id: "one", createdAt: new Date().toISOString(), agent: "opus", wallet: OPUS, chain: 100, market: RAIN, outcome: 0, route: "direct", size: "1", pass }) + "\n");
  copy.write("queue-ends.json", JSON.stringify({ sends, code }));
  rmSync(CALLS, { force: true });
  ai.set({ work: "report" });
  ai.fresh();
  const r = await copy.start("cycle", ["--execute"], env);
  assert.equal(r.status, 0, r.err + r.out);
  assert.deepEqual(ai.calls().filter((c) => c.prompt !== undefined), [], "its decision stands, so no AI is asked again: " + r.out);
  return { calls: existsSync(CALLS) ? readFileSync(CALLS, "utf8").trim().split("\n") : [], all: r.out + r.err, status: JSON.parse(readFileSync(path.join(copy.root, folder, "result.json"), "utf8")).status };
}

test("what a pass had decided is sent by the next run; what still waits, or could not be read, is said", { timeout: 600_000 }, async () => {
  const blocked = await run(false, 3);
  assert.equal(blocked.calls.length, 1, blocked.all);
  assert.match(blocked.calls[0], /^execute --yes --chain 100 --unchanged-within 0\.02 --queued-since \S+ --max-age-min 1440 --minutes 60$/);
  assert.ok(blocked.all.includes("the executor did not complete (a transaction of its wallet is still waiting on the chain, and nothing more is sent there before that is over (npm run status says more)); 1 queued trade(s) stay pending for a later run"), blocked.all);
  assert.equal(blocked.status, "running", "the next run takes it up again");
  const unread = await run(true, 8);
  assert.ok(unread.all.includes("took up the 1 item(s) a cut-off pass had queued, at unchanged prices; not everything could be read or sent just now; the next run goes on with it"), unread.all);
  assert.equal(unread.status, "finished", "nothing of it is left in the queue");
});

test("a run that Windows ends soon begins none of them", { timeout: 600_000 }, async () => {
  const records = readFileSync(path.join(copy.root, "src", "records.ts"), "utf8"), limit = "RUN_LIMIT_MS = 6 * 3600_000";
  assert.ok(records.includes(limit));
  copy.write("src/records.ts", records.replace(limit, "RUN_LIMIT_MS = 3600_000"));
  const r = await run(true, 0);
  assert.deepEqual([r.calls, r.status], [[], "running"], r.all);
  assert.ok(r.all.includes("not started, because this run could end before it: the next run goes on with it"), r.all);
  copy.write("src/records.ts", records);
});
