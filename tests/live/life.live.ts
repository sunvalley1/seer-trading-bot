/**
 * The whole life of the bot on the test chain (tests/live/chain), by its own commands and nothing else, as a person and the scheduler
 * type them: npm start with the links of markets and of a group, the money as the coins that a person has, a round in which each of the
 * four agents decides for itself, status, a second round that adds, leaves and enters, a market that settles, what was won is collected,
 * npm stop, and all of the money back. At the end every coin is counted. No money moves, and nothing signed leaves this PC.
 *
 * The AIs are stand-ins (fake-ai.ts). They do what the real ones do: read the prompt, look at every market with the commands that it
 * names, form numbers of their own, plan, run the QUEUE lines as they are printed, and write the report. Only the schedule is made up:
 * tests/schedule.test.ts has the real one.
 *
 * No market is named here. SEER_TEST_LIFE has the links, with a space between them; the first is an ordinary market that is settled in the end,
 * on its first outcome. SHOW=1 prints everything that the commands say.
 */
import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { formatUnits, isAddressEqual, parseUnits, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CHAIN_SHORT, NATIVE_SYMBOL, type ChainId } from "../../src/config.js";
import { COIN, SAVINGS } from "../../src/fund.js";
import { resolveMarkets } from "../../src/market-ref.js";
import type { Executed } from "../../src/queue-file.js";
import { nextCycleAt } from "../../src/records.js";
import { fakeAis } from "../fake-ai.js";
import type { Person } from "./chain/person.js";
import { startTestNet } from "./chain/server.js";
import { say, spending, words } from "./scene.js";

const LINKS = (process.env.SEER_TEST_LIFE ?? "").split(/\s+/).filter(Boolean);
const IDS = ["opus", "fable", "astra", "sol"] as const;
type Id = (typeof IDS)[number];
/** What an agent does with its markets in a round. "up", "down": its number for the first outcome lies over or under the price. */
type Does = "up" | "down" | "add" | "leave" | "group" | "leave one of the group" | "nothing";

