/**
 * What the bot does when a trade does not come to a clean end: its own commands with --yes on the test chain (tests/live/chain), with real
 * markets and a wallet made for the test. Transactions get stuck, are lost or come late, the network fee rises, the PC goes off in the
 * middle, and in approve mode a person says no, speeds up or cancels. Whatever the commands say is compared with what the wallet holds.
 *
 *   SEER_TEST_MARKETS=100:0x...,10:0x... node node_modules/tsx/dist/cli.mjs --test tests/live/unfinished.live.ts
 *   ... --test-name-pattern "goes off"     only some of them
 *
 * No market is named here. SEER_TEST_MARKETS names open ones with two outcomes that both have a pool; "8453:0x...@1" is one with another
 * size than 2, "1:0x...@0.01@direct" one with another route than split, and "1:0x...@0.01@split@1" bets on the second outcome, so that
 * only the first needs a pool. On Ethereum take less than a cent: a trade whose network fee is a large part of it is refused, and from less
 * than a cent no part is taken. Each test has a chain of its own and takes three to fifteen minutes: run parts of the file at the same
 * time. SHOW=1 prints everything the commands say.
 *
 * "100:0x...@5@fade@9" names a market with many outcomes, for the longest thing that the bot does and only for that: a bet against one of
 * them leaves all the others in the wallet, and each of those needs a transaction or two to be given back. One whose question was closed as
 * asked too early will do: here nobody has answered it yet.
 *
 * SEER_TEST_OTHERS names markets below another one, and decision markets with route buy ("100:0x...@0.05@buy@1"), in the same way. A trade
 * there goes through the tokens of several markets, and any of them can be left in the wallet.
 *
 * Where the queue takes a trade only together with what the agent thinks, SEER_TEST_NUMBERS gives that, the same for every market that is
 * named: SEER_TEST_NUMBERS="--own 0=0.9,1=0.08 --weight 1 --bankroll 30". The bets have to be good ones by it. SEER_TEST_LEAST is MIN_TRADE for
 * the bots of the test, for bets that are smaller than it otherwise allows.
 */
import "../../src/env.js";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createWalletClient, encodeAbiParameters, formatUnits, hexToBigInt, http, isAddressEqual, keccak256, numberToHex, parseEther, parseUnits, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, PUBLIC_RPC, SEER_ADDRESSES, type ChainId } from "../../src/config.js";
import { readPath, TOO_SOON } from "../../src/path.js";
import type { Executed, Item } from "../../src/queue-file.js";
import { nobodyHas } from "../gone.js";
import { PLACES } from "./chain/endpoints.js";
import { startTestNet, type Fault } from "./chain/server.js";
import { spending } from "./scene.js";

interface Place {
  chain: ChainId;
  market: Address;
  size: string;
  route: "split" | "direct" | "fade" | "buy";
  outcome: number;
}
const placesIn = (list = ""): Place[] => list.split(",").filter((t) => t.trim()).map((t): Place => {
  const m = /^(\d+):(0x[0-9a-f]{40})(?:@([\d.]+))?(?:@(split|direct|fade|buy)(?:@(\d+))?)?$/i.exec(t.trim());
  if (!m) throw new Error("This names no market: " + t);
  return { chain: Number(m[1]) as ChainId, market: m[2] as Address, size: m[3] ?? "2", route: (m[4] ?? "split") as Place["route"], outcome: Number(m[5] ?? 0) };
});
const named = placesIn(process.env.SEER_TEST_MARKETS), others = placesIn(process.env.SEER_TEST_OTHERS);
const numbers = (process.env.SEER_TEST_NUMBERS ?? "").split(" ").filter(Boolean), least = process.env.SEER_TEST_LEAST;
const places = named.filter((p) => p.route !== "fade"), many = named.find((p) => p.route === "fade");
type Net = Awaited<ReturnType<typeof startTestNet>>;

/** `money`: the first step that is more than a permission. `middle`: half-way between that one and the last. `late`: the last but one. */
type Where = "first" | "money" | "middle" | "late" | "last";
const isPermission = (label: string) => label.startsWith("approve ");

