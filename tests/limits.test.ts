import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

// a ledger of its own, and limits of its own, before the module reads them
const dir = mkdtempSync(path.join(os.tmpdir(), "seer-limits-"));
const ledger = path.join(dir, "of-one-agent", "spend.jsonl");
Object.assign(process.env, { SEER_SPEND_LEDGER: ledger, SEER_BOT_HOME: path.join(dir, "keys"), BOT_MODE: "" });
const { dollars, noRoom, overLimit, recordSpend, spendStands, spentLastDay, spentText, takeBackSpend } = await import("../src/limits.js");
const { limits } = await import("../src/settings.js");
const { atOnce } = await import("./at-once.js");

test.after(() => rmSync(dir, { recursive: true, force: true }));
test.beforeEach(() => {
  process.env.MAX_TRADE = "5";
  process.env.MAX_DAILY = "12";
  rmSync(ledger, { force: true });
});
const spend = (usd: number) => recordSpend({ chain: 100, market: "0x1", route: "direct", size: 1, usd });

test("a trade that spends more dollars than MAX_TRADE is refused", () => {
  assert.equal(overLimit(5), undefined);
  assert.equal(overLimit(5.01), "this trade spends $5.01, over the limit of $5 a trade (MAX_TRADE).");
  assert.match(overLimit(5.0001) ?? "", /spends \$5\.01, over the limit of \$5 /, "never said to spend exactly the limit");
});

test("MAX_DAILY counts the dollars of the last 24 hours", () => {
  assert.equal(spentLastDay(), 0);
  spend(5);
  spend(4);
  assert.equal(spentLastDay(), 9);
  assert.equal(overLimit(3), undefined, "9 + 3 = 12 is still within 12");
  assert.equal(overLimit(3.5), "trades in the last 24 hours spent $9.00, and $3.50 more would pass the limit of $12 a day (MAX_DAILY).");
  // a day later the same spending no longer counts
  assert.equal(spentLastDay(Date.now() + 24 * 3600_000 + 1000), 0);
});

test("a person hears what was spent, and never that money was which is only counted because a run could not save what its trades cost", () => {
  const of = () => spentText(), held = (usd: number, hoursAgo = 1) => appendFileSync(ledger, JSON.stringify({ at: new Date(Date.now() - hoursAgo * 3600_000).toISOString(), chain: 0, market: "", route: "held for the trades of this run until they are written down", size: 0, usd }) + "\n");
  assert.equal(of(), "spent in the last 24 hours: nothing of $12");
  spend(2.165);
  assert.equal(of(), "spent in the last 24 hours: $2.17 of $12");
  held(4, 25);
  assert.equal(of(), "spent in the last 24 hours: $2.17 of $12", "after a day nothing of it counts");
  held(5);
  assert.equal(of(), "spent in the last 24 hours: at most $7.17 of $12. An earlier run could not save what its trades cost, so the most that it can be is counted for a day: $5.00");
  assert.equal(overLimit(5), "trades in the last 24 hours spent $7.17, and $5.00 more would pass the limit of $12 a day (MAX_DAILY).", "and the limit goes by all of it");
});

test("spending that never happened is taken back by a line of its own, once, and no line is ever changed", () => {
  const lines = () => readFileSync(ledger, "utf8").trim().split("\n");
  spend(5);
  spend(4);
  const before = lines(), [first] = before.map((l) => JSON.parse(l));
  takeBackSpend(first.id);
  takeBackSpend(first.id);
  takeBackSpend("nobody knows this one");
  assert.deepEqual([lines().slice(0, 2), lines().length, spentLastDay()], [before, 3, 4]);
  assert.equal(overLimit(5), undefined, "4 + 5 is within 12 again");
  const undone = JSON.parse(lines()[2]);
  assert.deepEqual([undone.usd, undone.size, undone.undoes, undone.market], [0, 0, first.id, "0x1"], "a version that does not know `undoes` reads a trade of $0, and goes on counting the other line");
  // the cloud joins two versions of the file, and the order of the lines is then anybody's
  writeFileSync(ledger, [lines()[2], ...before].join("\n") + "\n");
  assert.equal(spentLastDay(), 4);
  assert.notEqual(first.id, JSON.parse(before[1]).id);
});

