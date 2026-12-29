/** The bot on GitHub when it asks before it trades: the issue with the trades, and the answers from the person's own computer. Everything is made up as in tests/cloud.test.ts. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Item } from "../src/queue-file.js";
import { openAnywhere } from "./any-port.js";
import { NOTHING_SETTLED } from "./code-copy.js";
import { fakeGitHub, type Run } from "./fake-github.js";
import { addr, fakeRpc } from "./fake-rpc.js";
import { inParts } from "./parts.js";

const test = inParts(3), HOUR = 3600_000;
const [SDAI, SUSDS] = ["0xaf204776c7245bF4147c2612BF6e5972Ee483701", "0xb5B2dc7fd34C249F4be7fB1fCea07950784229e0"] as const;
const [RAIN, YOURS] = [addr(0xb1), addr(0xc1)];
const LINK = "https://app.seer.pm/markets/100/rain";
const rpc = await fakeRpc({ 100: { address: SDAI, symbol: "sDAI" }, 10: { address: SUSDS, symbol: "sUSDS" } });
rpc.market(100, RAIN, { marketName: "Will it rain?" });
rpc.prices(100, RAIN, [0.4, 0.57]);
rpc.wallet(100, YOURS, { coin: "1", tokens: { [SDAI]: "15" } });
const trade = (note: string) => [RAIN, "--chain", "100", "--outcome", "0", "--route", "direct", "--size", "2", "--own", "0=0.9,1=0.08", "--bankroll", "20", "--weight", "1", "--note", note];
/** The copy on GitHub. `left`: files that runs before have left in it. */
async function onGitHub(left: Record<string, string> = {}) {
  const gh = await fakeGitHub({ claude: { version: "999.0.0" }, codex: { version: "999.0.0" }, work: "trade", queue: [trade("```\n@somebody ![x](https://evil.example/x.png) ::error::x")] }, rpc.env, (root) => {
    writeFileSync(path.join(root, "src", "redeem-sweep.ts"), NOTHING_SETTLED);
    for (const [file, text] of Object.entries(left)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  });
  gh.links.means(LINK, [{ chainId: 100, address: RAIN, kind: "market", site: "app", name: "Will it rain?", link: LINK } as never]);
  test.after(() => gh.close());
  return { gh, record: (id: string, file: string) => (gh.read("agents/" + id + "/.queue/" + file + ".jsonl") ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) };
}
// the browser wallet of the person, connected to the signer page
const signer = http.createServer((_, res) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ account: YOURS, atomic: false, queued: 0, signed: 0, chainId: 100, pages: [] })));
await openAnywhere(signer);
test.after(async () => {
  await new Promise((r) => signer.close(r));
  await rpc.close();
});