/** One bot with a wallet and a chain of its own. */
class Scene {
  constructor(
    readonly net: Net,
    readonly bot: Awaited<ReturnType<Net["bot"]>>,
    readonly place: Place,
    readonly tokens: readonly Address[],
  ) {}
  /** Of each outcome, whether it has a price and so can be sold. Invalid often has no pool: what a whole trade leaves of it stays in the wallet, whatever is done then */
  sells: boolean[] = [];
  private file<T>(name: string): T[] {
    const f = path.join(this.bot.folder, ".queue", name);
    return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as T) : [];
  }
  pending = () => this.file<Item>("pending.jsonl");
  /** each trade as it was written down last, without the collecting */
  record = () => [...new Map(this.file<Executed>("executed.jsonl").filter((e) => e.kind !== "redeem").map((e) => [e.id, e])).values()];
  /** each time something that has settled was collected */
  collected = () => this.file<Executed>("executed.jsonl").filter((e) => e.kind === "redeem");
  /** the dollars of its trades that count for the day's limit; the network's fees have lines of their own */
  spent = () => spending(this.bot.folder).dollars;
  async has(token: Address): Promise<bigint> {
    return (await this.net.holdings(this.place.chain, this.bot.address)).find((h) => isAddressEqual(h.token, token))?.amount ?? 0n;
  }
  /** the money, and what there is of each outcome */
  async holds(): Promise<{ cash: bigint; outcomes: bigint[] }> {
    return { cash: await this.has(SEER_ADDRESSES[this.place.chain].Collateral), outcomes: await Promise.all(this.tokens.map((t) => this.has(t))) };
  }
  async run(name: string, args: string[], o: Parameters<Awaited<ReturnType<Net["bot"]>>["run"]>[2] = {}) {
    const r = await this.bot.run(name, args, { minutes: 25, ...o });
    const steps = path.join(this.bot.folder, ".queue", "steps");
    nobodyHas([path.join(steps, "..", "execute.lock"), path.join(this.bot.folder, "keys", this.bot.address + ".sending"), ...(existsSync(steps) ? readdirSync(steps).map((s) => path.join(steps, s)) : [])]);
    if (process.env.SHOW) console.log("\n$ npm run " + name + " -- " + args.join(" ") + "   (exit " + r.status + ", " + r.seconds.toFixed(0) + " s)\n" + r.out);
    assert.doesNotMatch(r.out, /^ +at .+:\d+:\d+\)?$/m, "no places in the program");
    return r;
  }
  async add(): Promise<void> {
    const r = await this.run("queue", ["add", this.place.market, "--outcome", String(this.place.outcome), "--route", this.place.route, "--size", this.place.size, "--allow-add", ...numbers, "--chain", String(this.place.chain)]);
    assert.equal(r.status, 0, r.out);
    this.sells = /^prices when queued: (.+)$/m.exec(r.out)![1].trim().split(" / ").map((p) => p !== "-");
  }
  /** The transactions that a command for this market would send, by their names, permissions and all: an earlier one can have left some of those. */
  async steps(name = "trade", args = ["--outcome", String(this.place.outcome), "--route", this.place.route, "--size", this.place.size, "--allow-add"]): Promise<string[]> {
    const r = await this.run(name, [this.place.market, ...args, "--chain", String(this.place.chain), "--expect-account", "me", "--account", "me", "--dry-run"]);
    // several permissions are one line there: "8 approvals, one for each token that a contract takes"
    const all = [...r.out.matchAll(/^ +ok +(.+?)\s*$/gm)].flatMap(([, l]) => (/^\d+ approvals\b/.test(l) ? Array<string>(parseInt(l)).fill("approve " + l.replace(/^\d+ /, "")) : [l]));
    assert.ok(all.length, r.out);
    return all;
  }
  /** The number of one of them, counted from 1, and what the trade says when it has handed that one out. */
  async step(where: Where, plan?: string[]): Promise<{ at: number; of: string[]; said: string }> {
    const of = plan ?? (await this.steps()), money = of.findIndex((l) => !isPermission(l)) + 1, at = { first: 1, money, middle: Math.floor((money + of.length) / 2), late: of.length - 1, last: of.length }[where];
    return { at, of, said: "  submitted " + of[at - 1] };
  }
  /** Sends what is queued. `when`: is called once, when the command has said this. */
  async execute(status: number | undefined, when?: { said: string; then: () => unknown }): Promise<string> {
    let all = "", due = when;
    const r = await this.run("queue", ["execute", "--yes", "--chain", String(this.place.chain)], { print: (text) => {
      all += text;
      if (due && all.includes(due.said)) [due, all] = [void due.then(), all];
    } });
    // What was won is asked of Seer's own site, which can be out of order. Then that is said, and everything else is done all the same
    const onlyThat = r.status === 8 && /^NOT ALL  Some things could not be done just now: reading what there is to collect on [A-Z]\w+\. The next run tries again\.$/m.test(r.out);
    if (status !== undefined) assert.equal(onlyThat ? 0 : r.status, status, r.out);
    return r.out;
  }
  /** The transactions of the wallet: of all with one number exactly one is mined, unless something waits. */
  async oneOfEach(): Promise<void> {
    const mined = (await this.net.chain(this.place.chain)).txs.filter((t) => t.block && isAddressEqual(t.from, this.bot.address)).map((t) => t.nonce);
    assert.deepEqual(mined, [...new Set(mined)], await this.net.show());
  }
}
const scene = (name: string, place: Place, work: (s: Scene) => Promise<void>, env: Record<string, string> = {}): void =>
  void test(CHAIN_SHORT[place.chain] + ": " + name, { timeout: 60 * 60_000 }, async (t) => {
    // a decision market is of another make, with other questions
    const levels = place.route === "buy" ? [] : (await readPath(getPublicClient(place.chain), place.chain, place.market)).levels, questions = levels.flatMap((l) => l.questions);
    if (levels.some((l) => l.payouts)) return t.skip("the market is settled by now");
    const net = await startTestNet();
    try {
      const { reality } = PLACES[place.chain];
      /** One of the fields in which the oracle keeps a question */
      const field = (id: Hex, n: bigint) => numberToHex(hexToBigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [id, 4n]))) + n, { size: 32 });
      const set = async (slot: Hex, value: bigint) => (await net.chain(place.chain)).put({ [reality]: { stateDiff: { [slot]: numberToHex(value, { size: 32 }) } } });
      // the bot leaves a question alone whose answer needs a bond of more than 1 ETH, and on Ethereum no other market is open: here it needs less
      for (const q of questions.filter((q) => place.chain === 1 && q.minBond > parseEther("1"))) {
        await set(field(q.id, 7n), parseEther("0.1"));
        assert.equal(await net.read(place.chain, reality, "getMinBond(bytes32) returns (uint256)", [q.id]), parseEther("0.1"));
      }
      // without the time at which its answer became final (the last four bytes of its second field) a question has none
      for (const q of questions.filter((q) => q.answer === TOO_SOON)) {
        const slot = field(q.id, 1n), now = hexToBigInt((await getPublicClient(place.chain).getStorageAt({ address: reality, slot }))!);
        await set(slot, now & ((1n << 224n) - 1n));
        assert.equal(await net.read(place.chain, reality, "getFinalizeTS(bytes32) returns (uint32)", [q.id]), 0);
      }
      const bot = await net.bot({ chain: place.chain, cash: "50", gas: place.chain === 100 ? "1" : "0.05", env: { NOTIFICATIONS: "off", MAX_TRADE: "10", MAX_DAILY: "200", ["PASS_MARKET_LIST_" + place.chain]: place.market, ...(least ? { MIN_TRADE: least } : {}), ...env } });
      await work(new Scene(net, bot, place, levels.at(-1)?.tokens ?? []));
      if (process.env.SHOW) console.log(await net.show());
    } finally {
      await net.stop();
    }
  });
