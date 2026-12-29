/**
 * Many markets at once, really done: `group` on a contest that runs now, its trades sent one after the other as it prints them, and
 * everything sold and put together again until it is money, on the test chain (tests/live/chain). After every step the protocol (the
 * lines with @) says what the wallet holds on each level.
 *
 *   SHOW=1 node node_modules/tsx/dist/cli.mjs --test tests/live/group.live.ts          20 to 50 minutes
 *
 * The contest and the session of Foresight were open on 27 December 2026. When they are over, put those in their place that run then.
 * The opportunity is over: that scene stands on 19 December 2026.
 */
import "../../src/env.js";
import assert from "node:assert/strict";
import { formatUnits, isAddressEqual, type Address } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { SEER_ADDRESSES } from "../../src/config.js";
import { resolveMarkets } from "../../src/market-ref.js";
import { DUST, readPath } from "../../src/path.js";
import { near, say, scene, words, type Scene } from "./scene.js";

const CONTEST = "https://deep.seer.pm/contests/round3", ROOT: Address = "0x37ab5CbEee3A32289430e5D38B914Ec7F580FD87";
/** Two of the first bundle, one of the second and two of the third, and how far the agent's number is from the price. */
const BETS: Array<[Address, number]> = [["0x5D6A571b0f663C33831E6f81DD3C3f554eca188B", -0.3], ["0xB533d9B1bECB3EE98820eE2342fBC9A062c296ca", -0.3], ["0x293a1858e689c117708e509770b283f281bBf6CB", 0.2], ["0xA1Cc3bd62AEa7b21547f327eD20e18d8B92d89D4", 0.17], ["0x5285cd403845C358140c87F75488AEC1AAF1A1F2", -0.3]];
/** What a repository's own token is expected to pay when nobody knows which ones are chosen: they share one sUSDS. */
const EACH = "0.0102";

/** The trades of a plan as they are typed, and what each of them says about the money. Every one has a line for the queue, too. */
function tradesOf(plan: string): Array<{ line: string[]; money: string }> {
  const lines = [...plan.matchAll(/^TRY {6}npm run trade -- (.*) --dry-run\s*$/gm)].map((m) => words(m[1])), money = [...plan.matchAll(/^MONEY {4}(.*(?:\n {9}.*)*)/gm)].map((m) => m[1]);
  assert.ok(lines.length > 1 && (plan.match(/^QUEUE {4}npm run queue -- add .*$/gm) ?? []).length === lines.length, "several trades, and a line for the queue with each\n" + plan);
  return lines.map((line, i) => ({ line, money: money[i] }));
}

/** What the wallet has of the money, of the contest's first market, of its bundles and of the markets with the bets. */
async function balances(s: Scene): Promise<{ cash: number; text: string; left: number }> {
  const client = getPublicClient(10), paths = await Promise.all(BETS.map(([m]) => readPath(client, 10, m))), held = await s.net.holdings(10, s.bot.address), of = (token: Address) => held.find((h) => isAddressEqual(h.token, token))?.amount ?? 0n;
  const [root] = paths[0].levels, bundles = [...new Map(paths.map((p) => [p.levels[1].market, p.levels[1]])).values()], amount = (x: bigint) => say(Number(formatUnits(x, 18)));
  const some = (tokens: readonly Address[], name: (i: number) => string) => tokens.flatMap((t, i) => (of(t) > DUST ? [amount(of(t)) + " " + name(i)] : [])).join(", ") || "nothing";
  const lines = [
    "money: " + amount(of(paths[0].collateral)) + " sUSDS",
    "first market: " + some(root.tokens, (i) => root.outcomes[i]),
    ...bundles.map((b) => root.outcomes[b.parentSlot!] + ": " + ((has) => (has.length ? has.length + " of " + b.tokens.length + " tokens, from " + amount(has.reduce((a, x) => (x < a ? x : a))) + " to " + amount(has.reduce((a, x) => (x > a ? x : a))) : "nothing"))(b.tokens.map(of).filter((x) => x > DUST))),
    ...paths.map((p) => p.levels[1].outcomes[p.levels[2].parentSlot!] + ": " + some(p.levels[2].tokens, (i) => p.levels[2].outcomes[i])),
  ];
  const left = held.filter((h) => !isAddressEqual(h.token, paths[0].collateral)).reduce((a, h) => a + (h.amount > DUST ? 1 : 0), 0);
  return { cash: Number(formatUnits(of(paths[0].collateral), 18)), text: lines.join("\n@     "), left };
}

