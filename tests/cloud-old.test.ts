/** A copy on GitHub from the time when the bot was one, on the newest code. Its programs are started by tsx itself, as on GitHub. */
import assert from "node:assert/strict";
import test from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { all, chains, CLAUDE, market, outcomes, RAIN, RAIN_LINK } from "./cloud-scene.js";
import { fakeGitHub } from "./fake-github.js";

test("a copy from the time when the bot was one, with a key and its markets in a variable, goes on, and what it has spent today counts", { timeout: 1_200_000 }, async () => {
  const rpc = await chains(), old = await fakeGitHub({ claude: { version: "999.0.0" }, codex: { version: "999.0.0" } }, rpc.env, undefined, { tsx: true });
  try {
    const key = generatePrivateKey();
    const { address } = privateKeyToAccount(key);
    const spent = JSON.stringify({ at: new Date().toISOString(), chain: 100, market: RAIN, route: "direct", size: 7, usd: 7 }) + "\n";
    old.links.means(RAIN_LINK, [market(100, RAIN, "Will it rain?", RAIN_LINK)]);
    old.edit(".queue/spend.jsonl", spent);
    const r = await old.run({ event: "workflow_dispatch", secrets: { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE, BOT_PRIVATE_KEY: key }, vars: { BOT_MODE: "budget", LIQUIDITY_WALLET: address, PASS_MARKET_LIST: RAIN_LINK } });
    assert.deepEqual([r.conclusion, outcomes(r)], ["success", { prepare: "success", research: "skipped", finish: "skipped" }], all(r));
    assert.match(r.page, new RegExp("^\\| Opus \\| .* \\| `" + address + "` \\|$", "m"));
    assert.match(r.page, /\*\*Fable\*\* has no wallet, because `BOT_PRIVATE_KEY` is the key of a single one\./);
    assert.deepEqual([JSON.parse(old.read("agents/opus/agent.json")!), old.read("agents/opus/.queue/spend.jsonl"), old.read("agents/fable/agent.json")], [{ wallet: address }, spent, undefined]);
    assert.deepEqual(JSON.parse(old.read("markets.json")!).markets.map((m: { address: string }) => m.address), [RAIN]);
    assert.ok(!(all(r) + old.everything()).includes(key.slice(2)));
  } finally {
    await old.close();
    await rpc.close();
  }
});