const NOTHING = { cash: 0n, outcomes: [] as bigint[] };
/** One whole trade more than before, and not two. */
function oneTrade(place: Place, before: typeof NOTHING, now: typeof NOTHING): void {
  const size = parseUnits(place.size, 18), spent = before.cash - now.cash, got = now.outcomes.map((x, i) => x - before.outcomes[i]);
  if (place.route === "direct") assert.deepEqual([spent, got[place.outcome] > 0n], [size, true]);
  else assert.ok(got.slice(0, -1).every((x, i) => x === (i === place.outcome ? size : 0n)) && spent > 0n && spent < size, "spent " + spent + ", got " + got);
}
/** Queues one more trade and sends it under a fault: it has to go through, once. Returns what the executor said. */
async function goesThrough(s: Scene, fault: Fault): Promise<string> {
  const before = await s.holds();
  await s.add();
  s.net.fault(fault);
  const out = await s.execute(0);
  await s.net.calm();
  assert.deepEqual([s.record().at(-1)!.status, s.pending().length], ["done", 0], out);
  oneTrade(s.place, before, await s.holds());
  await s.oneOfEach();
  return out;
}
/**
 * Runs the command that the bot names to end what is half done, and returns whether it did. On Ethereum the network's fee can be more than
 * so small a trade brings back: then the command says that and leaves it.
 */
