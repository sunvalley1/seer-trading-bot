/**
 * The acceptance test: every kind of market that Seer has, from the first purchase to the payout, by the bot's own commands with --yes
 * on the test chain (tests/live/chain).
 *
 *  - The 23 kinds with a pool: an outcome is bought in its pool and sold again; complete sets are made and what is not wanted of them
 *    sold, then all of it is put together again, up to the money; then it is bought once more, its answer comes, and it is cashed in.
 *  - The 6 kinds without a pool, and the contest that Seer replaced: refused, and what somebody holds there turns into money again.
 *  - The markets that were picked because something is special about them.
 *  - The decision markets (futarchy): bought and left at once, sold and taken back, and held until their answer wins, another one does,
 *    or Invalid. For one that hangs on another also: the one above ends another way.
 *
 *   node node_modules/tsx/dist/cli.mjs --test tests/live/kinds.live.ts
 *   node node_modules/tsx/dist/cli.mjs --test --test-name-pattern "Gnosis, a number" tests/live/kinds.live.ts     only some of them
 *
 * Each test has a chain of its own and takes three to fifteen minutes: run parts of the file at the same time. For every command a
 * line is printed that starts with "@@ ": what kind of market it is, the chain, the market, the command and what came of it, as JSON.
 * SHOW=1 prints everything the commands say.
 *
 * The markets were open on 27 December 2026. Some had been closed by then: those are looked at on an older block, when they were open.
 */
import "../../src/env.js";
import assert from "node:assert/strict";
import { encodeAbiParameters, formatUnits, isAddressEqual, keccak256, numberToHex as hex, parseEther, type Address, type Hex } from "viem";
import { getPublicClient } from "../../src/clients.js";
import { CHAIN_SHORT, SEER_ADDRESSES, type ChainId } from "../../src/config.js";
import { readPath, type Level, type Path } from "../../src/path.js";
import { payout } from "./chain/markets.js";
import { near, say, scene as anyScene, type Scene } from "./scene.js";

type Has = (token: Address) => number;
/** What a command changed: the money that came (or went, below zero), and of each outcome of the market what there is now and how much more. */
interface Changed {
  out: string;
  status: number | null;
  money: number;
  now: number[];
  more: number[];
  /** tokens of the market above, which this one is made from */
  above: number;
}
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
/** the first line of what a command says that starts like this, without its heading */
const line = (out: string, heading: string) => (new RegExp("^" + heading + " +(.*)$", "m").exec(out)?.[1] ?? "").trim();
/** the sentence with which it says no */
const refusal = (out: string) => (line(out, "REFUSED") || line(out, "NO WAY OUT\\.") || out.trim().split("\n").filter((l) => l.trim() && !/^(LOG|MARKET|SIGNER|BOT|usage)/.test(l)).at(-1) || "").trim();

/** One market, followed from command to command. */
class Walk {
  readonly low: Level;
  constructor(readonly s: Scene, readonly what: string, readonly path: Path, readonly symbol: string, readonly remark = "") {
    this.low = path.levels[path.levels.length - 1];
  }
  name = (i: number) => (i === this.low.tokens.length - 1 ? "Invalid" : '"' + this.low.outcomes[i] + '"');
  async held(): Promise<Has> {
    const all = await this.s.net.holdings(this.s.chain, this.s.bot.address);
    return (token) => { const h = all.find((x) => isAddressEqual(x.token, token)); return h ? Number(formatUnits(h.amount, h.decimals)) : 0; }; // prettier-ignore
  }
  row(command: string, result: string): void {
    console.log("@@ " + JSON.stringify({ what: this.what, chain: this.s.chain, market: this.low.market, remark: this.remark, command, result }));
  }
  /** Runs a command that may send, and writes its row. */
  async go(name: string, args: string[], says: (c: Changed) => string, status: number | number[] = 0): Promise<Changed> {
    const before = await this.held(), all = [this.low.market, "--chain", String(this.s.chain), ...args];
    const { out, status: ended } = await this.s.run(name, [...all, "--expect-account", "me", "--yes"], status), after = await this.held();
    const c: Changed = { out, status: ended, money: after(this.path.collateral) - before(this.path.collateral), now: this.low.tokens.map(after), more: this.low.tokens.map((t) => after(t) - before(t)), above: this.path.levels.length > 1 ? after(this.low.own) - before(this.low.own) : 0 };
    this.row("npm run " + name + " -- " + all.join(" ") + " --yes", says(c));
    return c;
  }
  /** What everything in the wallet pays that belongs to this market or to one above it, as the settled markets say it. */
  async due(): Promise<number> {
    const chain = await this.s.net.chain(this.s.chain), held = await this.held();
    let worth = 1, above: number[] = [], total = 0;
    for (const l of this.path.levels) {
      if (l.parentSlot !== undefined) worth *= above[l.parentSlot] ?? 0;
      above = await payout(chain, l.market);
      total += worth * sum(l.tokens.map((t, i) => held(t) * (above[i] ?? 0)));
    }
    return total;
  }
  /** Tokens as somebody has them who made complete sets out of money: all outcomes here, and in the markets above all but the one that the next market is made from. */
  async sets(amount: string): Promise<void> {
    const { levels, collateral } = this.path, { net, chain, bot } = this.s;
    for (const [i, l] of levels.entries()) await net.give(chain, bot.address, l.market, i === levels.length - 1 ? "all" : [...l.tokens.keys()].filter((slot) => slot !== levels[i + 1].parentSlot), amount, collateral);
  }
  /** The answer comes, for every market above too, and what is held is cashed in. */
  async cashIn(answer: string, how: string): Promise<Changed> {
    const pays = await this.s.net.settle(this.s.chain, this.low.market, answer, { parents: true }), due = await this.due();
    const paid = pays.flatMap((x, i) => (x ? [this.name(i) + " pays " + say(x)] : []));
    const c = await this.go("redeem", [], ({ money }) => how + ": " + (paid.length > 4 ? paid.length + " outcomes pay" : paid.join(", ")) + ". Brought " + say(money) + " " + this.symbol + "; all that is held was worth " + say(due));
    near(c.money, due, "what the tokens pay");
    return c;
  }
}

