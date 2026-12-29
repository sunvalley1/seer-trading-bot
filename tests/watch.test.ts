/** `npm run watch`: it waits until a pool of a market has money, on a made-up chain (fake-tree.ts). */
import assert from "node:assert/strict";
import test from "node:test";
import { codeCopy } from "./code-copy.js";
import type { Tree } from "./fake-tree.js";

const copy = codeCopy(), at = (n: number) => "0x" + n.toString(16).padStart(40, "0");
test.after(() => copy.remove());
const watch = (tree: Omit<Tree, "wallet">, ...args: string[]) => copy.start("watch-liquidity", [...tree.markets.map((m) => at(m.n)), "--chain", "100", ...args], { FAKE_TREE: JSON.stringify({ wallet: at(99), ...tree }) }, "fake-tree.ts");
const rain = { n: 1, name: "Does it rain?", outcomes: ["Yes", "No"] };

test("it ends with 0 when something can be traded, and with 1 when the time is up or nothing can come back, and says which", async () => {
  const dry = { n: 2, name: "Is it dry?", outcomes: ["Yes", "No"] };
  const [empty, short, one, settled] = await Promise.all([
    watch({ markets: [rain], pools: [] }, "--for", "1", "--interval", "2"),
    watch({ markets: [rain], pools: [] }, "--for", "0.001", "--interval", "0.001"),
    watch({ markets: [rain, dry], pools: [{ of: [2, 0], price: 0.4 }] }),
    watch({ markets: [{ ...rain, payouts: [1, 0, 0] }], pools: [{ of: [1, 0], price: 0.4 }] }),
  ]);
  assert.equal(empty.status, 1, empty.err);
  assert.match(empty.out, /^WATCHING 1 market for liquidity, every 2s, for up to 1 second\n/);
  assert.match(empty.out, /\nThe time is up after 1 look, and nothing can be traded yet\. Run it again to go on watching\.\n$/);
  // the time was up before it knew which market that is: it has looked all the same
  assert.match(short.out, /\nThe time is up after 1 look, and nothing can be traded yet\. /);
  assert.equal(one.status, 0, one.err);
  assert.match(one.out, /^WATCHING 2 markets for liquidity, every 60s, for up to 120 minutes\n/);
  // only the one that has money, with the command that comes next
  assert.match(one.out, /\*\*\* LIQUIDITY IS BACK \*\*\*\n {2}0x0{39}2 {2}Is it dry\?\n {6}"Yes" 0\.4000 \([^\n]*\n\n[^\n]*\n {2}npm run plan -- 0x0{39}2 --chain 100 and your numbers\n$/);
  assert.equal(settled.status, 1, settled.err);
  assert.match(settled.out, /\nThere is nothing to wait for: no new position can be opened in this market, whatever is in the pools\.\n$/);
});

test("nothing is watched when something was typed wrong (2) or no endpoint answers (1), and one sentence says which", async () => {
  const [often, long, cut, silent] = await Promise.all([
    watch({ markets: [rain], pools: [] }, "--interval", "often"),
    watch({ markets: [rain], pools: [] }, "--for", "2h"),
    copy.start("watch-liquidity", ["0x12", "--chain", "100"], {}, "fake-tree.ts"),
    copy.start("watch-liquidity", [at(1), "--chain", "100", "--rpc", "http://127.0.0.1:9"]),
  ]);
  for (const r of [often, long, cut, silent]) assert.equal(r.out, "", r.err);
  assert.deepEqual([often.status, often.err], [2, '--interval has to be a number above 0, with a dot and without a unit, such as --interval 60, not "often".\n']);
  assert.deepEqual([long.status, long.err], [2, '--for has to be a number above 0, with a dot and without a unit, such as --for 7200, not "2h".\n']);
  assert.equal(cut.status, 2, cut.err);
  assert.match(cut.err, /^ {2}! 0x12: That address is not complete/);
  assert.deepEqual([silent.status, silent.err], [1, "  ! " + at(1) + ": The endpoint given with --rpc could not be used. Leave --rpc out to use the public ones.\n"]);
});