async function endsIt(s: Scene, told: RegExpExecArray | null, out: string): Promise<boolean> {
  assert.ok(told, out);
  const r = await s.run(told[1], told[2].trim().split(/\s+/)), dear = /would bring less than the fee for it/.test(r.out);
  assert.deepEqual([r.status, dear && s.place.chain !== 1], [0, false], r.out);
  return !dear;
}
/** What a record says that is left in the wallet, by outcome. */
const leftOf = (e: Executed, tokens: readonly Address[]) => tokens.map((t) => parseUnits(String(e.left?.find((h) => isAddressEqual(h.token as Address, t))?.amount ?? 0), 18));
/** What each outcome has gained when only these steps went through: all of them after the sets were made, less those that were sold since. Which, says nobody here. */
function afterSteps(done: string[], place: Place, tokens: number): bigint[] {
  const sold = done.filter((l) => l.startsWith("sell ")).length, size = parseUnits(place.size, 18);
  return done.every(isPermission) ? Array<bigint>(tokens).fill(0n) : [...Array<bigint>(sold).fill(0n), ...Array<bigint>(tokens - sold).fill(size)];
}
const sorted = (x: bigint[]) => [...x].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const less = (a: bigint[], b: bigint[]) => a.map((x, i) => x - b[i]);

if (!named.length && !others.length) test("SEER_TEST_MARKETS names no market", { skip: "nothing to test with" }, () => {});
for (const place of places) {
  scene("a transaction gets stuck, is lost, comes late or is not shown, the first, a middle or the last one, and it is still one trade", place, async (s) => {
    for (const [kind, where, seconds] of [["stuck", "first"], ["stuck", "money"], ["lost", "last"], ["late", "middle", 45], ["no-receipt", "last", 60]] as const) {
      const { at: tx, of } = await s.step(where), out = await goesThrough(s, { kind, tx, seconds });
      if (kind === "stuck") assert.match(out, /is not confirmed after .* Handed to every endpoint again[\s\S]*Sent again under the same number, so only one of the two can happen/);
      console.log("# " + kind + " at " + tx + " of " + of.length + ", " + of[tx - 1] + ": one trade");
    }
    assert.equal(s.record().length, 5);
  });

  scene("an endpoint says that it knows the transaction already, or the one that is asked first is half an hour behind: it is still one trade", place, async (s) => {
    await goesThrough(s, { kind: "known", tx: (await s.step("money")).at });
    await goesThrough(s, { kind: "lag", host: new URL(PUBLIC_RPC[place.chain].read[0]).host, seconds: 1800 });
    assert.equal(s.record().length, 2);
  });

  scene("a step fails, Windows ends the program of a trade, nobody takes a transaction for a while: the record says what the wallet holds, and only what was sent counts", place, async (s) => {
    const size = parseUnits(place.size, 18);
    for (const [kind, where] of [["revert", "first"], ["kill", "first"], ["revert", "money"], ["kill", "money"], ["revert", "middle"], ["kill", "middle"], ["revert", "last"], ["kill", "last"], ["refuse", "last"]] as const) {
      const { at, of: steps } = await s.step(where);
      if (where === "middle" && at === (await s.step("money")).at) continue;
      const before = await s.holds(), counted = s.spent();
      await s.add();
      s.net.fault(kind === "refuse" ? { kind, method: "eth_sendRawTransaction", times: 6 } : { kind, tx: at });
      const out = await s.execute(undefined);
      await s.net.calm();
      const e = s.record().at(-1), waits = s.pending().length, usd = s.spent() - counted, now = await s.holds();
      const what = kind + (kind === "refuse" ? "" : " at " + at + " of " + steps.length + ", " + steps[at - 1]) + ": " + (waits ? "it waits again" : e!.status);
      console.log("# " + what);
      await s.oneOfEach();
      if (kind === "refuse" || (kind === "kill" && at === steps.length)) {
        assert.deepEqual([e!.status, waits, usd > 0], ["done", 0, true], what + "\n" + out);
        oneTrade(place, before, now);
      } else if (kind === "kill" && steps.slice(0, at).every(isPermission)) {
        // only permissions were given, so nothing has begun: the next run makes the trade
        assert.deepEqual([waits, usd, now], [1, 0, before], what + "\n" + out);
        const next = await s.execute(0);
        assert.deepEqual([s.record().at(-1)!.status, s.pending().length], ["done", 0], next);
        oneTrade(place, before, await s.holds());
      } else if (kind === "revert" && steps.slice(0, at - 1).every(isPermission)) assert.deepEqual([e!.status, waits, usd, now], ["failed", 0, 0, before], what + "\n" + out);
      else {
        const has = less(now.outcomes, before.outcomes);
        assert.deepEqual([e!.status, waits, usd > 0, sorted(has)], ["partial", 0, true, afterSteps(steps.slice(0, kind === "kill" ? at : at - 1), place, s.tokens.length)], what + "\n" + out);
        assert.deepEqual(leftOf(e!, s.tokens), has, "the record names what is left");
        const ended = await endsIt(s, /to end it +npm run (\S+) -- (.+)/.exec(out), out), still = (await s.holds()).outcomes;
        assert.ok(!ended || still.every((x, i) => x < size / 1000n || (!s.sells[i] && x === before.outcomes[i])), "the command that it names ends all of it, but for what nobody buys and a whole trade before it has left: " + still);
      }
    }
  });

  scene("the network fee rises while a transaction waits: it offers more, once", place, async (s) => {
    const before = await s.holds(), { at, said } = await s.step("money");
    await s.add();
    s.net.fault({ kind: "stuck", tx: at });
    // within what a step may offer: on Ethereum eight times the fee that it began with, elsewhere some cents' worth. No real fee rises faster
    const [now, high] = { 1: ["0.05", "0.25"], 10: ["0.001", "0.02"], 100: ["0.001", "5"], 8453: ["0.005", "0.02"] }[place.chain] as [string, string];
    await s.net.gasPrice(place.chain, now);
    const out = await s.execute(0, { said, then: () => s.net.gasPrice(place.chain, high) });
    assert.match(out, /Sent again under the same number/, out);
    oneTrade(place, before, await s.holds());
    await s.oneOfEach();
  });

  scene("the PC goes off in the middle: the next run says what went through, and the command it names ends it", place, async (s) => {
    const before = await s.holds(), { at, of } = await s.step("middle");
    await s.add();
    s.net.fault({ kind: "kill-all", tx: at });
    await s.execute(undefined);
    await s.net.calm();
    assert.deepEqual([s.record(), s.pending().map((q) => !!q.startedAt)], [[], [true]], "nobody could write down what became of it");
    const next = await s.execute(0);
    const [e] = s.record();
    assert.ok(s.spent() > 0, "what has left the wallet counts");
    await s.oneOfEach();
    if (place.route === "direct") {
      assert.equal(e.status, "done", next); // that was the last one, and it was handed over before the PC went off
      return oneTrade(place, before, await s.holds());
    }
    assert.equal(e.status, "partial", next);
    const has = (await s.holds()).outcomes;
    assert.deepEqual([sorted(has), leftOf(e, s.tokens)], [afterSteps(of.slice(0, at), place, s.tokens.length), has], next);
    assert.match(next, /^EARLIER [\s\S]*^ {2}partial .*only a part of it went through/m);
    const { out } = await s.run("status", []), told = /to end it +npm run (\S+) -- (.+)/.exec(out);
    if (!(await endsIt(s, told, "npm run status tells it, with the command: " + out))) return;
    assert.deepEqual((await s.holds()).outcomes, s.tokens.map(() => 0n));
    assert.doesNotMatch((await s.run("status", [])).out, /^HALF/m, "and then it is over");
  });
}