test("one wallet has one limit for a day, in however many copies of the folder it is, and also when the record of one is gone", () => {
  const key = generatePrivateKey(), wallet = privateKeyToAccount(key).address, over = /^trades in the last 24 hours spent \$9\.00, and \$4\.00 more would pass the limit/;
  const said = () => readFileSync(ledger, "utf8");
  Object.assign(process.env, { PRIVATE_KEY: key, LIQUIDITY_WALLET: wallet });
  try {
    spend(5);
    const copied = said(); // somebody copies the folder now
    spend(4);
    const first = said();
    assert.deepEqual([spentLastDay(), first.trim().split("\n").length], [9, 2], "what is written down in two places counts once");
    writeFileSync(ledger, copied);
    assert.match(overLimit(4) ?? "", over, "in the copy");
    assert.throws(() => spend(4), { message: over });
    rmSync(ledger);
    assert.match(overLimit(4) ?? "", over, "the record is gone");
    spend(3);
    const of = (text: string) => JSON.parse(text.trim().split("\n").at(-1)!).id as string;
    takeBackSpend(of(said()));
    assert.equal(spentLastDay(), 9, "what never happened is taken back in both");
    writeFileSync(ledger, first + JSON.stringify({ at: new Date().toISOString(), chain: 100, market: "0x1", route: "direct", size: 0, usd: 0, undoes: of(first) }) + "\n");
    assert.equal(spentLastDay(), 9, "one of the two alone does not take a trade back");
    writeFileSync(ledger, first.replaceAll('"usd":5', '"usd":1'));
    assert.equal(spentLastDay(), 9, "and where they differ, the more of the two counts");
    // another wallet has a limit of its own
    const other = generatePrivateKey();
    Object.assign(process.env, { PRIVATE_KEY: other, LIQUIDITY_WALLET: privateKeyToAccount(other).address });
    rmSync(ledger);
    assert.equal(spentLastDay(), 0);
  } finally {
    delete process.env.PRIVATE_KEY;
    delete process.env.LIQUIDITY_WALLET;
  }
});

test("a trade for which money has left stands: whoever says later that it came to nothing does not begin the day anew", () => {
  const key = generatePrivateKey(), wallet = privateKeyToAccount(key).address, file = path.join(dir, "keys", wallet + ".spent.jsonl");
  const last = (from: string) => JSON.parse(readFileSync(from, "utf8").trim().split("\n").at(-1)!);
  Object.assign(process.env, { PRIVATE_KEY: key, LIQUIDITY_WALLET: wallet });
  try {
    spend(5);
    const { id } = last(ledger);
    spendStands();
    spendStands();
    for (const from of [ledger, file]) assert.deepEqual([last(from).stands, last(from).usd, last(from).size, readFileSync(from, "utf8").trim().split("\n").length], [id, 0, 0, 2], "once in each of the two; and a version that does not know it reads a trade of $0");
    takeBackSpend(id);
    assert.equal(spentLastDay(), 5);
    // written by hand, or by an older version
    for (const from of [ledger, file]) appendFileSync(from, JSON.stringify({ ...last(from), stands: undefined, undoes: id }) + "\n");
    assert.equal(spentLastDay(), 5);
    // one of which nothing was sent is taken back as before, and counts again when the chain shows it after all
    spend(4);
    const second = last(ledger).id;
    takeBackSpend(second);
    assert.equal(spentLastDay(), 5);
    spendStands([second]);
    assert.equal(spentLastDay(), 9);
    spendStands(["nobody knows this one"]);
    assert.equal(last(ledger).stands, second);
  } finally {
    delete process.env.PRIVATE_KEY;
    delete process.env.LIQUIDITY_WALLET;
  }
});

test("a trade that takes no new money is allowed even when the day is used up, and is written down", () => {
  for (let i = 0; i < 3; i++) spend(4);
  assert.match(overLimit(0.01) ?? "", /MAX_DAILY/);
  assert.equal(overLimit(0), undefined, "parent tokens already in the wallet were paid for before");
  spend(0);
  assert.equal(spentLastDay(), 12);
  process.env.MAX_DAILY = "5";
  assert.equal(overLimit(0), undefined, "also when the limit has been lowered since");
});

test("trades that start at the same moment stay within the day's limit together", async () => {
  // each asks overLimit() first, as the trading commands do, and finds the day still empty
  const said = await atOnce(5, "limits", `
    const why = it.overLimit(5);
    try { it.recordSpend({ chain: 100, market: "0x1", route: "direct", size: 5, usd: 5 }); console.log(why ?? "sent"); } catch (e) { console.log(e.message); }`);
  assert.equal(said.filter((s) => s === "sent").length, 2, "two of $5 fit into $12: " + said.join(" / "));
  assert.equal(spentLastDay(), 10);
  for (const s of said.filter((x) => x !== "sent")) assert.equal(s, "trades in the last 24 hours spent $10.00, and $5.00 more would pass the limit of $12 a day (MAX_DAILY).");
});

