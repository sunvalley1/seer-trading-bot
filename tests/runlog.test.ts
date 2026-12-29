/** What the log of a trade keeps of the line that was typed. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { codeCopy } from "./code-copy.js";

test("an error that nobody expected is written down whole, but for the address of the endpoint that it came from", async () => {
  const copy = codeCopy(), folder = path.join(copy.root, ".trade-logs");
  copy.write("src/lab.ts", [
    'import { createPublicClient, http } from "viem";',
    'import { command } from "./exits.js";',
    'const ask = () => createPublicClient({ transport: http("http://user:PASSWORD@127.0.0.1:9/v2/PASSWORD?key=PASSWORD", { retryCount: 0 }) }).getBlockNumber();',
    // the second is an error that comes while the program waits for something else
    'await command("trade", async () => { if (process.argv[2] === "expected") await ask(); else { void ask(); await new Promise((r) => setTimeout(r, 20_000)); } });',
  ].join("\n"));
  try {
    for (const how of ["expected", "somewhere"]) {
      const r = await copy.start("lab", [how], {}), text = readFileSync(path.join(folder, readdirSync(folder).sort().at(-1)!), "utf8");
      assert.equal(r.status, 1, r.out + r.err);
      assert.doesNotMatch(text + r.out + r.err, /PASSWORD/);
      assert.match(text, /\nURL: 127\.0\.0\.1:9\nRequest body: [\s\S]*\n {4}at /, how);
    }
  } finally {
    copy.remove();
  }
});

test("an endpoint of one's own has its password in the address: the log has only where it is", async () => {
  const copy = codeCopy(), folder = path.join(copy.root, ".trade-logs"), line = ["0x" + "b1".repeat(20), "--outcome", "0", "--route", "split", "--size", "2"];
  try {
    for (const [rpc, is] of [
      [["--rpc", "http://user:PASSWORD@127.0.0.1:9/v2/PASSWORD?key=PASSWORD"], "--rpc 127.0.0.1:9"], [["--rpc=http://127.0.0.1:9/v2/PASSWORD"], "--rpc=127.0.0.1:9"], [["--rpc", "my PASSWORD"], "--rpc ..."],
    ] as Array<[string[], string]>) {
      const before = new Set((() => { try { return readdirSync(folder); } catch { return []; } })());
      const r = await copy.start("trade-run", [...line, ...rpc, "--chain", "100", "--dry-run"], { BOT_MODE: "approve", LIQUIDITY_WALLET: "0x" + "a1".repeat(20) });
      const [log] = readdirSync(folder).filter((f) => !before.has(f)), text = readFileSync(path.join(folder, log), "utf8");
      assert.doesNotMatch(text + r.out + r.err, /PASSWORD/);
      assert.equal(text.split("\n")[0].replace(/^# \S+ {2}/, ""), "npm run trade -- " + [...line, is, "--chain", "100", "--dry-run"].join(" "));
    }
  } finally {
    copy.remove();
  }
});