for (const place of others)
  scene("below another market, or in a decision market, the PC goes off in the middle: every kind of token is told by its name, and the command that is named turns them back", place, async (s) => {
    const { chain, market } = place, decision = place.route === "buy", there = async () => s.net.holdings(chain, s.bot.address);
    const money = decision ? ((await s.net.read(chain, market, "collateralToken2() returns (address)")) as Address) : SEER_ADDRESSES[chain].Collateral;
    if (!isAddressEqual(money, SEER_ADDRESSES[chain].Collateral)) await s.net.fund(chain, s.bot.address, { token: money, cash: "50" });
    // for so little money Ethereum's real fees would be too much, and then neither the trade nor the way back is made
    if (chain === 1) await s.net.gasPrice(chain, "0.0001");
    s.bot.write("markets.json", JSON.stringify({ markets: [{ ref: market, chain, address: market, kind: decision ? "futarchy" : "market", site: "app", name: "", active: true, addedAt: "" }] }));
    /** what the wallet holds beside the money it began with, as "address amount" */
    const kinds = async () => (await there()).filter((h) => h.amount && !isAddressEqual(h.token, money) && !isAddressEqual(h.token, SEER_ADDRESSES[chain].Collateral)).map((h) => h.token.toLowerCase() + " " + formatUnits(h.amount, h.decimals)).sort();
    const cash = async () => (await there()).find((h) => isAddressEqual(h.token, money))?.amount ?? 0n;
    const tried = new Set<number>();
    for (const where of ["money", "middle", "late"] as const) {
      const { at, of } = await s.step(where);
      if (tried.has(at) || at >= of.length) continue;
      tried.add(at);
      const before = await cash(), stayed = await kinds();
      await s.add();
      s.net.fault({ kind: "kill-all", tx: at });
      await s.execute(undefined);
      await s.net.calm();
      const out = await s.execute(0), e = s.record().at(-1)!, has = await kinds();
      console.log("# " + of.length + " transactions, and the PC goes off at number " + at + ", " + of[at - 1] + ": " + e.status + ", and the wallet holds " + (e.left ?? []).map((h) => h.amount + " " + h.name).join(", "));
      await s.oneOfEach();
      assert.equal(e.status, "partial", out);
      // a speck that an earlier round has left is no part of it
      assert.deepEqual(has.filter((h) => !stayed.includes(h)), e.left!.map((h) => h.token.toLowerCase() + " " + h.amount).filter((h) => !stayed.includes(h)).sort(), "the record names what is there\n" + out);
      for (const h of e.left!) assert.doesNotMatch(h.name, /0x[0-9a-f]{40}|^SER-/i, "a name that a person can read");
      const { out: status } = await s.run("status", []), told = /to end it +npm run (\S+) -- (.+)/.exec(status);
      if (!(await endsIt(s, told, status))) return;
      const left = await kinds(), back = Number(formatUnits(await cash(), 18)) / Number(formatUnits(before, 18));
      console.log("# after that command: " + (left.join(", ") || "nothing") + " is left, and " + (100 * back).toFixed(2) + "% of the money is there");
      await s.oneOfEach();
      assert.ok(left.length < has.length && back > 1 - 0.15 * (Number(place.size) / Number(formatUnits(before, 18))), left.join(", ") + ", " + back);
    }
  });