test("lines from before the limits were in dollars still count, for a little more than they were worth", () => {
  const old = (hoursAgo: number, more: object) => JSON.stringify({ at: new Date(Date.now() - hoursAgo * 3600_000).toISOString(), chain: 100, market: "0x1", route: "split", ...more }) + "\n";
  spend(1);
  appendFileSync(ledger, old(3, { size: 4 }) + old(2, { size: 0.001, usd: 2.5 }) + old(25, { size: 100 }));
  assert.ok(Math.abs(spentLastDay() - (1 + 4 * 1.3 + 2.5)) < 1e-9, String(spentLastDay()));
  assert.match(overLimit(3.4) ?? "", /spent \$8\.70, and \$3\.40 more/);
});

test("a line that a crash cut short is left out, and does not swallow the next one", () => {
  spend(2);
  writeFileSync(ledger, readFileSync(ledger, "utf8") + '{"at":"2026-');
  spend(3);
  assert.equal(spentLastDay(), 5);
  assert.equal(readFileSync(ledger, "utf8").split("\n").length, 4);
});

test("damage to the file never makes the day look cheaper than it was", () => {
  const line = (more: object = {}) => JSON.stringify({ at: new Date().toISOString(), chain: 100, market: "0x1", route: "direct", size: 2, usd: 2, ...more });
  const cases: Array<[string, string, number]> = [
    ["two lines that lost the line end between them", line() + line() + "\n", 4],
    ["one glued to half of another", line().slice(0, 40) + line() + "\n", 2],
    ["after zeros a power cut left", "\u0000".repeat(40) + line() + "\n", 2],
    ["dollars that are no number", line({ usd: "?" }) + "\n", 2.6],
    ["dollars below zero", line() + "\n" + line({ usd: -2 }) + "\n", 4.6],
    ["lines that are no trades", line() + "\nnull\n5\n[]\n\"x\"\n", 2],
    ["a time nobody can read, and nothing after it", line({ at: "?" }) + "\n", 2],
    ["a time that is still to come, because the clock was years ahead, and nothing after it", line({ at: "2099-01-01T00:00:00.000Z" }) + "\n", 2],
    ["the same before a trade of an hour ago", line({ at: "2099-01-01T00:00:00.000Z" }) + "\n" + line({ at: new Date(Date.now() - 3600_000).toISOString() }) + "\n", 4],
    ["the same before a trade of two days ago", line({ at: "2099-01-01T00:00:00.000Z" }) + "\n" + line({ at: new Date(Date.now() - 48 * 3600_000).toISOString() }) + "\n", 0],
    ["a time nobody can read, before the fee of a transaction of two days ago that was found out about today", line({ at: "?" }) + "\n" + line({ at: new Date(Date.now() - 48 * 3600_000).toISOString(), size: undefined, usd: 0.01, fee: "0x1" }) + "\n", 2],
    ["a time nobody can read, before a line of two days ago", line({ at: "?" }) + "\n" + line({ at: new Date(Date.now() - 48 * 3600_000).toISOString() }) + "\n", 0],
  ];
  for (const [what, text, dollars] of cases) {
    rmSync(ledger, { force: true });
    spend(0);
    writeFileSync(ledger, text);
    assert.ok(Math.abs(spentLastDay() - dollars) < 1e-9, what + ": $" + spentLastDay());
  }
  const unknown = /spend\.jsonl cannot be read, so it is not known what was spent in the last 24 hours\. Correct that line, or delete it\.$/;
  writeFileSync(ledger, line({ usd: "?", size: "?" }) + "\n");
  assert.match(overLimit(1) ?? "", unknown);
  // another program has written the file anew: whoever is told to correct a line does that with what is at hand
  const two = line() + "\r\n" + line() + "\r\n";
  const anew: Array<[string, string | Buffer]> = [
    ["in UTF-16, as > in Windows PowerShell does", Buffer.from("\uFEFF" + two, "utf16le")],
    ["set out in several lines", JSON.stringify(JSON.parse(line()), null, 2) + "\n"],
    ["with the quotes of a text processor", two.replaceAll('"', "\u201d")],
  ];
  for (const [what, text] of anew) {
    writeFileSync(ledger, text);
    assert.match(overLimit(1) ?? "", unknown, what);
  }
  assert.equal(dollars(spentLastDay()), "an amount that cannot be read"); // npm run status
  writeFileSync(ledger, "[" + line() + "," + line() + "]\n");
  assert.equal(spentLastDay(), 4, "as one list");
  // and it is no riddle for ever: a day after the line that follows it counts no more
  writeFileSync(ledger, "???\n" + line({ at: new Date(Date.now() - 25 * 3600_000).toISOString() }) + "\n");
  assert.equal(spentLastDay(), 0);
});

test("a ledger that cannot be opened stops the trade, and the reason is a sentence", () => {
  mkdirSync(ledger, { recursive: true });
  try {
    for (const act of [() => spentLastDay(), () => overLimit(1), () => spend(1)]) assert.throws(act, /^Error: spend\.jsonl cannot be read or written\. Check that the disk is not full and that no other program has the file open, then try again\.$/);
  } finally {
    rmSync(ledger, { recursive: true });
  }
});