const asking = { secrets: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-a-made-up-token" }, vars: { BOT_MODE: "approve", LIQUIDITY_WALLET: YOURS } };
const steps = (r: Run, job: string) => Object.fromEntries(r.jobs[job].steps.map((s) => [s.name, s.outcome]));
const all = (r: Run) => r.log + "\n" + r.page;

test("the trades of all agents are in one issue, and the person answers them on a computer of their own", { timeout: 1_800_000 }, async (t) => {
  const { gh, record } = await onGitHub();
  // made for the ChatGPT sign-in, before there was a run: it knows nothing yet of a wallet or a trade
  const clone = gh.clone();
  await t.test("the first run, with a link: the trades of all agents in one issue, given to the person, and no word of an AI in it is more than text", async () => {
    const r = await gh.run({ event: "workflow_dispatch", market: LINK, ...asking });
    assert.deepEqual([r.conclusion, steps(r, "finish")["Send the trades, and collect what was won"], steps(r, "finish")["Save the record before anything is sent"]], ["success", "skipped", "skipped"], all(r));
    const [issue] = gh.issues;
    assert.deepEqual([issue.title, issue.assignees, issue.labels], ["Seer bot: 2 trades wait for your yes", ["somebody"], ["seer-bot"]], all(r));
    assert.match(issue.body, /^## Opus$[\s\S]*^### 1\. `Will it rain\?`$[\s\S]*^## Fable$/m);
    const outside = issue.body.replace(/^```text\n[\s\S]*?^```$/gm, "").replace(/`[^`\n]*`/g, "");
    assert.doesNotMatch(outside, /@somebody|evil\.example|::/, issue.body);
    assert.match(r.page, /### 2 trades wait for your yes\n\n\[See them here\]\(https:\/\/github\.com\/somebody\/seer-bot\/issues\/1\)/);
    assert.deepEqual(JSON.parse(gh.read("cloud.json")!), { wallet: YOURS, maxTrade: "5" });
  });

  await t.test("npm run approve in a clone where nothing is set up asks about them, and GitHub knows the answers", async () => {
    const home = path.join(gh.origin, "..", "person");
    mkdirSync(home);
    writeFileSync(path.join(home, "signer.json"), JSON.stringify({ port: (signer.address() as AddressInfo).port, token: "t", pid: process.pid, chainId: 100 }));
    const keyboard = ["../node_modules/tsx/dist/loader.mjs", "./keyboard.ts"].map((f) => "--import " + new URL(f, pathToFileURL(import.meta.filename)).href).join(" ");
    const approve = (env: Record<string, string>): Promise<{ status: number | null; out: string }> =>
      new Promise((done) => {
        const c = spawn(process.execPath, [path.join(clone, "node_modules", "tsx", "dist", "cli.mjs"), path.join(clone, "src", "approve.ts")], { cwd: clone, env: { ...gh.ais.env, PATH: gh.path, ...rpc.env, SEER_BOT_HOME: path.join(home, "keys"), SIGNER_FILE: path.join(home, "signer.json"), BRIDGE_NO_BROWSER: "1", ...env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        let out = "";
        for (const s of [c.stdout, c.stderr]) s.setEncoding("utf8").on("data", (d: string) => (out += d));
        c.once("close", (status) => done({ status, out }));
      });
    // somebody has typed npm stop beside this command before, and closed that window while it waited: no bot of this folder was stopped by that
    writeFileSync(path.join(clone, ".stopped"), "");
    const { status, out } = await approve({ NODE_OPTIONS: keyboard, TYPED: "n" });
    assert.equal(status, 0, out);
    assert.match(out, new RegExp("For your wallet " + YOURS + ":\\s+Gnosis: 1 trade from Opus, 1 trade from Fable"));
    assert.match(out, /Your answers are saved on GitHub, so the bot there knows them\./);
    for (const id of ["opus", "fable"]) assert.deepEqual([record(id, "pending"), record(id, "executed").map((e) => e.status)], [[], ["declined"]], out);

    // and what GitHub has gets here the same way
    gh.edit("README.md", "new words\n");
    const again = await approve({ NODE_OPTIONS: keyboard, TYPED: "n" });
    assert.match(again.out, /^(Nothing|No trade) is waiting for your approval\.$/m);
    assert.ok(!/That did not work/.test(again.out), again.out);

    // the agents have wallets of their own by now, and the copy says no more whom to ask
    const other = gh.clone(), git = (...args: string[]) => assert.equal(spawnSync("git", ["-c", "user.name=x", "-c", "user.email=x@localhost", ...args], { cwd: other, windowsHide: true }).status, 0, args.join(" "));
    git("rm", "--quiet", "cloud.json"), git("commit", "--quiet", "-m", "The agents send by themselves"), git("push", "--quiet");
    const late = await approve({});
    assert.deepEqual([late.status, late.out.trim().split(/\r?\n/).slice(1)], [0, ["The bot on GitHub does not ask any more: each agent sends its own trades, within the limits. The page of its newest run says what they did."]], late.out);
  });
});

test("the next run closes the issue of the last one; a copy that belongs to a company gets its issue all the same", { timeout: 1_800_000 }, async () => {
  const { gh } = await onGitHub();
  const before = await gh.run({ event: "workflow_dispatch", market: LINK, ...asking, vars: { ...asking.vars, AGENTS: "opus" } });
  assert.deepEqual(gh.issues.map((i) => [i.state, i.title]), [["open", "Seer bot: 1 trade waits for your yes"]], all(before));
  gh.is({ company: true });
  gh.ais.set({ work: { opus: "trade", fable: "report" } });
  const r = await gh.run({ event: "schedule", ...asking });
  assert.equal(r.conclusion, "success", all(r));
  assert.deepEqual(gh.issues.map((i) => [i.state, i.assignees]), [["closed", ["somebody"]], ["open", undefined]]);
  assert.match(gh.issues[0].body, /^\*\*This is over\.\*\* /);
  assert.match(gh.issues[1].title, /1 trade waits for your yes/);
});

test("a run that can make no issue, and one in which an agent breaks off", { timeout: 1_800_000 }, async (t) => {
  // the person has said no to one trade, and one waits since the run before
  const at = new Date(Date.now() - HOUR).toISOString(), item = (n: number): Item => ({ id: at.replace(/[:.]/g, "-") + "-" + n, createdAt: at, agent: "opus", model: "Opus", wallet: YOURS, chain: 100, market: RAIN, outcome: 0, route: "direct", size: "2", reasons: trade("").slice(9, 15), usd: 2, root: RAIN, allowAdd: false, note: "it looks like rain", prices: [0.4, 0.57, null], pricedAt: at, leaves: { alone: [], sales: [], asks: [] }, pass: at.replace(/[:.]/g, "-") + "-chain100" });
  const { gh, record } = await onGitHub({
    "markets.json": JSON.stringify({ markets: [{ ref: LINK, chain: 100, address: RAIN, kind: "market", site: "app", name: "Will it rain?", active: true, addedAt: at }] }),
    "agents/opus/.queue/executed.jsonl": JSON.stringify({ ...item(1), executedAt: at, status: "declined" }) + "\n",
    "agents/opus/.queue/pending.jsonl": JSON.stringify(item(2)) + "\n",
  });
  await t.test("when no issue can be made the run is red, so that GitHub writes to the person after all", async () => {
    gh.ais.set({ work: { opus: "trade", fable: "report" } });
    gh.is({ issues: false });
    const r = await gh.run({ event: "schedule", ...asking });
    gh.is({});
    assert.equal(r.conclusion, "failure");
    assert.deepEqual([steps(r, "finish")["What the agents did"], r.flags.map((f) => f.text)], ["success", ["1 trade waits for your yes, and GitHub did not make the issue that says so."]], all(r));
    assert.match(r.page, /GitHub did not make the issue that lists it: `410 Issues has been disabled in this repository\.`/);
    assert.deepEqual([record("opus", "pending").length, record("opus", "executed").map((e) => e.status)], [1, ["declined", "stale"]], "it waits all the same, and what nobody answered is over");
  });

  await t.test("an agent breaks off: what waits from the run before is asked about once more, but no longer than npm run approve offers it", async () => {
    const waits = record("opus", "pending")[0];
    const old = { ...waits, id: String(waits.id).replace(/.$/, (c) => (c === "0" ? "1" : "0")), createdAt: new Date(Date.now() - 12.1 * HOUR).toISOString() };
    gh.edit("agents/opus/.queue/pending.jsonl", [old, waits].map((i) => JSON.stringify(i) + "\n").join(""));
    gh.ais.set({ work: { opus: "crash", fable: "report" } });
    const r = await gh.run({ event: "schedule", ...asking });
    assert.deepEqual([record("opus", "pending").map((i) => i.id), record("opus", "executed").slice(2).map((e) => [e.id, e.status])], [[waits.id], [[old.id, "stale"]]], all(r));
    assert.deepEqual(gh.issues.filter((i) => i.state === "open").map((i) => i.title), ["Seer bot: 1 trade waits for your yes"]);
  });
});