if (many)
  scene("the end of a position in many outcomes: the PC goes off in the middle, the next run says what is left, and the command that it names ends it", many, async (s) => {
    const kinds = (x: { outcomes: bigint[] }) => x.outcomes.filter(Boolean).length;
    await s.add();
    await s.execute(0);
    const had = await s.holds(), { at, of } = await s.step("middle", await s.steps("unwind", []));
    assert.equal((await s.run("queue", ["add-unwind", many.market, "--chain", String(many.chain)])).status, 0);
    s.net.fault({ kind: "kill-all", tx: at });
    await s.execute(undefined);
    await s.net.calm();
    const out = await s.execute(0), e = s.record().at(-1)!, has = await s.holds();
    console.log("# " + of.length + " transactions, and the PC goes off at number " + at + ": " + e.status + ", " + kinds(has) + " of " + kinds(had) + " outcomes are left");
    await s.oneOfEach();
    assert.deepEqual([e.kind, e.status, leftOf(e, s.tokens)], ["unwind", "partial", has.outcomes], out);
    // whichever way out it has taken: sold some of them, or bought the one that was missing for whole sets
    assert.ok(less(has.outcomes, had.outcomes).some(Boolean), "a part of it went through");
    const { out: status } = await s.run("status", []), told = /to end it +npm run (\S+) -- (.+)/.exec(status);
    assert.ok(await endsIt(s, told, status), status);
    const left = await s.holds();
    console.log("# after that command " + kinds(left) + " are left");
    await s.oneOfEach();
    // what nobody buys stays, but that is little
    assert.ok(kinds(left) < kinds(had) / 4 && left.cash > has.cash, kinds(left) + " outcomes are left");
  });