test("a trade nobody can value is refused, with limits or without, and cannot be written down", () => {
  for (const unknown of [NaN, Infinity, -1]) {
    assert.match(overLimit(unknown) ?? "", /not known what this trade is worth in dollars/);
    assert.throws(() => spend(unknown), /not known what this trade is worth in dollars/);
  }
  delete process.env.MAX_TRADE;
  delete process.env.MAX_DAILY;
  assert.match(overLimit(NaN) ?? "", /not known/);
  assert.equal(spentLastDay(), 0);
});

test("a limit that cannot be read lets nothing through; it is not the same as no limit", () => {
  for (const [text, dollars] of [["5", 5], [" 2.50 ", 2.5], [".5", 0.5], ["$5", 5], ["5 USD", 5], ["7 dollars", 7], ["0", 0], ["5,00", 0], ["1,000", 0], ["five", 0], ["-5", 0], ["1e3", 0], ["Infinity", 0], ["5 sDAI", 0]] as const) {
    process.env.MAX_TRADE = text;
    assert.equal(limits().maxTrade, dollars, text);
    assert.equal(overLimit(dollars), undefined, text);
    assert.match(overLimit(dollars + 0.01) ?? "", /over the limit of .* a trade \(MAX_TRADE\)/, text);
  }
  process.env.MAX_TRADE = " ";
  process.env.MAX_DAILY = "ten";
  assert.equal(limits().maxTrade, undefined);
  assert.match(overLimit(0.01) ?? "", /limit of \$0 a day/);
});

test("no limits set means no refusal where a person says yes to each trade; an agent that trades by itself may spend nothing", () => {
  delete process.env.MAX_TRADE;
  delete process.env.MAX_DAILY;
  assert.equal(overLimit(1_000_000), undefined);
  process.env.BOT_MODE = "budget";
  try {
    assert.deepEqual([limits().maxTrade, limits().maxDaily], [0, 0]);
    assert.match(overLimit(0.01) ?? "", /limit of \$0 a trade/);
    assert.throws(() => spend(1), /limit of \$0 a trade/);
    process.env.MAX_TRADE = "5";
    process.env.MAX_DAILY = " ";
    assert.match(overLimit(1) ?? "", /limit of \$0 a day/, "one of them is not enough");
    assert.equal(overLimit(0), undefined, "what takes no new money can still be done");
  } finally {
    delete process.env.BOT_MODE;
  }
});

test("limits in which no trade fits, or hardly one, are named with what they have to be; a limit of 0 is meant like that", () => {
  const set = (o: Record<string, string>) => Object.assign(process.env, { BOT_MODE: "budget", BANKROLL_MAX: "20", MAX_TRADE: "5", MAX_DAILY: "10", ...o }), before = { ...process.env };
  try {
    for (const [o, says] of [
      [{}, undefined],
      [{ MAX_TRADE: "0", MAX_DAILY: "0" }, undefined],
      [{ MAX_TRADE: "0.51" }, undefined],
      [{ MAX_TRADE: "0.50" }, "No new trade fits these limits. Each puts in at least $0.50 (MIN_TRADE), so MAX_TRADE has to be more than $0.50."],
      [{ MAX_TRADE: "0.40", MAX_DAILY: "0.40" }, "No new trade fits these limits. Each puts in at least $0.50 (MIN_TRADE), so MAX_TRADE has to be more than $0.50 and MAX_DAILY has to be more than $0.50 (the network's fees come out of it as well)."],
      [{ BANKROLL_MAX: "2" }, "Hardly any new trade fits these limits. Each puts in at least $0.50 (MIN_TRADE), so BANKROLL_MAX has to be more than $2.50 (at most 20% of it goes into one market)."],
      [{ MIN_TRADE: "6" }, "No new trade fits these limits. Each puts in at least $6.00 (MIN_TRADE), so MAX_TRADE has to be more than $6.00 and BANKROLL_MAX has to be more than $30.00 (at most 20% of it goes into one market)."],
      // a person says yes to each trade there, and no day has a limit
      [{ BOT_MODE: "approve", MAX_DAILY: "0.10" }, undefined],
    ] as Array<[Record<string, string>, string | undefined]>) {
      delete process.env.MIN_TRADE;
      set(o);
      assert.equal(noRoom(), says, JSON.stringify(o));
    }
  } finally {
    for (const name of ["BOT_MODE", "BANKROLL_MAX", "MAX_TRADE", "MAX_DAILY", "MIN_TRADE"]) before[name] === undefined ? delete process.env[name] : (process.env[name] = before[name]);
  }
});