/** The mind of a stand-in: JavaScript that fake-ai.ts runs in the folder of the bot. `does`: by agent, what it wants with an ordinary market and with a group. */
const MIND = (does: Record<Id, { market: Does; group: Does }>) => `
const { spawnSync } = process.getBuiltinModule("node:child_process");
const me = process.env.SEER_AGENT, chain = process.env.PASS_CHAIN, dir = path.dirname(report), bankroll = process.env.PASS_CASH;
const prompt = fs.readFileSync(path.join(dir, "prompt.md"), "utf8"), wants = ${JSON.stringify(does)}[me];
const scripts = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8")).scripts, wrote = ["# Report of " + me, ""];
// "npm run <name> -- <arguments>", without npm itself
const run = (line) => {
  const [, name, rest] = /^npm run (\\S+)(?: -- ([^]*))?$/.exec(line), file = scripts[name].split(" ").slice(1), args = (rest ?? "").match(/"[^"]*"|\\S+/g) ?? [];
  const r = spawnSync(process.execPath, [...file, ...args.map((a) => a.replaceAll('"', ""))], { cwd: folder, encoding: "utf8", windowsHide: true });
  console.log("$ " + line + "\\n" + r.stdout + r.stderr + "[exit " + r.status + "]");
  return { out: r.stdout.replaceAll("\\r", ""), status: r.status };
};
const queue = (plan, why, more = "") => {
  const lines = [...plan.matchAll(/^QUEUE    (npm run queue -- .*)$/gm)].map((m) => m[1].replace("<why, in one plain sentence>", why) + more);
  for (const l of lines) wrote.push("- " + (run(l).out.match(/^queued .*$/m)?.[0] ?? "NOT QUEUED"));
  if (!lines.length) wrote.push("- no trade: " + (plan.match(/^NO TRADE.*$/m)?.[0] ?? "nothing is worth it"));
};
run("npm run whoami");
const book = run("npm run portfolio -- --account " + /^- Wallet: .(0x\\w{40})/m.exec(prompt)[1] + " --chain " + chain + " --scope").out;
for (const [, market] of prompt.matchAll(/^ {6}.(0x[0-9a-fA-F]{40}). {3}\\S+$/gm)) {
  const shown = run("npm run market -- " + market + " --chain " + chain).out, price = Number(/^ +0 +"[^"]*" +(?:\\(\\w+\\) +)?([\\d.]+)/m.exec(shown)?.[1]);
  wrote.push("## " + market, "The first outcome costs " + price + ".");
  if (wants.market === "nothing" || !(price > 0)) { wrote.push("- no trade: I see no edge"); continue; }
  if (wants.market === "leave") { wrote.push("- " + (run("npm run queue -- add-unwind " + market + " --chain " + chain + ' --note "I was wrong"').out.match(/^queued .*$/m)?.[0] ?? "nothing to leave")); continue; }
  const own = Math.min(0.97, Math.max(0.03, price + (wants.market === "down" ? -0.25 : 0.25))).toFixed(3);
  queue(run("npm run plan -- " + market + " --chain " + chain + ' --own "0=' + own + '" --weight 0.7 --bankroll ' + bankroll).out, "I say " + own + " and the pools " + price, wants.market === "add" ? " --allow-add" : "");
}
for (const [, link] of prompt.matchAll(/npm run group -- (\\S+) --chain \\d+/g)) {
  const table = run("npm run group -- " + link + " --chain " + chain).out, rows = [...table.matchAll(/^ +(\\d+) {2}"(.+?)" +([\\d.]+) +([\\d.]+)?.*?(0x[0-9a-fA-F]{40})/gm)];
  wrote.push("## " + link, rows.length + " markets");
  if (wants.group === "leave one of the group") { const one = rows.find((r) => book.toLowerCase().includes(r[5].toLowerCase())); if (one) wrote.push("- " + run("npm run queue -- add-unwind " + one[5] + " --chain " + chain + ' --note "enough of this one"').out.match(/^queued .*$/m)?.[0]); continue; }
  if (wants.group !== "group" || !rows.length) { wrote.push("- no trade: I see no edge"); continue; }
  const file = path.join(dir, "numbers.json"), price = (r) => Number(r[4] ?? r[3]);
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(rows.map((r) => [r[1], Number((price(r) + (price(r) < 0.5 ? 0.22 : -0.22)).toFixed(3))]))));
  const more = /--parent-value/.test(table) ? " --parent-value " + (1 / rows.length).toFixed(4) : "";
  queue(run("npm run group -- " + link + " --chain " + chain + ' --numbers "' + file + '" --bankroll ' + bankroll + " --weight 0.7" + more).out, "the pools are off");
}
fs.writeFileSync(report, wrote.join("\\n") + "\\n");
console.log(wrote.join("\\n"));
`;
const ROUND_1: Record<Id, { market: Does; group: Does }> = { opus: { market: "up", group: "nothing" }, sol: { market: "down", group: "nothing" }, fable: { market: "nothing", group: "group" }, astra: { market: "nothing", group: "nothing" } };
const ROUND_2: Record<Id, { market: Does; group: Does }> = { opus: { market: "add", group: "nothing" }, sol: { market: "leave", group: "nothing" }, fable: { market: "nothing", group: "leave one of the group" }, astra: { market: "up", group: "nothing" } };
const NOTHING = Object.fromEntries(IDS.map((id) => [id, { market: "nothing", group: "nothing" }])) as Record<Id, { market: Does; group: Does }>;