/** The answer that makes an outcome win: a number three quarters of the way to its side, an outcome among two right ones, three times the number of each other one. */
const winner = ({ type, low, high, tokens }: Level, o: number): string => {
  if (type === "scalar") return formatUnits(o ? (low + 3n * high) / 4n : (3n * low + high) / 4n, 18);
  if (type === "multi-select") return [o, o ? 0 : 1].join(",");
  return type === "multi-scalar" ? tokens.slice(1).map((_, i) => (i === o ? 3 : 1)).join(",") : String(o);
};

/** The oracle keeps a question as a struct in its mapping number 4. Without a time at which its answer is final it has none. */
async function unanswered(s: Scene, market: Address): Promise<void> {
  const oracle = SEER_ADDRESSES[s.chain].Reality, chain = await s.net.chain(s.chain);
  for (const question of (await s.net.read(s.chain, market, "questionsIds() returns (bytes32[])")) as Hex[]) {
    const place = BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [question, 4n]))), at = (i: bigint) => hex(place + i, { size: 32 });
    const times = BigInt((await chain.handle("eth_getStorageAt", [oracle, at(1n), "latest"])) as Hex) & ~(0xffffffffn << 224n), none = hex(0n, { size: 32 });
    await chain.put({ [oracle]: { stateDiff: { [at(1n)]: hex(times, { size: 32 }), [at(4n)]: none, [at(5n)]: none, [at(6n)]: none } } });
  }
}

/** Many of these pools hold less than the smallest trade that the bot makes (MIN_TRADE), and that rule is not what is looked at here. */
const scene: typeof anyScene = (name, chain, work, o = {}) => anyScene(name, chain, work, { ...o, env: { MIN_TRADE: "0.0001", ...o.env } });
const APPROVE = { BOT_MODE: "approve", PRIVATE_KEY: "" };
/** Where a pool holds a few cents, the network's fee is made next to nothing: the rule about fees would refuse the trade, and rightly. */
const CENTS: Partial<Record<ChainId, string>> = { 1: "0.0001", 10: "0.00001", 8453: "0.0000001" };
/** what is not as it is on the chain, or for a bot that trades by itself: it stands in the table, too */
const apart = (remark?: string, cheap?: boolean, person?: boolean) => [remark, cheap && "the network's fee is next to nothing here", person && "a person confirms"].filter(Boolean).join("; ");

// ---------------------------------------------------------------- the kinds with a pool

