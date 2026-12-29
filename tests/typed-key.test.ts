/** A private key, or the secret words of a wallet, typed where something else belongs: no command repeats it, keeps it or goes on with it. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { typedKey } from "../src/env.js";
import { codeCopy } from "./code-copy.js";

const MARKET = "0x" + "b1".repeat(20), HEX = "c4".repeat(32), WORDS = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const TRADE = [MARKET, "--chain", "100", "--outcome", "0", "--route", "split", "--size", "2"];

test("a key is one wherever it stands in the line, and a link, a transaction in a note and a sentence are none", () => {
  for (const argv of [["0x" + HEX], [HEX.toUpperCase()], ["--agent", "0x" + HEX], ["--agent=0x" + HEX], ["--" + HEX], [WORDS], WORDS.split(" "), ["withdraw", "--to", ...WORDS.split(" "), "--chain", "100"], ["--market=" + WORDS]]) assert.ok(typedKey(argv), argv.join(" "));
  for (const argv of [
    TRADE, ["--rpc", "https://rpc.example/?token=" + HEX], ["--rpc=https://rpc.example/v2/" + HEX], ["add", ...TRADE, "--note", "somebody sold in 0x" + HEX], ["add", ...TRADE, "--note=" + WORDS], ["add", ...TRADE, "--note", WORDS],
    ["will", "the", "next", "president", "of", "the", "united", "states", "come", "from", "the", "same", "party"], [],
  ]) assert.ok(!typedKey(argv), argv.join(" "));
});

test("no command shows such a key again, writes it down or goes on with it", { timeout: 600_000 }, async () => {
  const copy = codeCopy();
  /** every file of the copy's own that has a part of it */
  const kept = (folder = copy.root): string[] => readdirSync(folder).filter((f) => f !== "node_modules" && f !== "src").flatMap((f) => { const p = path.join(folder, f); return statSync(p).isDirectory() ? kept(p) : /c4c4c4|abandon ability/i.test(readFileSync(p, "utf8")) ? [p] : []; });
  try {
    const lines: string[][] = [
      ["trade-run", "0x" + HEX, "--chain", "100", "--outcome", "0", "--size", "2"], ["trade-run", ...TRADE, "--yes", "--expect-account", "0x" + HEX], ["trade-run", ...TRADE, "--" + HEX], ["trade-run", ...WORDS.split(" ")],
      ["unwind", HEX, "--chain", "100"], ["redeem", WORDS], ["wallet", "0x" + HEX], ["wallet", "withdraw", "--to", "0x" + HEX], ["status", "--agent", "0x" + HEX], ["queue", "add", "0x" + HEX],
    ];
    for (const [command, ...args] of lines) {
      const r = await copy.start(command, args, { BOT_MODE: "approve", LIQUIDITY_WALLET: "0x" + "a1".repeat(20) }), said = command + ": exit " + r.status + "\n" + r.out + r.err;
      assert.doesNotMatch(r.out + r.err, /c4c4c4|abandon/i, said);
      assert.deepEqual(kept(), [], said);
      assert.equal(r.status, 2, said);
      assert.match(r.err, /^That looks like the key or the secret words of a wallet\. Never paste those anywhere: whoever has them has the money\. Nothing was done\./, said);
    }
    assert.ok(!existsSync(path.join(copy.root, ".trade-logs")));
    // Task Scheduler belongs to the person: nothing of it is asked here
    copy.write("src/schedule.ts", "export const ON_WINDOWS = true;\nexport const turnScheduleOn = () => ({});\nexport const turnScheduleOff = (): string | undefined => undefined;\nexport const scheduleNow = (): undefined => undefined;\n");
    copy.write(".env", "BOT_MODE=budget\nAGENTS=opus\n");
    const stop = await copy.start("stop", ["0x" + HEX]);
    assert.ok(existsSync(path.join(copy.root, ".stopped")), "and the bot stops whatever was typed after it\n" + stop.out + stop.err);
    assert.doesNotMatch(stop.out + stop.err, /c4c4c4/);
  } finally {
    copy.remove();
  }
});
