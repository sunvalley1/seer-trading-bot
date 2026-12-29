/**
 * The bot on GitHub from the button to the page of the run, before it can trade: each run goes on from what the one before it saved.
 * Then with everything there: cloud-agents.test.ts. When a run is cancelled, or its record not taken: cloud-cut.test.ts and
 * cloud-refused.test.ts. How it asks first: cloud-asking.test.ts. The ChatGPT sign-in: cloud-chatgpt.test.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { all, CLAUDE, DEAD_LINK, fable, onGitHub, opus, outcomes, RAIN, RAIN_LINK, secrets, SNOW, SNOW_LINK } from "./cloud-scene.js";

const { gh, keepsSecrets, close } = await onGitHub(), words = secrets.BOT_WALLETS;
test.after(close);

test("the bot on GitHub before it can trade, one run after the other", { timeout: 3_600_000 }, async (t) => {
  await t.test("a copy without a market: by the clock nothing happens and nothing is said, whatever else is missing", async () => {
    const r = await gh.run({ event: "schedule" });
    assert.deepEqual([r.conclusion, outcomes(r)], ["success", { prepare: "success", research: "skipped", finish: "skipped" }], all(r));
    assert.deepEqual([r.page, r.flags, gh.commits()], ["", [], ["The bot"]], "no page, no word, no commit");
  });

  await t.test("the button without a link: the page says what is missing, all of it at once, and how to get each", async () => {
    const r = await gh.run({ event: "workflow_dispatch" });
    assert.deepEqual([r.conclusion, outcomes(r)], ["failure", { prepare: "failure", research: "skipped", finish: "skipped" }], all(r));
    assert.deepEqual(r.flags, [{ kind: "error", text: "There is no market yet: paste a Seer market link into the box. 2 things are missing before the bot can start. This page says how to get them." }]);
    assert.deepEqual([...r.page.matchAll(/^\d\. \*\*(.*?)\*\*/gm)].map((m) => m[1]), ["A market.", "A sign-in for the AI.", "The wallets of the agents."]);
    for (const name of ["CLAUDE_CODE_OAUTH_TOKEN", "CODEX_AUTH_JSON", "BOT_WALLETS"]) assert.ok(r.page.includes("into the secret `" + name + "`: [add it here](https://github.com/somebody/seer-bot/settings/secrets/actions/new)"), name);
    assert.match(r.page, /\n\nIs it among \[the secrets of your copy\]\(https:\/\/github\.com\/somebody\/seer-bot\/settings\/secrets\/actions\) already\? Then its name is not written as above\./);
    assert.deepEqual(gh.commits(), ["The bot"]);
  });

  await t.test("a link that cannot be read is an error with its reason; the good ones beside it, on two chains, stay in the list", async () => {
    const r = await gh.run({ event: "workflow_dispatch", market: [DEAD_LINK, RAIN_LINK, SNOW_LINK].join(" "), secrets: { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE, BOT_WALLETS: words.replaceAll(" ", "\n") } });
    assert.equal(r.conclusion, "failure");
    assert.ok(r.page.includes("- `" + DEAD_LINK + "`: `Seer has no market called \"typo\" on Gnosis.`"), r.page);
    assert.match(r.page, /1\. \*\*The wallets of the agents\.\*\* BOT_WALLETS has its words on several lines, and they have to be on one, .*\. \[Change it here\]/);
    assert.match(r.page, /The bot knows your market already, so leave the box empty\./);
    assert.doesNotMatch(r.page, /Is it among/, "it is there under its name");
    assert.deepEqual(r.flags.map((f) => f.kind), ["error", "error"]);
    assert.deepEqual(JSON.parse(gh.read("markets.json")!).markets.map((m: { address: string }) => m.address), [RAIN, SNOW]);
    keepsSecrets(r);
  });

  await t.test("all is there but the money: green, with what to send where, and no AI is started", async () => {
    const r = await gh.run({ event: "workflow_dispatch", secrets: { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE, BOT_WALLETS: words } });
    assert.deepEqual([r.conclusion, outcomes(r)], ["success", { prepare: "success", research: "skipped", finish: "skipped" }], all(r));
    for (const a of [opus, fable]) for (const what of ["21 xDAI on Gnosis \\(20 to trade with and 1 for fees\\)", "20 USDC on Optimism, and [\\d.]+ ETH on Optimism for fees"]) assert.match(r.page, new RegExp("^\\| " + a.agent.name + " \\| `" + what + "` \\| `" + a.address + "` \\|$", "m"), r.page);
    assert.match(r.page, /\*\*Astra and Sol\*\* are off, because there is no sign-in for ChatGPT\./);
    assert.match(r.page, /^2\. `Will it snow\? '@somebody' !\[\]\(https:\/\/evil\.example\/x\.png\) ::error::x ##\[error\]y`, Optimism/m, "the name of a market is text and nothing else");
    assert.deepEqual([JSON.parse(gh.read("agents/opus/agent.json")!), JSON.parse(gh.read("agents/fable/agent.json")!)], [{ wallet: opus.address }, { wallet: fable.address }]);
    assert.equal(gh.read("agents/astra/agent.json"), undefined, "an agent without an AI needs no wallet");
    assert.deepEqual([r.flags.map((f) => f.kind), gh.ais.calls()], [["notice"], []]);
    keepsSecrets(r);
  });
});
