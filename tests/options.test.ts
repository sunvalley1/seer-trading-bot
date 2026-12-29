import assert from "node:assert/strict";
import test from "node:test";
import { AGENTS } from "../src/agents.js";
import { readOptions } from "../src/options.js";

const read = (line: string, env: NodeJS.ProcessEnv = {}) => readOptions(line.split(" ").filter(Boolean), env);
const LINK = "https://app.seer.pm/markets/100/some-market";
const OTHER = "https://app.seer.pm/markets/10/another-market";
const WALLET = "0x" + "ab".repeat(20);

test("a link is taken with --market, without it, several at once, and in every way a shell may cut a list", () => {
  for (const line of ["--market " + LINK, LINK, "--market=" + LINK, "--markets " + LINK]) assert.deepEqual(read(line).markets, [LINK], line);
  for (const line of ["--market " + LINK + " " + OTHER, "--market " + LINK + " --market " + OTHER, LINK + " " + OTHER, "--market " + LINK + "," + OTHER]) assert.deepEqual(read(line).markets, [LINK, OTHER], line);
  assert.deepEqual(read("").markets, []);
  assert.deepEqual(readOptions(["--market", '"' + LINK + '"'], {}).markets, [LINK], "cmd leaves the quotes on");
  assert.throws(() => read("--market ???"), /^Error: That does not look like the link of a Seer market: \?\?\?\. Open the market's page/);
});

test("the settings are checked and brought into one form", () => {
  const o = read("--mode Budget --agents SOL,opus --bankroll $50 --max-trade 2.50 --max-daily 7 --times 9:00,18:30,09:00 --chain optimism");
  assert.equal(o.mode, "budget");
  assert.deepEqual(o.agents!.map((a) => a.id), ["sol", "opus"]);
  assert.deepEqual([o.bankroll, o.maxTrade, o.maxDaily, o.times, o.chain], ["50", "2.5", "7", "09:00,18:30", 10]);
  assert.deepEqual(read("--agents all").agents, [...AGENTS]);
  const lists = read("--agents opus, fable --times 10:00 9:00 " + LINK);
  assert.deepEqual([lists.agents!.map((a) => a.id), lists.times, lists.markets], [["opus", "fable"], "09:00,10:00", [LINK]], "a list may have spaces, and a link after it is still a link");
  assert.equal(read("--times 9, 21").times, "09:00,21:00", "a full hour needs no minutes");
  assert.equal(read("--wallet " + WALLET).wallet!.toLowerCase(), WALLET);
});

test("a mistake is one sentence that says what to write", () => {
  const wrong: Array<[string, RegExp]> = [
    ["--mode auto", /^Error: The mode is budget .* or approve .*, not "auto"\.$/],
    ["--max-trade 0", /^Error: --max-trade is a number of dollars above 0, like 5 or 2\.50, not "0"\.$/],
    ["--max-daily ten", /^Error: --max-daily is a number of dollars/],
    ["--bankroll -5", /^Error: --bankroll is a number of dollars/],
    ["--times 24", /^Error: "24" is not a time of day\. Write them like 11:00,21:00\.$/],
    ["--times 25:00", /^Error: "25:00" is not a time of day\. Write them like 11:00,21:00\.$/],
    ["--agents gpt", /"gpt".*opus, fable, astra, sol/],
    ["--wallet 0x12", /^Error: That is not a wallet address/],
    ["--mode", /^Error: --mode needs something after it\.$/],
    ["--yes", /^Error: There is no option --yes\. The options are --market, --mode, /],
  ];
  for (const [line, why] of wrong) assert.throws(() => read(line), why, line);
});

test("without the two dashes in the middle npm takes an option for itself: what still arrives is used, what is lost is said", () => {
  // npm start --market=<link>
  assert.deepEqual(read("", { npm_config_market: LINK }).markets, [LINK]);
  // npm start --market <link>: npm sees an option without a value, and the link arrives by itself
  assert.deepEqual(read(LINK, { npm_config_market: "true" }).markets, [LINK]);
  assert.equal(read("", { npm_config_max_trade: "3" }).maxTrade, "3");
  // npm start --mode approve: which option "approve" belongs to is lost
  assert.throws(() => read("approve", { npm_config_mode: "true" }), /^Error: npm keeps --mode for itself unless two dashes come first\. Write it like this: npm start -- --mode approve$/);
  // what is written after the dashes counts, whatever npm has
  assert.equal(read("--mode budget", { npm_config_mode: "approve" }).mode, "budget");
  // npm sets variables of its own with an empty value
  assert.deepEqual(read("", { npm_config_wallet: "" }), read(""));
});