interface Kind {
  what: string;
  chain: ChainId;
  market: Address;
  /** this outcome is bought for so much, and it wins in the end */
  buy: [number, string];
  /** so many complete sets are made: of two outcomes this one is kept, of more this one is sold */
  make: [number, string];
  /** the pools hold only cents */
  cents?: true;
  /** only a person may decide here: whoever answers first has to put little behind the answer, or a lot, or nothing prices the money */
  person?: true;
  at?: bigint;
  /** Its only pool was made after the first answer came. Without that answer it is the market that a bot could have bought in. */
  answered?: true;
  more?: string[];
  /** for the way out */
  leave?: string[];
  /** the root's money, where it is not that of the chain */
  money?: string;
  remark?: string;
}
const KINDS: Kind[] = [
  { what: "one of two", chain: 1, market: "0xcE3672bF760a59Aa7c41E2dF386b51EF41F09cc7", buy: [0, "0.4"], make: [1, "1.6"], cents: true, person: true, more: ["--max-slippage", "0.3"], leave: ["--max-slippage", "0.5"], remark: "the pool holds 3 sDAI, and less than this is not worth the gas" },
  { what: "one of two", chain: 10, market: "0x42D90D831665fefa5d46179C825AD0923db65430", buy: [1, "1"], make: [0, "1"] },
  { what: "one of two, a pool that takes 0.3%", chain: 10, market: "0xD5BCB8130233762Fe9e17aA2232184A44c58c661", buy: [1, "0.005"], make: [0, "0.01"], cents: true, person: true },
  { what: "a number", chain: 10, market: "0xEcF4Ec85e832fdE21Bdc23945AFBcd32F032fE89", buy: [1, "0.003"], make: [0, "0.005"], cents: true, person: true },
  { what: "several right answers", chain: 10, market: "0xCe79f7ecfDC5ac831859B011cDf78Ea082e9c7d8", buy: [1, "0.02"], make: [1, "0.05"], cents: true },
  { what: "a number, below a market", chain: 10, market: "0x56b26F6beb4f60C3Cc45dA4695Fc208dd4f54c1F", buy: [1, "0.1"], make: [0, "0.2"], cents: true, remark: "in place of 0xB547C18FdaeB6145783EE580c9d2808E0c75A4F0, which Seer has replaced since and which is refused" },
  { what: "a number, below a market, pools against the money itself", chain: 10, market: "0x86Be76D97F25992Fa01F3559Cf77aDCDa3D54513", buy: [1, "0.005"], make: [0, "0.005"], cents: true, more: ["--pools", "root"] },
  { what: "a number, two markets deep", chain: 10, market: "0xc53217f3Ca3371921076c4e7Ea9457Ea3b758317", buy: [1, "1"], make: [0, "2"] },
  { what: "one of eight, pools of Uniswap v4", chain: 10, market: "0x99300070b48fa4Fcad5E5fD0F8b99D618E96ebD7", buy: [1, "0.003"], make: [1, "0.04"], cents: true },
  { what: "one of two, pools that take 0.3%", chain: 8453, market: "0xD5BCB8130233762Fe9e17aA2232184A44c58c661", buy: [0, "0.01"], make: [1, "0.01"], cents: true },
  { what: "a number", chain: 8453, market: "0x60A002f728ad76A5Aaa3e5934C904De7a556343D", buy: [0, "0.05"], make: [1, "0.05"], cents: true, person: true },
  { what: "one of two", chain: 8453, market: "0x522208f398Ce55eB3Dabe3643afcFEC008945944", buy: [1, "0.5"], make: [0, "0.5"], cents: true },
  { what: "one of two, pools of Uniswap v4", chain: 8453, market: "0x9BffC2BBC5eB21cabf357E7E571e8B27948c4893", buy: [0, "0.02"], make: [1, "0.04"], cents: true, answered: true, remark: "its answer is taken away first: the pool was made after it, so nobody could ever buy there" },
  { what: "a number, pools of Uniswap v4", chain: 8453, market: "0xd3A23E8B6a1E8D12a3E7e844823E6Cf5ed1B3449", buy: [0, "0.005"], make: [1, "0.03"], cents: true },
  { what: "one of two", chain: 100, market: "0x0b5f90febc2fC44C43985B2a712f159cA059D93A", buy: [1, "5"], make: [0, "5"] },
  { what: "one of two, below a market", chain: 100, market: "0xFe414db77dA686f2050877565b7223b7dA4b7c36", buy: [1, "5"], make: [0, "5"], at: 49869090n, remark: "on 19 December 2026, before the oracle closed its question as asked too early" },
  { what: "several numbers", chain: 100, market: "0xAbE35cF0953169D9384F5953633f02996B4802f9", buy: [0, "2"], make: [0, "5"], at: 44481125n, remark: "on 3 February 2026, the last time that it was open" },
  { what: "a number", chain: 100, market: "0x736feAf877De6523cA001Ab3e3a229e80D7Af00B", buy: [1, "2"], make: [0, "2"], at: 49300313n, remark: "on 16 November 2026, before its first answer" },
  { what: "several right answers", chain: 100, market: "0xB4EAa4854109fF91A677553BC0769Fdb7BC268A3", buy: [4, "0.1"], make: [4, "0.2"], at: 49869090n, remark: "on 19 December 2026, before it was settled" },
  { what: "a number, below a market", chain: 100, market: "0x5112420C1f41AB2A8895805a0A672dFAeB76b05E", buy: [0, "2"], make: [1, "2"] },
  { what: "one of 67, below a market", chain: 100, market: "0x42E05A352BA4f0A9C1a28d449E17844c97257B23", buy: [52, "0.3"], make: [52, "3"], at: 49869090n, remark: "level 2 of an opportunity, on 19 December 2026, before it was closed" },
  { what: "one of 67, two markets deep", chain: 100, market: "0x3b31FD716d7149E3D2040E920836EC08Aa8cC719", buy: [3, "0.3"], make: [3, "3"], at: 49869090n, remark: "level 3 of the same opportunity" },
  { what: "one of two, made from Circles", chain: 100, market: "0x64619526Ca4aC214491DBb2EF45bA7276E9Ff671", buy: [1, "1"], make: [0, "1"], person: true, money: "s-gCRC", more: ["--usd", "0.1"] },
];
const SYMBOL: Record<ChainId, string> = { 1: "sDAI", 10: "sUSDS", 100: "sDAI", 8453: "sUSDS" };