test("the whole life of the bot: from npm start to the money back", { timeout: 6 * 3600_000, skip: LINKS.length ? false : "name the markets in SEER_TEST_LIFE" }, async (t) => {
  const [first] = await resolveMarkets(LINKS[0]), home = first.chainId, net = await startTestNet();
  const told: string[] = [], note = (text: string) => (told.push(text), console.log("@ " + text));
  try {
    const bot = await net.bot({ chain: home }), at = (...p: string[]) => path.join(bot.folder, ...p), person = privateKeyToAccount(generatePrivateKey()).address;
    // an installation that has just been made: no wallet, no settings, and AIs that are found like the real ones
    for (const k of ["PRIVATE_KEY", "LIQUIDITY_WALLET", "BOT_MODE", "CHAIN_ID"]) delete bot.env[k];
    copyFileSync(fileURLToPath(new URL("../../.env.example", import.meta.url)), at(".env.example"));
    const ai = fakeAis(at("ai"), { claude: { version: "999.0.0" }, codex: { version: "999.0.0" }, work: "script", script: MIND(ROUND_1) }), { HOME: _h, USERPROFILE: _u, ...theirs } = ai.env;
    for (const k of Object.keys(bot.env)) if (/^path$/i.test(k)) delete bot.env[k];
    Object.assign(bot.env, theirs);
    bot.write("src/schedule.ts", `import { existsSync, rmSync, writeFileSync } from "node:fs";
const task = ${JSON.stringify(at("the-task"))};
export const ON_WINDOWS = true;
export const turnScheduleOn = (): { trouble?: string; plain?: boolean } => (writeFileSync(task, ""), {});
export const turnScheduleOff = (): string | undefined => void rmSync(task, { force: true });
export const scheduleNow = (): { on: boolean; next?: Date; last?: Date } | undefined => ({ on: existsSync(task) });
`);
    const run = async (name: string, args: string[], status: number | number[] = 0, o: Person & { minutes?: number } = {}) => {
      const r = await bot.run(name, args, { minutes: 90, ...o }), line = "npm " + (name === "src/start.ts" ? "start" : "run " + name) + (args.length ? " -- " + args.join(" ") : "");
      if (process.env.SHOW) console.log("\n$ " + line + "   (exit " + r.status + ", " + r.seconds.toFixed(0) + " s)\n" + r.out);
      note(line + "   exit " + r.status + ", " + r.seconds.toFixed(0) + " s");
      assert.ok([status].flat().includes(r.status!), line + " ended with " + r.status + "\n" + r.out);
      assert.doesNotMatch(r.out, /^ +at .+:\d+:\d+\)?$/m, "no stack trace");
      return r.out.replaceAll("\r", "");
    };

    // ---------------------------------------------------------------- npm start
    const began = await run("src/start.ts", ["--market", ...LINKS]);
    assert.equal((began.match(/^ {2}ok {3}/gm) ?? []).length, LINKS.length, began);
    const wallet = Object.fromEntries(IDS.map((id) => [id, JSON.parse(readFileSync(at("agents", id, "agent.json"), "utf8")).wallet])) as Record<Id, Address>;
    assert.equal(new Set(Object.values(wallet)).size, 4);
    const list = (JSON.parse(readFileSync(at("markets.json"), "utf8")) as { markets: Array<{ chain: ChainId; address: Address; group?: object }> }).markets, chains = [...new Set(list.map((m) => m.chain))];
    note("on the list: " + list.length + " markets on " + chains.map((c) => CHAIN_SHORT[c]).join(" and "));

    // ---------------------------------------------------------------- the money, as it asks for it
    const asks = began.slice(began.search(/^To start trading, send/m)).split("\n").filter((l) => /send each wallet|^ {2}- /.test(l)).join(" ").replace(/\([^)]*\)/g, "");
    const parts = [...asks.matchAll(/([\d.]+) (\w+) on (\w+)/g)].map(([, amount, symbol, on]) => ({ amount, symbol, chain: chains.find((c) => CHAIN_SHORT[c] === on)! }));
    assert.ok(parts.length && parts.every((p) => p.chain), "what it asks for: " + began);
    note("it asks for, for each wallet: " + parts.map((p) => p.amount + " " + p.symbol + " on " + CHAIN_SHORT[p.chain]).join(", "));
    for (const id of IDS) for (const p of parts) await net.fund(p.chain, wallet[id], p.symbol === NATIVE_SYMBOL[p.chain] ? { gas: p.amount } : { cash: p.amount, token: COIN[p.chain].address });
    /** what a wallet has, in the coins of a person and in everything else */
    const has = async (c: ChainId, w: Address) => {
      const all = await net.holdings(c, w), of = (x?: Address) => Number(formatUnits(all.find((h) => x && isAddressEqual(h.token, x))?.amount ?? 0n, all.find((h) => x && isAddressEqual(h.token, x))?.decimals ?? 18));
      const savings = of(SAVINGS[c].address), rate = Number(formatUnits((await net.read(c, SAVINGS[c].address, "convertToAssets(uint256) returns (uint256)", ["1000000000000000000"]).catch(() => 10n ** 18n)) as bigint, 18));
      const native = Number(formatUnits(await (await net.chain(c)).balance(w), 18)), coin = of(COIN[c].address);
      return { native, coin, savings, dollars: (c === 100 ? native : 0) + coin + savings * rate, others: all.filter((h) => h.amount > parseUnits("0.0005", h.decimals) && ![COIN[c].address, SAVINGS[c].address].some((x) => x && isAddressEqual(x, h.token))) };
    };
    const ledger = async (what: string) => {
      const now = {} as Record<Id, number>;
      for (const id of IDS) {
        const each = await Promise.all(chains.map((c) => has(c, wallet[id])));
        now[id] = each.reduce((a, h) => a + h.dollars, 0);
        note("  " + what + "  " + id.padEnd(6) + chains.map((c, i) => CHAIN_SHORT[c] + ": " + [say(each[i].native) + " " + NATIVE_SYMBOL[c], ...(COIN[c].address ? [say(each[i].coin) + " " + COIN[c].symbol] : []), say(each[i].savings) + " " + SAVINGS[c].symbol, each[i].others.length + " other tokens"].join(", ")).join("; "));
      }
      return now;
    };
    const sent = await ledger("sent");
    const enough = await run("src/start.ts", []);
    assert.doesNotMatch(enough, /To start trading, send/, "what it asked for is enough");
    assert.match(enough, /Ready to trade: .*A round begins now/);

    // ---------------------------------------------------------------- the rounds
    const executed = (id: Id): Executed[] => { const f = at("agents", id, ".queue", "executed.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Executed) : []; };
    const reports = () => IDS.flatMap((id) => (existsSync(at("agents", id, ".passes")) ? readdirSync(at("agents", id, ".passes")).filter((d) => existsSync(at("agents", id, ".passes", d, "report.md"))).map((d) => id + " " + d) : []));
    const seen = Object.fromEntries(IDS.map((id) => [id, 0])) as Record<Id, number>;
    /** The scheduler starts a round. Every trade that it sent is over, and what was written down as spent is what left the wallets. */
    const round = async (n: number, does: Record<Id, { market: Does; group: Does }>) => {
      ai.set({ script: MIND(does) });
      const before = reports().length, was = Object.fromEntries(IDS.map((id) => [id, spending(at("agents", id))])) as Record<Id, ReturnType<typeof spending>>;
      const out = await run("cycle", ["--execute", "--scheduled"]);
      assert.equal(reports().length - before, 4 * chains.length, "a report of every agent for every chain\n" + out);
      for (const id of IDS) {
        const all = executed(id), these = all.slice(seen[id]), now = spending(at("agents", id));
        seen[id] = all.length;
        for (const i of these) note("  round " + n + "  " + id.padEnd(6) + (i.kind ?? "trade").padEnd(7) + CHAIN_SHORT[i.chain as ChainId] + " " + i.market.slice(0, 10) + (i.kind === "trade" || !i.kind ? "  outcome " + i.outcome + " " + i.route + " " + i.size : "") + "  " + i.status + (i.reason ? ": " + i.reason : ""));
        assert.deepEqual(these.filter((i) => i.status !== "done").map((i) => i.id + " " + i.status + " " + i.reason), [], "every one of them went through");
        const fees = now.fees.slice(was[id].fees.length).reduce((a, f) => a + f.usd, 0);
        if (these.length) note("  round " + n + "  " + id.padEnd(6) + "written down as spent: $" + say(now.dollars - was[id].dollars) + " for trades, $" + say(fees) + " for the network");
        const pending = at("agents", id, ".queue", "pending.jsonl");
        assert.equal(existsSync(pending) ? readFileSync(pending, "utf8").trim() : "", "", id + " has nothing left in its queue");
      }
      assert.equal(await run("cycle", ["--execute", "--scheduled"]), "", "half an hour later there is nothing to do");
      const status = await run("status", []);
      if (!process.env.SHOW) console.log(status.replace(/^/gm, "    "));
      await ledger("after round " + n);
      return status;
    };
    await round(1, ROUND_1);
    const held = async (id: Id) => (await Promise.all(chains.map((c) => has(c, wallet[id])))).reduce((a, h) => a + h.others.length, 0);
    assert.deepEqual((await Promise.all(IDS.map(held))).map((n) => n > 0), [true, true, false, true], "Opus, Fable and Sol hold something, and Astra does not");
    /** To where the next round begins, and no further: the dollar prices of the chains stand still meanwhile, and one that is 48 hours old is none. */
    const toNextRound = () => net.jump(nextCycleAt(new Date(net.now() * 1000)).getTime() / 1000 - net.now() + 60);
    toNextRound();
    await round(2, ROUND_2);

    // ---------------------------------------------------------------- a market settles, and the next round collects
    const pays = await net.settle(home, first.address, "0");
    note("the market " + first.address + " is settled: its outcomes pay " + pays.join(", "));
    toNextRound();
    await round(3, NOTHING);
    const redeemed = IDS.flatMap((id) => executed(id).filter((i) => i.kind === "redeem"));
    assert.ok(redeemed.length, "what was won was collected by itself");
    // a losing token pays nothing for ever, and no command names it as something that is held
    assert.doesNotMatch((await run("wallet", [])).split("\n").filter((l) => l.includes(first.address)).join("\n"), /npm run (unwind|redeem)/, "nothing of the settled market is left to collect");

    // ---------------------------------------------------------------- npm stop, and all of the money back
    await run("stop", []);
    assert.equal(await run("cycle", ["--execute", "--scheduled"]), "", "a stopped bot does nothing");
    let out = await run("wallet", ["withdraw", "--to", person], [0, 1], { answers: ["SEND"] });
    // what is still in the markets: with the commands that it names, as long as they bring something. The money for fees goes last
    for (let came = true; came; ) {
      came = false;
      for (const [, name, args] of out.matchAll(/npm run (unwind|redeem) -- (0x\S+ .*)$/gm)) {
        const r = await run(name, words(args), [0, 3]), said = /^(brought back|redeemed|NO WAY OUT|Nothing).*$/m.exec(r)?.[0] ?? r.trim().split("\n").at(-1)!;
        note("  " + said);
        came ||= /^(brought back|redeemed)/.test(said);
      }
      out = await run("wallet", ["withdraw", ...(came ? [] : ["--all"]), "--to", person], [0, 1], { answers: ["SEND"] });
    }
    const left = await ledger("at the end"), back = await Promise.all(chains.map((c) => has(c, person)));
    note("the person has " + chains.map((c, i) => CHAIN_SHORT[c] + ": " + say(back[i].native) + " " + NATIVE_SYMBOL[c] + (COIN[c].address ? " and " + say(back[i].coin) + " " + COIN[c].symbol : "")).join("; "));
    for (const b of back) assert.deepEqual([b.savings, b.others.length], [0, 0], "the person gets back only coins that they know");
    const all = (x: Record<Id, number>) => Object.values(x).reduce((a, b) => a + b, 0), home_ = back.reduce((a, b) => a + b.dollars, 0);
    note("IN ALL, in dollars: sent " + say(all(sent)) + ", back " + say(home_) + ", left in the wallets " + say(all(left)) + ", so trading and the network cost " + say(all(sent) - home_ - all(left)));
    assert.ok(all(left) < 0.25, "nothing worth mentioning is left in the wallets");

    // ---------------------------------------------------------------- the same from the chain itself: every transaction of these wallets, one by one
    for (const c of chains) {
      const chain = await net.chain(c), mine = chain.txs.filter((x) => IDS.some((id) => isAddressEqual(x.from, wallet[id]))), fee = mine.reduce((a, x) => a + (x.gasUsed ?? 0n) * (x.price ?? 0n) + (x.dataFee ?? 0n), 0n);
      note(CHAIN_SHORT[c] + ": " + mine.length + " transactions of the agents, " + mine.filter((x) => !x.ok).length + " of them failed, fees " + formatUnits(fee, 18) + " " + NATIVE_SYMBOL[c]);
      const gave = 4 * parts.filter((p) => p.chain === c && p.symbol === NATIVE_SYMBOL[c]).reduce((a, p) => a + Number(p.amount), 0), i = chains.indexOf(c);
      if (c !== 100) {
        // here the coin of the chain only pays for fees, so it has to come out to the last bit
        const rest = back[i].native + (await Promise.all(IDS.map((id) => has(c, wallet[id])))).reduce((a, h) => a + h.native, 0);
        assert.ok(Math.abs(gave - rest - Number(formatUnits(fee, 18))) < 0.000001, "sent " + gave + ", left " + rest + ", fees " + formatUnits(fee, 18));
        const inFees = IDS.flatMap((id) => spending(at("agents", id)).fees.filter((f) => f.chain === c)).reduce((a, f) => a + (f.coin ?? 0), 0);
        note(CHAIN_SHORT[c] + ": of these fees the bot has written down " + say(inFees) + " " + NATIVE_SYMBOL[c]);
      }
    }
  } finally {
    await net.stop();
    if (told.length) t.diagnostic(told.length + " lines of protocol");
  }
});
