/** What PASS.md keeps for the person who owns the bot: a pass that tries it all the same is refused by the command itself. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { codeCopy } from "./code-copy.js";
import { addr, fakeRpc } from "./fake-rpc.js";

const RAIN = addr(0xb1), SNOW = addr(0xb2), copy = codeCopy(), rpc = await fakeRpc({ 100: { address: addr(0xa1), symbol: "sDAI" } });
rpc.market(100, RAIN, { marketName: "Will it rain?" });
rpc.market(100, SNOW, { marketName: "Will it snow?" });
test.after(async () => {
  await rpc.close();
  copy.remove();
});
// Task Scheduler belongs to the person: a file stands for the task
copy.write("src/schedule.ts", `import { rmSync, writeFileSync } from "node:fs";
const task = ${JSON.stringify(path.join(copy.root, "the-task"))};
export const ON_WINDOWS = true;
export const turnScheduleOn = (): { trouble?: string; plain?: boolean } => (writeFileSync(task, ""), {});
export const turnScheduleOff = (): string | undefined => void rmSync(task, { force: true });
export const scheduleNow = (): undefined => undefined;
`);
copy.write("the-task", "");
copy.write(".env", "BOT_MODE=budget\nAGENTS=opus,fable\nMAX_TRADE=5\nMAX_DAILY=10\nBANKROLL_MAX=20\n");
copy.write("agents/opus/agent.json", JSON.stringify({ wallet: addr(0xc1) }));
copy.write("markets.json", JSON.stringify({ markets: [{ ref: RAIN, chain: 100, address: RAIN, kind: "market", site: "app", name: "Will it rain?", active: true, addedAt: "2026-12-01T00:00:00.000Z" }] }));
const looks = () => [".env", "markets.json", "the-task", ".stopped", "agents/opus/agent.json"].map((f) => (existsSync(path.join(copy.root, f)) ? readFileSync(path.join(copy.root, f), "utf8") : undefined));

test("an AI in a pass neither stops the bot nor changes what it may do, and takes no money out, also when it sits at a terminal and says that it is nobody", { timeout: 600_000 }, async () => {
  const before = looks(), all = readdirSync(copy.root).sort(), pass = { PASS_DIR: path.join(copy.root, "agents", "opus", ".passes", "one") };
  const tries: string[][] = [["stop"], ["start", "--market", RAIN, "--chain", "100"], ["setup", "--max-trade", "1000", "--max-daily", "1000"], ["markets", "remove", RAIN], ["wallet", "withdraw", "--to", addr(0xd1)], ["wallet", "export"], ["wallet", "new", "--for-cloud"], ["approve"], ["signer", "--stop"], ["cloud", "chatgpt"]];
  for (const [command, ...args] of tries) {
    // SEER_AGENT is what pass.ts sets as well, and is not there here: an AI has read that no agent may run it
    const r = await copy.start(command, args, { ...rpc.env, ...pass, TYPED: "SEND" }, "keyboard.ts");
    const said = [command, ...args].join(" ") + ": exit " + r.status + "\n" + r.out + r.err;
    assert.equal(r.status, 2, said);
    assert.match(r.err, /for the person who owns this bot, and not for a pass\. Nothing was changed/, said);
    assert.equal(r.out, "", said);
    assert.deepEqual(looks(), before, said);
  }
  assert.deepEqual(readdirSync(copy.root).sort(), all);
  // what the bot trades and what it has may be read
  const list = await copy.start("markets", [], { ...rpc.env, ...pass });
  assert.match(list.out, /Will it rain\?/, list.err);
});

test("an AI in a pass has no market of its own choice traded: what it says the old setting for the list was is not taken over", { timeout: 300_000 }, async () => {
  const before = looks(), pass = { PASS_DIR: path.join(copy.root, "agents", "opus", ".passes", "one"), SEER_AGENT: "opus", PASS_MARKET_LIST_100: SNOW };
  for (const [command, ...args] of [["pass", "--prompt-only", "--chain", "100"], ["cycle", "--execute"], ["queue", "add", SNOW, "--chain", "100", "--outcome", "0", "--route", "direct", "--size", "1", "--own", "0=0.9"]]) {
    const r = await copy.start(command, args, { ...rpc.env, ...pass });
    const said = [command, ...args].join(" ") + ": exit " + r.status + "\n" + r.out + r.err;
    assert.deepEqual(looks(), before, said);
    assert.doesNotMatch(said, /snow/i);
    if (command === "cycle") assert.deepEqual([r.status, r.out], [2, ""], said);
    if (command === "queue") assert.match(r.err, /OUT OF SCOPE: \S+ on Gnosis is not one of the markets this bot trades/);
  }
});
