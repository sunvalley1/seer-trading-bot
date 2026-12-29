/** One program at a time sends from a wallet, and an AI in the middle of its pass sends nothing. On copies of the code; nothing is signed. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { codeCopy } from "./code-copy.js";
import { addr } from "./fake-rpc.js";

const [OPUS, FABLE] = [addr(0xa1), addr(0xa2)];
const [here, there] = [codeCopy(), codeCopy()];
test.after(() => [here, there].forEach((c) => c.remove()));
const keys = path.join(here.root, "keys");
for (const c of [here, there]) {
  c.write(".env", "BOT_MODE=budget\nAGENTS=opus,fable\nMAX_TRADE=5\nMAX_DAILY=10\n");
  c.write("agents/opus/agent.json", JSON.stringify({ wallet: OPUS }));
  c.write("agents/fable/agent.json", JSON.stringify({ wallet: FABLE }));
  // begins as trade-run.ts, unwind.ts, redeem.ts and unstick.ts do. With WAITS it goes on until somebody waits for it: on a busy PC one program can be over before another has begun
  c.write("src/slow.ts", `import "./env.js";
import { existsSync, writeFileSync } from "node:fs";
import { startRunLog } from "./runlog.js";
const waits = process.env.WAITS, say = console.log, began = Date.now();
console.log = (text) => {
  say(text);
  if (waits && /^Another command is sending/.test(text)) writeFileSync(waits, "");
};
startRunLog("trade");
console.log("BEGIN " + Date.now());
const end = () => (waits && !existsSync(waits) && Date.now() - began < 200_000 ? void setTimeout(end, 100) : console.log("END " + Date.now()));
end();
`);
}
here.write("keys/" + OPUS + ".key", "not a key: nothing here reads it");
here.write("keys/" + FABLE + ".key", "not a key: nothing here reads it");
const slow = async (copy: typeof here, args: string[], env: Record<string, string> = {}) => {
  const r = await copy.start("slow", args, { SEER_BOT_HOME: keys, ...env });
  const at = (word: string) => Number(new RegExp(word + " (\\d+)").exec(r.out)?.[1]);
  return { ...r, begin: at("BEGIN"), end: at("END"), waited: r.out.includes("Another command is sending from this wallet just now. Waiting until it is done") };
};

test("two commands never send from one wallet at once, not even from two copies of the folder; other wallets and dry runs do not wait", { timeout: 900_000 }, async () => {
  const together = { WAITS: path.join(here.root, "somebody-waits") };
  const [a, b, other, look] = await Promise.all([slow(here, ["--yes", "--agent", "opus"], together), slow(there, ["--yes", "--agent", "opus"], together), slow(here, ["--yes", "--agent", "fable"], together), slow(here, ["--dry-run", "--agent", "opus"], together)]);
  for (const r of [a, b, other, look]) assert.equal(r.status, 0, r.out + r.err);
  const [first, second] = a.begin < b.begin ? [a, b] : [b, a];
  assert.ok(second.begin >= first.end, JSON.stringify([first, second]));
  assert.deepEqual([first.waited, second.waited, other.waited, look.waited], [false, true, false, false]);
  assert.deepEqual(readdirSync(keys).filter((f) => !f.endsWith(".key")), [], "whoever is done leaves nothing behind");
});

test("a turn that somebody left behind does not keep the next one waiting", { timeout: 900_000 }, async () => {
  writeFileSync(path.join(keys, OPUS + ".sending"), "4194304 " + new Date().toISOString()); // no Windows program has so high a number
  assert.equal((await slow(here, ["--yes", "--agent", "opus"])).waited, false);
  writeFileSync(path.join(keys, OPUS + ".sending"), process.pid + " " + new Date(Date.now() - 2 * 3600_000).toISOString());
  assert.equal((await slow(here, ["--yes", "--agent", "opus"])).waited, false, "a trade does not take two hours, so this number belongs to another program now");
});

test("a command that has lost its turn, because the PC slept in the middle of it, takes no further step", { timeout: 900_000 }, async () => {
  here.write("src/turn.ts", `import "./env.js";
import { writeFileSync } from "node:fs";
import { startRunLog } from "./runlog.js";
import { keepTurn } from "./sending.js";
startRunLog("trade");
keepTurn();
console.log("STEP 1");
writeFileSync(process.env.TURN!, "4194304 " + new Date().toISOString());
keepTurn();
console.log("STEP 2");
`);
  const r = await here.start("turn", ["--yes", "--agent", "opus"], { SEER_BOT_HOME: keys, TURN: path.join(keys, OPUS + ".sending") });
  assert.match(r.out, /STEP 1/);
  assert.doesNotMatch(r.out, /STEP 2/);
  assert.equal(r.err.trim(), "STOPPED  Another command has sent from this wallet meanwhile, because this PC slept in between or the time was set. So this one stops here and sends nothing more.", "a sentence, and no places in the program");
  assert.equal(r.status, 1);
});

test("an AI in the middle of its pass sends nothing, starts no other pass and does not stop the bot, whatever it types", { timeout: 900_000 }, async () => {
  const pass = { SEER_AGENT: "opus", PASS_DIR: path.join(here.root, "agents", "opus", ".passes", "2026-12-24T10-00-00-000Z-chain100"), SEER_BOT_HOME: keys };
  const M = addr(0xb1);
  for (const [script, args] of [
    ["trade-run", [M, "--chain", "100", "--outcome", "0", "--route", "direct", "--size", "1", "--expect-account", OPUS, "--yes"]],
    ["unwind", [M, "--chain", "100", "--expect-account", OPUS, "--yes"]],
    ["redeem", [M, "--chain", "100", "--expect-account", OPUS, "--yes=true"]],
    ["unstick", ["--chain", "100", "--expect-account", OPUS, "--yes"]],
    ["queue", ["execute", "--chain", "100", "--yes"]],
    ["queue", ["redeem", "--chain", "100", "--yes"]],
  ] as const) {
    const r = await here.start(script, [...args], pass);
    assert.deepEqual([r.status, r.err.trim().replace("REFUSED  ", "")], [2, "A pass decides, and queues what it decides (npm run queue -- add). It never sends anything itself: that happens after its report. Nothing was sent."], script + ": " + r.out + r.err);
  }
  const again = await here.start("pass", ["--execute"], pass);
  assert.deepEqual([again.status, again.err.trim()], [2, "This is a pass already, and it starts no other. Do what the prompt says and write the report."], again.out);
  const stop = await here.start("stop", [], pass);
  assert.deepEqual([stop.status, stop.err.trim(), existsSync(path.join(here.root, ".stopped"))], [2, "This command is for the person who owns this bot, and not for a pass. Nothing was changed. If you think that the bot should stop, queue nothing and say why in your report.", false], stop.out);
  const logs = path.join(here.root, "agents", "opus", ".trade-logs");
  assert.ok(existsSync(logs) && readdirSync(logs).some((f) => readFileSync(path.join(logs, f), "utf8").includes("REFUSED  A pass decides")), "what was tried can be read afterwards");
});

test("a command that waits for its turn while the PC sleeps goes on waiting, and has it when the other one is done", { timeout: 900_000 }, async () => {
  const turn = path.join(keys, OPUS + ".sending");
  here.write("src/waits.ts", `import "./env.js";
import { rmSync } from "node:fs";
import { takeTurn } from "./sending.js";
const now = performance.now.bind(performance), say = console.log;
let waits = false, looks = 0;
console.log = (text) => {
  say(text);
  waits ||= /^Another command is sending/.test(text);
};
performance.now = () => {
  if (waits && ++looks > 5) rmSync(process.env.TURN!, { force: true }); // the other one is done
  return now() + (waits ? 30 * 60_000 : 0); // before that, as soon as this one waited, the PC has slept for half an hour
};
console.log("TURN " + takeTurn(process.env.OF!));
`);
  writeFileSync(turn, process.pid + " " + new Date().toISOString());
  const r = await here.start("waits", [], { SEER_BOT_HOME: keys, TURN: turn, OF: OPUS });
  assert.match(r.out, /Another command is sending from this wallet just now\. Waiting until it is done \.\.\.\s+TURN true/, r.out + r.err);
});