const [first] = places;
if (first) {
  scene("nothing is sent behind a transaction that waits; once it is cleared the next run knows what became of it", first, async (s) => {
    const { at, said } = await s.step("money");
    await s.add();
    await s.add();
    s.net.fault({ kind: "stuck", tx: at });
    // more than the step may cost, and little enough that clearing the way can be paid
    const out = await s.execute(3, { said, then: () => s.net.gasPrice(first.chain, ({ 1: "50", 10: "1", 100: "2000", 8453: "1" } as Record<number, string>)[first.chain]) });
    assert.deepEqual([s.record().map((e) => e.status), s.pending().length], [["unverified"], 1], out);
    assert.match(out, /^STUCK/m);
    assert.match(out.trim().split(/\r?\n/).filter((l) => !/exit code/.test(l)).at(-1)!, /^NOT ALL/);
    assert.match((await s.run("status", [])).out, /^STUCK/m);
    const counted = s.spent();
    // while the fee is that high: once it falls, what waits goes through by itself, and there is nothing to clear any more
    assert.equal((await s.run("unstick", ["--chain", String(first.chain), "--expect-account", "me", "--yes"])).status, 0);
    await s.net.gasPrice(first.chain, "0.001");
    const before = await s.holds(), later = await s.execute(0);
    assert.deepEqual([s.record().map((e) => e.status), s.pending().length], [["failed", "done"], 0], later);
    oneTrade(first, before, await s.holds());
    assert.ok(Math.abs(s.spent() - counted) < counted / 10, "the first was taken back and the second counts: " + s.spent() + " after " + counted);
  });

  scene("the end of a position, and the collecting of what was won, stop in the middle: the record says what the wallet holds, and the next run goes on from there", first, async (s) => {
    const { place } = s, there = ["--chain", String(place.chain)], over = (x: { outcomes: bigint[] }) => x.outcomes.every((a, i) => a < parseUnits(place.size, 18) / 1000n || s.sells[i] === false);
    if (place.chain === 1) {
      // Even with the smallest fees a position of less than a cent can be worth less than what it costs there to end it. Then nothing is begun that could stop
      await s.net.gasPrice(1, "0.0001");
      await s.add();
      await s.execute(0);
      const { out } = await s.run("unwind", [place.market, ...there, "--expect-account", "me", "--account", "me", "--dry-run"]);
      if (/would bring less than the fee for it/.test(out)) return console.log("# so small a position is not ended on Ethereum, because the fee would be more than what it brings");
    }
    // a command that looks at everything anew after a step that did not go through gives up when that happens for the third time
    for (const [kind, where, times = 1] of [["revert", "money"], ["revert", "middle", 3], ["kill-all", "middle"], ["revert", "last", 3], ["kill-all", "last"]] as const) {
      if (over(await s.holds())) {
        await s.add();
        await s.execute(0);
      }
      const before = await s.holds(), { at, of } = await s.step(where, await s.steps("unwind", []));
      assert.equal((await s.run("queue", ["add-unwind", place.market, ...there])).status, 0);
      for (let n = 0; n < times; n++) s.net.fault({ kind, tx: at + n });
      let out = await s.execute(undefined);
      await s.net.calm();
      if (kind === "kill-all") out = await s.execute(0);
      const e = s.record().at(-1)!, now = await s.holds(), moved = now.cash !== before.cash || less(now.outcomes, before.outcomes).some((x) => x);
      const what = kind + " at " + at + " of " + of.length + (times > 1 ? ", and at the next two" : "") + ", " + of[at - 1] + ": " + e.status;
      console.log("# the end of the position, " + what);
      await s.oneOfEach();
      assert.deepEqual([e.kind, e.status, s.pending()], ["unwind", over(now) ? "done" : moved ? "partial" : "failed", []], what + "\n" + out);
      if (e.status === "partial") assert.deepEqual(leftOf(e, s.tokens), now.outcomes, "the record names what is left");
    }
    assert.ok(over(await s.holds()), "in the end nothing is left of it that anybody buys");

    await s.add();
    await s.execute(0);
    await s.net.settle(place.chain, place.market, String(place.outcome), { wait: true });
    const before = await s.holds(), collect = async () => (await s.run("queue", ["redeem", "--yes", ...there])).out;
    for (const kind of ["revert", "kill-all"] as const) {
      const of = await s.steps("redeem", []);
      for (let n = 0; n < (kind === "revert" ? 3 : 1); n++) s.net.fault({ kind, tx: of.length + n });
      let out = await collect();
      await s.net.calm();
      if (kind === "kill-all") out = await collect();
      const now = await s.holds(), what = "collecting, " + kind + " at " + of.length + " of " + of.length + ": " + s.collected().map((e) => e.status).join(", ");
      console.log("# " + what);
      await s.oneOfEach();
      assert.deepEqual(s.collected().map((e) => e.status), kind === "revert" ? ["failed"] : ["failed", "done"], what + "\n" + out);
      assert.deepEqual(now.cash - before.cash, kind === "revert" ? 0n : before.outcomes[place.outcome], what + "\n" + out);
    }
    assert.match(await collect(), /: 0 resolved market\(s\) with something to collect/);
    assert.equal(s.collected().length, 2, "nothing is collected twice");
  });

  scene("the PC sleeps for an hour while the last transaction waits: the exchange does not take it any more, and that is said", first, async (s) => {
    const { at, of, said } = await s.step("last");
    await s.add();
    s.net.fault({ kind: "stuck", tx: at });
    const out = await s.execute(undefined, { said, then: () => s.net.jump(3600) });
    const [e] = s.record();
    assert.equal(e.status, first.route === "split" ? "partial" : "failed", out);
    if (first.route === "split") assert.deepEqual(sorted((await s.holds()).outcomes), afterSteps(of.slice(0, -1), first, s.tokens.length));
  });

  scene("what cannot be read is said, and the command does not end as if there was nothing", first, async (s) => {
    s.net.fault({ kind: "refuse", method: "eth_call" });
    const r = await s.run("queue", ["redeem", "--yes", "--chain", String(first.chain)]);
    assert.equal(r.status, 8, r.out);
    assert.match(r.out, /^NOT ALL/m);
  });

  const APPROVE = { BOT_MODE: "approve", PRIVATE_KEY: "" };
  /** One round of npm run approve. `press`: what the person does in the wallet with the one that is stuck. */
  async function approve(s: Scene, o: { stuck?: Where; press?: "Speed up" | "Cancel"; refuses?: number } = {}): Promise<{ out: string; e: Executed }> {
    const tx = o.stuck && (await s.step(o.stuck)).at;
    await s.add();
    if (tx) s.net.fault({ kind: "stuck", tx });
    const account = privateKeyToAccount(s.bot.key), wallet = createWalletClient({ account, transport: http(s.net.url + "/rpc/" + first.chain) });
    const press = async () => {
      const t = (await s.net.chain(first.chain)).txs.find((t) => !t.block && !t.replaced)!, more = (x: bigint) => (x * 13n) / 10n + 1n, cancel = o.press === "Cancel";
      await wallet.sendTransaction({ chain: null, to: cancel ? account.address : t.to, data: cancel ? "0x" : t.data, gas: cancel ? 60_000n : t.gas, nonce: t.nonce, maxFeePerGas: more(t.maxFee), maxPriorityFeePerGas: more(t.tip) });
    };
    let all = "", due = !!o.press;
    const { out } = await s.run("approve", ["--chain", String(first.chain)], { answers: ["y"], refuses: o.refuses, print: (text) => {
      all += text;
      if (due && all.includes("Your wallet lists it under Activity")) [due] = [false, void press()];
    } });
    await s.net.calm();
    return { out, e: s.record().at(-1)! };
  }
  scene("approve mode: what a person speeds up in the wallet is still the same trade; what they cancel, or say no to, is told at once", first, async (s) => {
    const before = await s.holds(), fast = await approve(s, { stuck: "money", press: "Speed up" });
    assert.equal(fast.e.status, "done", fast.out);
    const has = await s.holds();
    oneTrade(first, before, has);

    const no = await approve(s, { refuses: 1 });
    assert.deepEqual([no.e.status, no.e.reason!.includes("Nothing of this trade was sent")], ["declined", true], no.out);
    assert.doesNotMatch(no.out, /^HALF/m);

    const gone = await approve(s, { stuck: "last", press: "Cancel" });
    assert.equal(gone.e.status, first.route === "split" ? "partial" : "failed", gone.out);
    if (first.route !== "split") return;
    const told = /^HALF[\s\S]*?to end it +npm run (\S+) -- (.+)/m.exec(gone.out);
    assert.match(gone.out, /not done +sell .*(cancelled|took its place)/);
    if (!(await endsIt(s, told, "the person reads it where they are: " + gone.out))) return;
    // what has a pool is gone. The last token (Invalid) has none: what the trade before left of it stays, unless buying the rest of a set pays more
    const left = (await s.holds()).outcomes, invalid = left.pop()!;
    assert.ok(left.every((x) => x === 0n) && (invalid === 0n || invalid === has.outcomes.at(-1)), left + " and " + invalid);
  }, APPROVE);

  if (first.route === "split")
    scene("approve mode, a wallet that sends several calls one after the other: the PC goes off between them, and the next run tells the half that is there and does not ask about it again", first, async (s) => {
      const { at, of } = await s.step("money"), off = new AbortController();
      const mined = async () => (await s.net.chain(first.chain)).txs.filter((t) => t.block && isAddressEqual(t.from, s.bot.address)).length;
      await s.add();
      const before = await s.holds(), look = setInterval(() => void mined().then((n) => n >= at && off.abort()), 100);
      await s.run("approve", ["--chain", String(first.chain)], { answers: ["y"], batches: true, signal: off.signal, dark: off.signal });
      clearInterval(look);
      assert.deepEqual([off.signal.aborted, await mined(), s.pending().length], [true, at, 1], await s.net.show());
      const { out } = await s.run("approve", ["--chain", String(first.chain)], { answers: ["y", "y"], batches: true });
      const [e] = s.record(), has = less((await s.holds()).outcomes, before.outcomes);
      assert.deepEqual([e?.status, s.record().length, s.pending().length], ["partial", 1, 0], out);
      assert.deepEqual([sorted(has), leftOf(e, s.tokens)], [afterSteps(of.slice(0, at), first, s.tokens.length), has], "made once, and all of it is written down");
      await endsIt(s, /^HALF[\s\S]*?to end it +npm run (\S+) -- (.+)/m.exec(out), out);
    }, APPROVE);
}