for (const k of KINDS)
  scene("kind: " + CHAIN_SHORT[k.chain] + ", " + k.what, k.chain, async (s) => {
    if (k.answered) await unanswered(s, k.market);
    const path = await readPath(getPublicClient(k.chain), k.chain, k.market), over = !k.at && path.levels.find((l) => l.payouts);
    if (over) return s.t.skip("settled by now: " + over.market);
    const w = new Walk(s, k.what, path, k.money ?? SYMBOL[k.chain], apart(k.remark, k.cents, k.person)), { low, symbol } = w, [o, size] = k.buy, [m, sets] = k.make, many = low.tokens.length > 3;
    if (k.money) await s.net.fund(k.chain, s.bot.address, { token: path.collateral, cash: "100" });
    const buy = ["--outcome", String(o), "--route", "direct", "--size", size, ...(k.more ?? [])];

    const bought = await w.go("trade", buy, (c) => "bought " + say(c.more[o]) + " " + w.name(o) + " for " + say(-c.money) + " " + symbol);
    near(-bought.money, Number(size), "what was paid");
    assert.ok(bought.more[o] > 0, bought.out);
    const sold = await w.go("unwind", k.leave ?? [], (c) => "sold again: " + say(c.money) + " of " + say(-bought.money) + " " + symbol + " came back, and " + (c.now[o] ? say(c.now[o]) + " " + w.name(o) + " stays" : "nothing of it stays"));
    assert.match(sold.out, /^ {2}tx (?:sell|merge) /m);
    assert.ok(sold.money > 0.8 * Number(size) && sold.money < 1.02 * Number(size) && sold.now[o] < 0.02 * bought.more[o], sold.out);

    const first = await s.has(path.collateral), kept = [...low.tokens.keys()].filter((i) => (many ? i !== m : i === m));
    const made = await w.go("trade", ["--outcome", String(m), "--route", many ? "fade" : "split", "--size", sets, ...(k.more ?? [])], (c) => "made " + sets + " complete sets and sold " + (many ? w.name(m) : "the other one") + ": " + (kept.length > 1 ? say(Math.min(...kept.map((i) => c.more[i]))) + " of each other outcome stay" : say(c.more[m]) + " " + w.name(m) + " stay") + ", for " + say(-c.money) + " " + symbol + " in the end" + (c.above > 0 ? ", and the sale brought " + say(c.above) + " tokens of the market above" : ""));
    for (const i of kept) near(made.more[i], Number(sets), "what is kept", 0.02);
    const merged = await w.go("unwind", ["--merge-only", ...(k.leave ?? [])], (c) => "bought back what was missing and put the sets together" + (path.levels.length > 1 ? ", here and in the " + (path.levels.length > 2 ? path.levels.length - 1 + " markets" : "market") + " above" : "") + ": " + say(c.money) + " " + symbol + " came back");
    assert.match(merged.out, /^ {2}tx merge /m);
    const cost = first - (await s.has(path.collateral));
    assert.ok(cost < 0.15 * Number(sets) && cost > -0.1 * Number(sets), "out and in again cost " + cost + " of " + sets + "\n" + merged.out);

    // what stayed of all that is no holding that stands in the way
    const again = await w.go("trade", buy, (c) => "bought once more: " + say(c.more[o]) + " " + w.name(o));
    assert.ok(again.more[o] > 0.9 * bought.more[o], again.out);
    const end = await w.cashIn(winner(low, o), w.name(o) + (low.type === "scalar" ? " is right for the most part" : " is right"));
    assert.ok(end.money > 0.3 * again.more[o]);
  }, { at: k.at, gwei: k.cents && CENTS[k.chain], ...(k.person ? { env: APPROVE, person: {} } : {}) }); // prettier-ignore

// ---------------------------------------------------------------- the kinds without a pool, and what else is closed