scene("a contest two markets deep: one table, one plan, every trade of it sent, and out again to the money", 10, async (s) => {
  const markets = await resolveMarkets(CONTEST);
  assert.ok(markets.length > 50, "the contest is over: put another one here");
  s.list(markets.map(({ chainId, address, group }) => ({ ref: CONTEST, chain: chainId, address, group })));
  const step = async (what: string) => {
    const b = await balances(s);
    s.note(what + "\n@     " + b.text);
    return b;
  };
  const start = await step("BEFORE ANYTHING"), table = (await s.run("group", [CONTEST, "--account", "me"])).out;
  assert.match(table, new RegExp('^GROUP .*: ' + markets.length + " markets on Optimism, in sUSDS\\.$", "m"));
  assert.match(table, /^WALLET {3}200 sUSDS, 1 ETH for fees\. It holds nothing of these markets\.$/m);

  // the numbers stand against the prices of this moment: whatever these are, there is something to do
  const numbers: Record<string, number> = {};
  for (const [market, off] of BETS) {
    const row = new RegExp("^ +(\\d+) {2}\"([^\"]+)\" +[\\d.]+ +([\\d.]+) .*" + market, "m").exec(table);
    assert.ok(row, "no line for " + market);
    numbers[row[2]] = Number(Math.min(0.98, Math.max(0.02, Number(row[3]) + off)).toFixed(3));
  }
  s.bot.write("numbers.json", JSON.stringify(numbers, null, 1));
  s.note("numbers.json: " + JSON.stringify(numbers));
  const typed = [CONTEST, "--numbers", "numbers.json", "--bankroll", "100", "--weight", "0.6", "--parent-value", EACH, "--unit-value", EACH, "--account", "me"], plan = (await s.run("group", typed)).out;
  const trades = tradesOf(plan), needs = Number(/ at most ([\d.]+) sUSDS out of the wallet/.exec(plan)?.[1]);
  s.note(plan.match(/^PLAN .*$/m)![0]);
  assert.doesNotMatch(plan, /not on the bot's list/);

  let made = 0, now = start;
  for (const [i, { line, money }] of trades.entries()) {
    const tried = (await s.run("trade", [...line, "--dry-run"])).out, before = now.cash;
    assert.match(tried, /^DRY RUN {2}Nothing was sent\./m);
    const { out } = await s.run("trade", [...line, "--yes"]), fresh = Number(/^MONEY {4}([\d.]+) sUSDS of new money leaves the wallet/m.exec(out)?.[1] ?? 0), done = /^DONE .*$/m.exec(out)?.[0];
    assert.ok(done, out);
    now = await step("TRADE " + (i + 1) + " of " + trades.length + ": npm run trade -- " + line.join(" ") + " --yes\n@     " + done);
    const said = Number(/^([\d.]+) sUSDS of new money/.exec(money.replace("After the trades above, ", ""))?.[1] ?? 0);
    near(fresh, said, "new money of trade " + (i + 1) + " as the plan said it");
    near(before - now.cash, fresh, "what left the wallet");
    made += fresh;
  }
  near(made, needs, "all of them together");
  near(start.cash - now.cash, needs, "out of the wallet in the end");

  // whoever asks again sees what is there, and is not told to buy the same once more
  const after = (await s.run("group", [CONTEST, "--account", "me"])).out;
  for (const { line } of trades) assert.match(after, new RegExp("^ +\\d+ .*\\d (DOWN|UP).*" + line[0], "m"), "held, in the table");
  assert.match(after, /It has tokens of the markets above them: npm run portfolio shows those\./);
  const again = (await s.run("group", typed)).out;
  s.note("THE SAME PLAN AGAIN: " + (/^PLAN.*$/m.exec(again)?.[0] ?? again));
  const book = (await s.run("portfolio", ["--chain", "10"])).out;
  s.note("PORTFOLIO: " + (/^ALL OF IT CLOSED NOW.*$/m.exec(book)?.[0] ?? "no sum"));

  for (const [i, market] of [...new Set(trades.map((t) => t.line[0]))].entries()) {
    const before = now.cash, { out } = await s.run("unwind", [market, "--chain", "10", "--expect-account", "me", "--yes"]);
    now = await step("WAY OUT " + (i + 1) + ": npm run unwind -- " + market + " --chain 10 --expect-account me --yes\n@     " + (/^brought back.*$/m.exec(out)?.[0] ?? "brought nothing back yet"));
    const back = Number(/^brought back ([\d.]+) sUSDS/m.exec(out)?.[1] ?? 0);
    assert.ok(Math.abs(back - (now.cash - before)) < 0.0001, "it said " + back + " and " + (now.cash - before) + " came");
  }
  s.note("IN ALL: " + say(start.cash - now.cash) + " sUSDS less than before, of " + say(needs) + " that were used, and " + now.left + " kinds of tokens left");
  assert.ok(start.cash - now.cash < 0.1 * needs, "nearly everything came back: " + (start.cash - now.cash));
  const over = (await s.run("unwind", [ROOT, "--chain", "10", "--expect-account", "me", "--yes"], [0, 3])).out;
  await step("THE FIRST MARKET ITSELF: npm run unwind -- " + ROOT + " --chain 10 --expect-account me --yes\n@     " + (/^(brought back|NO WAY OUT|Nothing).*$/m.exec(over)?.[0] ?? over.split("\n")[0]));
}, { gas: "1", cash: "200" }); // prettier-ignore

/** For the protocol: the money, and how many other kinds of tokens there are. Returns the money. */
const purse = (s: Scene) => async (what: string): Promise<number> => {
  const cash = await s.cash(), others = (await s.net.holdings(100, s.bot.address)).filter((h) => h.amount > DUST && !isAddressEqual(h.token, SEER_ADDRESSES[100].Collateral)).length;
  s.note(what + "\n@     money: " + say(cash) + " sDAI, and " + (others || "no") + " other kinds of tokens");
  return cash;
};
const tookOut = (plan: string) => Number(/ at most ([\d.]*\d) sDAI out of the wallet/.exec(plan)?.[1]);

const SESSION = "https://foresight.kleros.io/market/0xc6cb4ceee4cf1cc76967a5381e3eec45f6cbc870";

/** The session as it stands on the bot's list, and the plan for it: a trade in each of its markets, all paid with one set of the market above. */
async function session(s: Scene) {
  const markets = await resolveMarkets(SESSION);
  assert.ok(markets.length > 1, "the session is over: put another one here");
  s.list(markets.map(({ chainId, address, group }) => ({ ref: SESSION, chain: chainId, address, group })));
  const step = purse(s), start = await step("BEFORE ANYTHING"), table = (await s.run("group", [SESSION, "--account", "me"])).out;
  assert.match(table, new RegExp("^GROUP .*: " + markets.length + " markets on Gnosis, in sDAI\\.$", "m"));
  assert.doesNotMatch(table, /^IN ALL/m, "these are bets of their own, not parts of one");

  // each number stands on the other side of the price than the half of the range does
  const rows = [...table.matchAll(/^ +(\d+) {2}"(.+?)" +[\d.]+ +([\d.]+) .*0x[0-9a-fA-F]{40}/gm)], numbers = Object.fromEntries(rows.map(([, n, , up]) => [n, Number((Number(up) + (Number(up) < 0.5 ? 0.22 : -0.22)).toFixed(3))]));
  assert.equal(rows.length, markets.length, table);
  s.bot.write("session.json", JSON.stringify(numbers));
  const typed = [SESSION, "--numbers", "session.json", "--bankroll", "20", "--weight", "0.6", "--parent-value", (1 / markets.length).toFixed(4), "--account", "me"], plan = (await s.run("group", typed)).out, trades = tradesOf(plan), needs = tookOut(plan);
  s.note("npm run group -- " + typed.slice(0, -2).join(" ") + ", session.json: " + JSON.stringify(numbers) + "\n@     " + plan.match(/^PLAN .*$/m)![0]);
  assert.equal(new Set(trades.map((t) => t.line[0])).size, markets.length, "a trade in each of them");
  const alone = trades.reduce((sum, { line }) => sum + Number(line[line.indexOf("--size") + 1]), 0);
  assert.ok(needs < 0.75 * alone, "one set of the market above serves all of them: " + needs + " and not " + alone);
  return { step, start, plan, trades, needs };
}

scene("a session of Foresight: a market for each case, one set of the market above for all of them, and out again", 100, async (s) => {
  const { step, start, trades, needs } = await session(s);
  let now = start;
  for (const [i, { line, money }] of trades.entries()) {
    const { out } = await s.run("trade", [...line, "--yes"]), before = now;
    now = await step("TRADE " + (i + 1) + " of " + trades.length + ": npm run trade -- " + line.join(" ") + " --yes\n@     " + /^DONE .*$/m.exec(out)![0]);
    near(before - now, Number(/^(?:After the trades above, )?([\d.]+) sDAI of new money/.exec(money)?.[1] ?? 0), "new money of trade " + (i + 1) + " as the plan said it");
  }
  near(start - now, needs, "all of them together");

  for (const [i, { line: [market] }] of trades.entries()) {
    const { out } = await s.run("unwind", [market, "--chain", "100", "--expect-account", "me", "--yes"]);
    now = await step("WAY OUT " + (i + 1) + ": npm run unwind -- " + market + " --chain 100 --expect-account me --yes\n@     " + (/^brought back.*$/m.exec(out)?.[0] ?? "brought nothing back yet"));
  }
  s.note("IN ALL: " + say(start - now) + " sDAI less than before, of " + say(needs) + " that were used");
  assert.ok(start - now < 0.1 * needs, "nearly everything came back: " + (start - now));
}, { cash: "50" }); // prettier-ignore

scene("the same session through the queue: the printed lines word for word, and it sends them in their order", 100, async (s) => {
  const { step, start, plan, trades, needs } = await session(s), lines = [...plan.matchAll(/^QUEUE {4}npm run queue -- (.*)$/gm)].map((m) => m[1].replace("<why, in one plain sentence>", "a test"));
  for (const line of lines) {
    const { out } = await s.run("queue", words(line));
    s.note("npm run queue -- " + line + "\n@     " + /^queued .*$/m.exec(out)?.[0]);
    assert.match(out, /^queued /m);
  }
  const { out } = await s.run("queue", ["execute", "--yes"]), sent = [...out.matchAll(/^ {2}running {2}npm run trade -- (0x[0-9a-fA-F]{40})/gm)].map((m) => m[1]);
  assert.deepEqual(sent, trades.map((t) => t.line[0]), "in the order of the plan\n" + out);
  const list = (await s.run("queue", ["list"])).out, done = (list.match(/\bdone\b/g) ?? []).length, now = await step("npm run queue -- execute --yes: " + sent.length + " trades\n@     " + done + " of them are done");
  assert.equal(done, trades.length, list);
  near(start - now, needs, "what the plan said for all of them together");
}, { cash: "50" }); // prettier-ignore

const OPPORTUNITY = "https://opportunity.seer.pm/markets/100/0x721D26f77e9d0Cc25B540af979C5e8e0A8f2B96a";
scene("an opportunity in three markets: numbers for options in two of them, one limit for both trades, and out again", 100, async (s) => {
  const parts = await resolveMarkets(OPPORTUNITY);
  assert.equal(parts.length, 3);
  s.list(parts.map(({ chainId, address, group }) => ({ ref: OPPORTUNITY, chain: chainId, address, group })));
  const step = purse(s), start = await step("BEFORE ANYTHING"), table = (await s.run("group", [OPPORTUNITY, "--account", "me"])).out;
  assert.match(table, /^IN ALL {3}Only one of the options of all parts can win, so all of them together are one bet with one limit\./m);

  // the dearest option of the second part and that of the third, each for more than its price
  const options = [...table.matchAll(/^ +(\d+) {2}"(.*)" +([\d.]+) +(\d)\s*$/gm)].map(([, n, name, price, part]) => ({ n, name, price: Number(price), part })), numbers: Record<string, number> = {};
  for (const part of ["2", "3"]) {
    const [top] = options.filter((o) => o.part === part).sort((a, b) => b.price - a.price);
    numbers[top.n] = Number((top.price + 0.25).toFixed(3));
    s.note("option " + top.n + " " + JSON.stringify(top.name) + " of part " + part + ": the pools say " + top.price + ", the agent " + numbers[top.n]);
  }
  s.bot.write("options.json", JSON.stringify(numbers));
  // 5.5% of 20 is the limit for one question here, however many markets it has. Each trade by itself would take 0.6, and what the first one leaves is still enough for a trade ($0.50)
  const typed = [OPPORTUNITY, "--numbers", "options.json", "--bankroll", "20", "--max-per-root", "0.055", "--weight", "0.6", "--account", "me"], plan = (await s.run("group", typed)).out, trades = tradesOf(plan), said = plan.match(/^PLAN .*$/m)![0];
  s.note("npm run group -- " + typed.slice(0, -2).join(" ") + "\n@     " + said);
  assert.equal(new Set(trades.map((t) => t.line[0])).size, 2, "a trade in each of the two markets");
  const sums = (text: string) => / at most ([\d.]*\d) sDAI out of the wallet and can lose ([\d.]*\d)/.exec(text)!.map(Number), [, needs, lose] = sums(said);
  assert.ok(lose > 0.9 && lose < 1.101, said);

  let now = start;
  for (const [i, { line }] of trades.entries()) {
    const { out } = await s.run("trade", [...line, "--yes"]);
    now = await step("TRADE " + (i + 1) + " of " + trades.length + ": npm run trade -- " + line.join(" ") + " --yes\n@     " + /^DONE .*$/m.exec(out)![0]);
  }
  near(start - now, needs, "all of them together");
  // what is held in one of the markets counts for all of them
  const more = (await s.run("group", typed)).out, further = /^PLAN .*$/m.exec(more)?.[0];
  s.note("THE SAME PLAN AGAIN: " + (further ?? /^NO TRADE.*$/m.exec(more)?.[0] ?? more) + "\n@     " + /^.* can be lost already .*$/m.exec(more)?.[0].trim());
  assert.ok(lose + (further ? sums(further)[2] : 0) < 1.101, more);

  for (const [i, { line: [market] }] of trades.entries()) {
    const { out } = await s.run("unwind", [market, "--chain", "100", "--expect-account", "me", "--yes"]);
    now = await step("WAY OUT " + (i + 1) + ": npm run unwind -- " + market + " --chain 100 --expect-account me --yes\n@     " + /^brought back.*$/m.exec(out)![0]);
  }
  s.note("IN ALL: " + say(start - now) + " sDAI less than before, of " + say(needs) + " that were used");
  assert.ok(start - now < 0.15 * needs, "nearly everything came back: " + (start - now));
}, { cash: "50", at: 49869090n }); // prettier-ignore