/** [what, chain, market, why nobody opens anything there, an older block] */
const NO_POOL: Array<{ what: string; chain: ChainId; market: Address; why: RegExp; at?: bigint; open?: true; remark?: string }> = [
  { what: "several numbers, no pool", chain: 10, market: "0x52f80FC4fa783AB5850d1658589284c47a21B3b7", why: /a contest that Seer set up wrongly and made again/ },
  // six of its 31 questions have no answer yet, and the others are final: nothing can settle it now
  { what: "several numbers, below a market, no pool", chain: 10, market: "0x0Bc0A6C2C7BEB22303259aC75701Ec4461F8B321", why: /questions behind this market are answered for good/, open: true, remark: "some of its answers are final and the others missing, so it cannot be settled now" },
  { what: "several numbers, below a market, no pool", chain: 10, market: "0x5C351B7Cd4c4b92C783cf79f117258E63c781124", why: /There is no money in this market's pools now/, remark: "a second one of the kind, without any answer; its pools are empty" },
  { what: "several right answers, below a market, no pool", chain: 10, market: "0x99A941135226813037E15e34956FdD79761307d3", why: /Nobody has made a pool for this market/ },
  { what: "one of two, below a market, no pool", chain: 8453, market: "0xC122fdF9111A2CBa1E351d2323A1921d6Bf1535F", why: /Nobody has made a pool for this market/ },
  { what: "several right answers, below a market, no pool", chain: 100, market: "0x07CA3348342bb234aEcc1bBc7578D34814Dc83C4", why: /Nobody has made a pool for this market/ },
  { what: "a number, two markets deep, no pool", chain: 100, market: "0xBbC8b4841E9dA349E7F8d0730679465C04B64000", why: /Nobody has made a pool for this market/ },
  { what: "a number, below a market", chain: 10, market: "0xB547C18FdaeB6145783EE580c9d2808E0c75A4F0", why: /a contest that Seer set up wrongly and made again/, remark: "it has pools, but Seer has replaced it" },
];
for (const n of NO_POOL)
  scene("no pool: " + CHAIN_SHORT[n.chain] + ", " + n.what + " " + n.market.slice(0, 6), n.chain, async (s) => {
    const w = new Walk(s, n.what, await readPath(getPublicClient(n.chain), n.chain, n.market), SYMBOL[n.chain], n.remark), before = await s.cash();
    for (const route of ["direct", "split"]) {
      const no = await w.go("trade", ["--outcome", "0", "--route", route, "--size", "1"], (c) => "refused: " + refusal(c.out), 3);
      assert.match(no.out, n.why);
    }
    assert.equal(await s.cash(), before);
    await w.sets("2");
    const back = await w.go("unwind", [], (c) => "2 complete sets, made from 2 " + w.symbol + ", brought " + say(c.money) + " " + w.symbol);
    assert.ok(back.money > 1.999 && back.money < 2.6, back.out);
    if (n.open) return;
    await w.sets("1");
    await w.cashIn(winner(w.low, 0), "answered " + winner(w.low, 0).slice(0, 40));
  }, { at: n.at }); // prettier-ignore

// ---------------------------------------------------------------- markets with something special about them

/** A row for a command that reads, or that is refused before the market is even known. */
async function look(s: Scene, what: string, market: Address, name: string, args: string[], says: (out: string) => string, status: number | number[] = 0): Promise<string> {
  const { out } = await s.run(name, args, status);
  console.log("@@ " + JSON.stringify({ what, chain: s.chain, market, remark: "", command: "npm run " + name + " -- " + args.join(" "), result: says(out) }));
  return out;
}
const app = (chain: ChainId, market: Address) => "https://app.seer.pm/markets/" + chain + "/" + market;

/** [what, chain, market]: what the market depends on did not happen. */
const DEAD: Array<[string, ChainId, Address]> = [
  ["a dead branch with 25 pools", 10, "0xe6BD2FEC439987717e5F173DE6C85816710DA20C"],
  ["a dead branch that looks good", 100, "0xc0dab34c6c2008391bdc742cec0bd0afb60d4d59"],
];
for (const [what, chain, market] of DEAD)
  scene("special: " + what, chain, async (s) => {
    const w = new Walk(s, what, await readPath(getPublicClient(chain), chain, market), SYMBOL[chain], "its pools are against tokens of the market above, and those pay nothing any more either");
    const no = await w.go("trade", ["--outcome", "0", "--route", "direct", "--size", "1"], (c) => "refused: " + refusal(c.out), 3);
    assert.match(no.out, /got nothing there\. So the tokens of this market will never pay anything/);
    assert.equal(no.money, 0);
    await s.net.give(chain, s.bot.address, market, [0, 1, 2], "3", w.path.collateral);
    const out = await w.go("unwind", [], (c) => (c.status ? "nothing to get: " + refusal(c.out) : "sold: " + say(c.money) + " " + w.symbol + " for what will never pay anything"), [0, 3]);
    assert.ok(out.money >= 0);
  });

scene("special: settled, and the market above paid it nothing", 100, async (s) => {
  const market: Address = "0x8de7c9edffd6aa3dfc63f6624610d7a3e6111243", w = new Walk(s, "settled, and the market above paid it nothing", await readPath(getPublicClient(100), 100, market), SYMBOL[100]);
  await s.net.give(100, s.bot.address, market, "all", "1", w.path.collateral);
  const none = await w.go("redeem", [], (c) => line(c.out, "LOST") + " | " + c.out.trim().split("\n").at(-1)!.trim());
  assert.equal(none.money, 0);
  assert.match(none.out, /Nothing to redeem: the wallet holds nothing here that pays now\./);
  assert.ok(none.now.every((x) => x === 1), "the tokens are still there");
});

/** The first complete set of a market with many outcomes makes a token contract for each of them. No such market has a pool, so `trade` refuses it, and this sends the same call with the bot's own function. */
const FIRST_SET = `import "./src/env.js";
import { erc20Abi, parseUnits } from "viem";
import { getPublicClient, getWalletClient } from "./src/clients.js";
import { SEER_ADDRESSES } from "./src/config.js";
import { seerRouterAbi } from "./src/dex.js";
import { seerRouter } from "./src/trade.js";
import { sendAndWait } from "./src/tx.js";
const market = process.argv[2], client = getPublicClient(10), wallet = getWalletClient(10), token = SEER_ADDRESSES[10].Collateral, amount = parseUnits("1", 18), say = (l) => console.log(l);
try {
  await sendAndWait(wallet, client, 10, { address: token, abi: erc20Abi, functionName: "approve", args: [seerRouter(10), amount] }, "approve", say);
  await sendAndWait(wallet, client, 10, { address: seerRouter(10), abi: seerRouterAbi, functionName: "splitPosition", args: [token, market, amount] }, "make the first complete set", say);
} catch (e) {
  console.log("REFUSED  " + e.message);
  process.exitCode = 3;
}
`;
scene("special: the first complete set of a market with 68 and with 100 outcomes", 10, async (s) => {
  const [some, many]: Address[] = ["0xe38f6a12320Ce4e1a7ca682b3058C09796F31996", "0x89ca660d0d9a41E5b11cca5bDBCD6EE61d60BFA5"], MOST = 16_777_216n, probe = "sendAndWait() of src/tx.ts with the first splitPosition()";
  s.bot.write("first-set.ts", FIRST_SET);
  for (const [what, market, why] of [["the first complete set of 68 outcomes", some, /Nobody has made a pool for this market/], ["the first complete set of 100 outcomes", many, /two outcomes called "Invalid"/]] as const) {
    const out = await look(s, what, market, "trade", [market, "--chain", "10", "--outcome", "0", "--route", "split", "--size", "1", "--expect-account", "me", "--yes"], (o) => "refused: " + refusal(o), 3);
    assert.match(out, why);
  }
  const put = (what: string, market: Address, result: string) => console.log("@@ " + JSON.stringify({ what, chain: 10, market, remark: "", command: probe, result }));
  await s.run("first-set.ts", [some]);
  const { txs } = await s.net.chain(10), last = txs[txs.length - 1], used = last.gasUsed;
  put("the first complete set of 68 outcomes", some, "sent with a limit of " + last.gas + " gas, the most that one transaction may have" + (used ? ", and used " + used : "") + "; the wallet has " + (await s.net.holdings(10, s.bot.address)).filter((h) => h.amount === parseEther("1")).length + " new tokens");
  assert.equal(last.gas, MOST);
  assert.ok((await s.net.holdings(10, s.bot.address)).filter((h) => h.amount === parseEther("1")).length >= 68);
  const { out } = await s.run("first-set.ts", [many], 3);
  put("the first complete set of 100 outcomes", many, "refused: " + refusal(out));
  assert.match(out, /is too big for one transaction: it needs more than the 16\.8 million gas that one may have/);
});

scene("special: one address, two markets", 10, async (s) => {
  const both: Address = "0x522208f398Ce55eB3Dabe3643afcFEC008945944", what = "one address, two markets";
  const none = await look(s, what, both, "market", [both], refusal, [1, 2]);
  assert.match(none, /Optimism/);
  assert.match(none, /Base/);
  assert.match(await look(s, what, both, "trade", [both, "--outcome", "0", "--route", "split", "--size", "1", "--expect-account", "me", "--yes"], refusal, [1, 2, 3]), /Optimism[^]*Base|Base[^]*Optimism/);
  const names = [];
  for (const chain of [8453, 10] as const) names.push(line(await look(s, what, both, "market", [app(chain, both), "--activity-timeout", "1"], (o) => line(o, "MARKET")), "MARKET"));
  assert.notEqual(names[0], names[1]);
  assert.equal(await s.cash(), 200);
});

scene("special: a market made up below a real one's name", 100, async (s) => {
  const fake: Address = "0xa99c9635362EF29c8A9bc3b6Cc54DC0588329F5a", what = "a market that hangs on a contract that is not Seer's";
  for (const [name, args] of [["market", []], ["plan", ["--own", "0=0.9"]], ["trade", ["--outcome", "0", "--route", "split", "--size", "1", "--expect-account", "me", "--yes"]], ["unwind", ["--expect-account", "me", "--yes"]], ["redeem", ["--expect-account", "me", "--yes"]]] as const)
    assert.match(await look(s, what, fake, name, [app(100, fake), ...args], refusal, [1, 2, 3]), /none of Seer's factories on Gnosis made/, name);
  assert.equal(await s.cash(), 200);
});

scene("special: no pool of its own, and 98 markets below", 10, async (s) => {
  const top: Address = "0x37ab5CbEee3A32289430e5D38B914Ec7F580FD87", what = "no pool of its own, 98 markets below that have one";
  const out = await look(s, what, top, "market", [app(10, top), "--activity-timeout", "1"], (o) => line(o, "NEW") + " | " + line(o, "MARKETS") + " ... npm run group " + line(o, "  npm run group"));
  assert.match(out, /Nobody has made a pool for this market/);
  assert.match(out, /^MARKETS +Nobody trades this market itself\. 98 that depend on its answer are traded, the first 12 of them:$/m);
  assert.match(out, /^ {2}npm run group -- 0x37ab5CbEee3A32289430e5D38B914Ec7F580FD87 --chain 10 shows all of them in one table/m);
  assert.match(await look(s, what, top, "trade", [top, "--chain", "10", "--outcome", "0", "--route", "split", "--size", "1", "--expect-account", "me", "--yes"], (o) => "refused: " + refusal(o), 3), /Nobody has made a pool/);
});

scene("special: made from Circles, which nothing prices in dollars", 100, async (s) => {
  const market: Address = "0x64619526Ca4aC214491DBb2EF45bA7276E9Ff671", what = "made from Circles";
  assert.match(await look(s, what, market, "market", [market, "--chain", "100", "--activity-timeout", "1"], (o) => o.split("\n").filter((l) => /^ +[01] +"/.test(l)).slice(0, 2).map((l) => l.trim().replace(/ +/g, " ")).join("; ")), /s-gCRC/); // prettier-ignore
  assert.match(await look(s, what, market, "plan", [market, "--chain", "100", "--own", "1=0.85", "--weight", "0.8", "--bankroll", "50", "--account", "me"], refusal, 2), /Nothing says what one s-gCRC is worth in dollars/);
}, { env: APPROVE, person: {} });

scene("special: pools with cents and nothing to buy", 8453, async (s) => {
  const market: Address = "0xC80800D4A81616424e39886F842d9D217d34B164", what = "pools with a few cents and no tokens";
  await look(s, what, market, "market", [market, "--chain", "8453", "--activity-timeout", "1"], (o) => o.split("\n").filter((l) => /^ +[01] +"/.test(l)).slice(0, 2).map((l) => l.trim().replace(/ +/g, " ")).join("; "));
  assert.match(await look(s, what, market, "plan", [market, "--chain", "8453", "--own", "1=0.9", "--weight", "0.9", "--bankroll", "50", "--account", "me"], (o) => line(o, "PLAN") || o.split("\n").find((l) => /^PLAN/.test(l)) || refusal(o)), /no trade/);
  const no = await look(s, what, market, "trade", [market, "--chain", "8453", "--outcome", "1", "--route", "direct", "--size", "0.01", "--expect-account", "me", "--yes"], (o) => "refused: " + refusal(o), 3);
  assert.match(no, /^REFUSED/m);
  assert.equal(await s.cash(), 200);
}, { gwei: CENTS[8453], env: APPROVE, person: {} });

scene("special: an opportunity, one link for three markets", 100, async (s) => {
  const link = "https://opportunity.seer.pm/markets/100/0x721D26f77e9d0Cc25B540af979C5e8e0A8f2B96a", top: Address = "0x721D26f77e9d0Cc25B540af979C5e8e0A8f2B96a", what = "an opportunity, one link for three markets";
  assert.match(await look(s, what, top, "market", [link], refusal, 2), /^That link stands for 3 markets\..* npm run group with the same link shows all of them\.$/m);
  const all = await look(s, what, top, "group", [link], (o) => line(o, "GROUP") + " " + line(o, "IN ALL"));
  assert.equal(new Set(all.match(/0x[0-9a-fA-F]{40}/g)?.map((a) => a.toLowerCase())).size, 3, all);
});

// ---------------------------------------------------------------- decision markets

interface Proposal {
  what: string;
  chain: ChainId;
  market: Address;
  /** the asset is bought with so much money for the case that this answer wins */
  buy: [number, string];
  /** another answer than that */
  other: string;
  /** so much of the asset is sold for the case that this answer wins */
  sell?: [number, string];
  /** What trade and unwind have to be told in a pool so small. Only somebody who confirms each trade may allow that much. */
  more?: string[];
  /** the proposal above, the answer that it hangs on and another one */
  above?: { market: Address; yes: string; no: string };
  at?: bigint;
}
const PROPOSALS: Proposal[] = [
  { what: "a decision, two answers", chain: 100, market: "0x3D076d5d12341226527241f8a489D4A8863B73e5", buy: [0, "0.5"], other: "1", sell: [1, "0.01"], at: 49869090n },
  { what: "a decision, three answers", chain: 100, market: "0x36d2421f5E0BE0e46E3bb0da5CEDE7907A6f28B8", buy: [1, "0.05"], other: "0", sell: [1, "10"] },
  { what: "a decision, below another one", chain: 100, market: "0x599A3231370d0c5bfDD94661c74d6a9A614E5d70", buy: [0, "0.05"], other: "1", sell: [0, "10"], above: { market: "0x36d2421f5E0BE0e46E3bb0da5CEDE7907A6f28B8", yes: "2", no: "0" } },
  { what: "a decision, four answers, paid in wstETH", chain: 1, market: "0x03BCDee923e31781790A9eA57f788D0032dA2458", buy: [2, "0.0006"], other: "0", more: ["--max-slippage", "0.4"] },
  { what: "a decision, two answers, paid in USDS", chain: 1, market: "0x1c2431C7cea09eDEec403a550D828Df20a4Ea147", buy: [0, "1"], other: "1" },
];
/** A wallet at a proposal: its money, its asset, and rows for the table. */
async function deciding(s: Scene, p: Proposal) {
  const [asset, money] = (await Promise.all(["collateralToken1", "collateralToken2"].map((f) => s.net.read(p.chain, p.market, f + "() returns (address)")))) as Address[];
  const [unit, coin] = (await Promise.all([asset, money].map((t) => s.net.read(p.chain, t, "symbol() returns (string)")))) as string[];
  if (!isAddressEqual(money, SEER_ADDRESSES[p.chain].Collateral)) await s.net.fund(p.chain, s.bot.address, { token: money, cash: "5" });
  const purse = async () => ({ money: await s.has(money), asset: await s.has(asset) });
  return {
    asset, unit, coin, purse,
    /** what the wallet has of the asset for the case that was bought: of the parts of the money it has as much as went in */
    async part(): Promise<number> {
      const all = (await s.net.holdings(p.chain, s.bot.address)).filter((h) => h.amount > 0n && ![asset, money, SEER_ADDRESSES[p.chain].Collateral].some((t) => isAddressEqual(h.token, t))).map((h) => Number(formatUnits(h.amount, h.decimals)));
      // a speck of the money stays when somebody has left before
      const parts = all.filter((x) => Math.abs(x / Number(p.buy[1]) - 1) > 0.01);
      assert.equal(parts.length, 1, "one part of the asset: " + all.join(", "));
      return parts[0];
    },
    async go(name: string, args: string[], says: (more: { money: number; asset: number }) => string): Promise<{ out: string; money: number; asset: number }> {
      const before = await purse(), all = [p.market, "--chain", String(p.chain), ...args], { out } = await s.run(name, [...all, "--expect-account", "me", "--yes"]), after = await purse();
      const more = { money: after.money - before.money, asset: after.asset - before.asset };
      console.log("@@ " + JSON.stringify({ what: p.what, chain: p.chain, market: p.market, remark: apart(p.at ? "on 19 December 2026, before its first answer" : undefined, p.chain === 1, !!p.more), command: "npm run " + name + " -- " + all.join(" ") + " --yes", result: says(more) }));
      return { out, ...more };
    },
  };
}
for (const p of PROPOSALS) {
  const [a, size] = p.buy, more = p.more ?? [], buy = ["--outcome", String(a), "--route", "buy", "--size", size, ...more], o = { at: p.at, gwei: p.chain === 1 ? CENTS[1] : undefined, ...(p.more ? { env: APPROVE, person: {} } : {}) };
  const settle = async (s: Scene, answer: string) => {
    if (p.above) await s.net.settle(p.chain, p.above.market, p.above.yes);
    await s.net.settle(p.chain, p.market, answer);
  };
  scene("decision: " + CHAIN_SHORT[p.chain] + ", " + p.what.slice(12) + ": left at once, and then held until it wins", p.chain, async (s) => {
    const d = await deciding(s, p), bought = await d.go("trade", buy, (m) => "paid " + say(-m.money) + " " + d.coin + " for " + d.unit + " in the case that answer " + a + " wins");
    near(-bought.money, Number(size), "what was paid");
    const out = await d.go("unwind", more, (m) => "left at once: " + say(m.money) + " of " + size + " " + d.coin + " came back");
    assert.ok(out.money > 0.9 * Number(size) && out.money < 1.001 * Number(size), out.out);
    await d.go("trade", buy, (m) => "bought once more, for " + say(-m.money) + " " + d.coin);
    const part = await d.part();
    await settle(s, String(a));
    const won = await d.go("redeem", [], (m) => "answer " + a + " wins: " + say(m.asset) + " " + d.unit + (m.money > 1e-9 ? " and " + say(m.money) + " " + d.coin : ""));
    near(won.asset, part, "the asset that was bought");
    assert.ok(won.money < 0.001 * Number(size), "and the money is gone: " + won.money);
  }, o); // prettier-ignore
  if (p.sell)
    scene("decision: " + CHAIN_SHORT[p.chain] + ", " + p.what.slice(12) + ": sold, and taken back", p.chain, async (s) => {
      const d = await deciding(s, p), [i, amount] = p.sell!;
      await s.net.fund(p.chain, s.bot.address, { token: d.asset, cash: amount });
      const sold = await d.go("trade", ["--outcome", String(i), "--route", "sell", "--size", amount, ...more], (m) => "gave " + say(-m.asset) + " " + d.unit + " for " + d.coin + " in the case that answer " + i + " wins");
      near(-sold.asset, Number(amount), "what was sold");
      assert.equal(sold.money, 0);
      const back = await d.go("unwind", more, (m) => "taken back: " + say(m.asset) + " of " + amount + " " + d.unit + " came back");
      assert.ok(back.asset > 0.9 * Number(amount) && back.asset < 1.001 * Number(amount), back.out);
      assert.ok(Math.abs(back.money) < 1e-9, "and no money: " + back.money);
    }, o); // prettier-ignore
  const ends: Array<[string, (s: Scene) => Promise<unknown>]> = [["answer " + p.other + " wins", (s) => settle(s, p.other)], ["the answer is Invalid", (s) => settle(s, "invalid")]];
  if (p.above) ends.push(["the one above ends the other way", (s) => s.net.settle(p.chain, p.above!.market, p.above!.no)]);
  for (const [how, settled] of ends)
    scene("decision: " + CHAIN_SHORT[p.chain] + ", " + p.what.slice(12) + ": " + how, p.chain, async (s) => {
      const d = await deciding(s, p);
      await d.go("trade", buy, (m) => "paid " + say(-m.money) + " " + d.coin + " for " + d.unit + " in the case that answer " + a + " wins");
      await settled(s);
      const back = await d.go("redeem", [], (m) => how + ": " + say(m.money) + " of " + size + " " + d.coin + " came back");
      near(back.money, Number(size), "all the money comes back");
      assert.equal(back.asset, 0);
    }, o); // prettier-ignore
}

scene("decision: Ethereum, made from USDT: refused", 1, async (s) => {
  const market: Address = "0xF1b12f03Aac8992f0e06a4eBe43eC24373936b58", what = "a decision, paid in USDT on Ethereum";
  await s.net.fund(1, s.bot.address, { token: "0xdAC17F958D2ee523a2206206994597C13D831ec7", cash: "5" });
  assert.match(await look(s, what, market, "trade", [market, "--chain", "1", "--outcome", "0", "--route", "buy", "--size", "1", "--expect-account", "me", "--yes"], (o) => "refused: " + refusal(o), 3), /Seer's futarchy contract cannot take that in/);
}, { gwei: CENTS[1] }); // prettier-ignore
