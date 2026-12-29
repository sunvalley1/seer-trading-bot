/**
 * What a test does to wallets and markets: money, outcome tokens, an answer, settlement. The real contracts do it, called as
 * anybody could call them. Only the money at the start is made up, and with `settle` the waiting time of the oracle.
 */
import { decodeFunctionResult, encodeAbiParameters, encodeFunctionData, formatUnits, getAddress, keccak256, numberToHex as hex, parseAbi, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import type { Call, Changes, TestChain } from "./chain.js";
import { PLACES } from "./endpoints.js";

const abi = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function approve(address, uint256) returns (bool)",
  "function transfer(address, uint256) returns (bool)",
  "function numOutcomes() view returns (uint256)",
  "function outcomes(uint256) view returns (string)",
  "function templateId() view returns (uint256)",
  "function lowerBound() view returns (uint256)",
  "function upperBound() view returns (uint256)",
  "function parentMarket() view returns (address)",
  "function parentOutcome() view returns (uint256)",
  "function conditionId() view returns (bytes32)",
  "function questionId() view returns (bytes32)",
  "function questionsIds() view returns (bytes32[])",
  "function wrappedOutcome(uint256) view returns (address, bytes)",
  "function resolve()",
  "function splitPosition(address, address, uint256)",
  "function payoutDenominator(bytes32) view returns (uint256)",
  "function payoutNumerators(bytes32, uint256) view returns (uint256)",
  "function getOutcomeSlotCount(bytes32) view returns (uint256)",
  "function getOpeningTS(bytes32) view returns (uint32)",
  "function getTimeout(bytes32) view returns (uint32)",
  "function getBond(bytes32) view returns (uint256)",
  "function getMinBond(bytes32) view returns (uint256)",
  "function isFinalized(bytes32) view returns (bool)",
  "function reopened_questions(bytes32) view returns (bytes32)",
  "function submitAnswer(bytes32, bytes32, uint256) payable",
]);
type View = (typeof abi)[number] extends infer F ? (F extends { stateMutability: "view"; name: infer N } ? N : never) : never;

/** The one who splits, transfers and answers for the tests. An account without a key that only exists in here. */
const BANK: Address = `0x${keccak256("0x5eed03").slice(-40)}`;
const COINS: Changes = { [BANK]: { balance: hex(10n ** 24n) } };
const data = (functionName: string, args: readonly unknown[] = []): Hex => encodeFunctionData({ abi, functionName, args } as any);

export async function view<T>(chain: TestChain, to: Address, functionName: View, args: readonly unknown[] = [], changes?: Changes): Promise<T> {
  const answer = await chain.read(to, data(functionName, args), changes);
  if (answer === "0x") throw new Error(PLACES[chain.id].name + " has nothing at " + to + " that knows " + functionName + "().");
  return decodeFunctionResult({ abi, functionName, data: answer } as any) as T;
}

const tokens = new Map<string, Promise<{ symbol: string; decimals: number }>>();
export function token(chain: TestChain, address: Address): Promise<{ symbol: string; decimals: number }> {
  const key = chain.id + address.toLowerCase();
  if (!tokens.has(key)) tokens.set(key, Promise.all([view<string>(chain, address, "symbol"), view<number>(chain, address, "decimals")]).then(([symbol, decimals]) => ({ symbol, decimals }), () => ({ symbol: address.slice(0, 8), decimals: 18 })));
  return tokens.get(key)!;
}

/** How many of each of these tokens somebody has. All in one question: the chain goes through everything that has happened for every one, and for a hundred tokens one by one that takes minutes. */
export async function purse(chain: TestChain, who: Address, all: readonly Address[]): Promise<Array<{ token: Address; amount: bigint; symbol: string; decimals: number }>> {
  if (!all.length) return [];
  const fresh = all.filter((t) => !tokens.has(chain.id + t.toLowerCase())), ask = (to: Address, name: View, ...args: unknown[]): Call => ({ from: BANK, to, data: data(name, args), gas: 300_000n });
  const said = await chain.run([...all.map((t) => ask(t, "balanceOf", who)), ...fresh.flatMap((t) => [ask(t, "symbol"), ask(t, "decimals")])]);
  const read = (i: number, functionName: View, of: Address): any => {
    if (said[i].status !== "0x1" || said[i].returnData === "0x") throw new Error(PLACES[chain.id].name + " has nothing at " + of + " that knows " + functionName + "().");
    return decodeFunctionResult({ abi, functionName, data: said[i].returnData } as any);
  };
  for (const [i, t] of fresh.entries())
    try {
      tokens.set(chain.id + t.toLowerCase(), Promise.resolve({ symbol: read(all.length + 2 * i, "symbol", t), decimals: read(all.length + 2 * i + 1, "decimals", t) }));
    } catch {
      // token() says then what it is called
    }
  return Promise.all(all.map(async (t, i) => ({ token: getAddress(t), amount: read(i, "balanceOf", t) as bigint, ...(await token(chain, t)) })));
}

/**
 * Makes up money in a token, by writing the balance where the contract keeps it. Where that is, the token says itself: every
 * likely place gets another number, and the balance it then names tells which of them it reads.
 */
export async function makeMoney(chain: TestChain, address: Address, who: Address, amount: bigint): Promise<Changes> {
  const places = Array.from({ length: 60 }, (_, slot) => [
    keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [who, BigInt(slot)])), // Solidity
    keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "address" }], [BigInt(slot), who])), // Vyper
  ]).flat();
  const mark = 10n ** 18n;
  const before = await view<bigint>(chain, address, "balanceOf", [who]);
  const says = await view<bigint>(chain, address, "balanceOf", [who], { [address]: { stateDiff: Object.fromEntries(places.map((p, i) => [p, hex(mark + BigInt(i), { size: 32 })])) } }).catch(() => 0n);
  const place = places[Number(says - mark)];
  if (!place) throw new Error("No money can be made up in the token " + address + ". Give it from a holder instead (--from <address>).");
  return { [address]: { stateDiff: { [place]: hex(before + amount, { size: 32 }) } } };
}

/** The market and every market above it, the root first, each with the outcome the next one hangs on. */
async function pathTo(chain: TestChain, market: Address): Promise<Array<{ market: Address; next?: bigint }>> {
  const path: Array<{ market: Address; next?: bigint }> = [{ market }];
  for (;;) {
    const parent = await view<Address>(chain, path[0].market, "parentMarket");
    if (parent === zeroAddress) return path;
    path.unshift({ market: parent, next: await view<bigint>(chain, path[0].market, "parentOutcome") });
  }
}

/** Outcome tokens made the honest way: the bank splits real money, down through the markets above, and hands over the ones asked for. */
export async function giveOutcomes(chain: TestChain, to: Address, market: Address, outcomes: number[] | "all", amount: string, cash = PLACES[chain.id].cash): Promise<Address[]> {
  const { router } = PLACES[chain.id];
  const n = parseUnits(amount, 18);
  const calls: Call[] = [];
  let pay = cash;
  for (const { market: m, next } of await pathTo(chain, market)) {
    calls.push({ from: BANK, to: pay, data: data("approve", [router, n]) }, { from: BANK, to: router, data: data("splitPosition", [cash, m, n]) });
    if (next !== undefined) [pay] = await view<[Address, Hex]>(chain, m, "wrappedOutcome", [next]);
  }
  const which = outcomes === "all" ? Array.from({ length: Number(await view<bigint>(chain, market, "numOutcomes")) + 1 }, (_, i) => i) : outcomes;
  const given = await Promise.all(which.map(async (i) => (await view<[Address, Hex]>(chain, market, "wrappedOutcome", [BigInt(i)]))[0]));
  await chain.happen([...calls, ...given.map((t) => ({ from: BANK, to: t, data: data("transfer", [to, n]) }))], await makeMoney(chain, cash, BANK, n));
  return given;
}

/** From somebody who has it: for tokens whose balances cannot be written. */
export async function giveFrom(chain: TestChain, holder: Address, address: Address, to: Address, amount: string): Promise<void> {
  const has = await view<bigint>(chain, address, "balanceOf", [holder]);
  const { symbol, decimals } = await token(chain, address);
  if (has < parseUnits(amount, decimals)) throw new Error(holder + " has only " + formatUnits(has, decimals) + " " + symbol + " on " + PLACES[chain.id].name + ".");
  await chain.happen([{ from: holder, to: address, data: data("transfer", [to, parseUnits(amount, decimals)]) }]);
}

const INVALID = hex(2n ** 256n - 1n);
const TOO_SOON = hex(2n ** 256n - 2n);
const SOON = /^too[ -]?soon$/i;

/**
 * An answer in words, as the oracle stores it; one per question of the market.
 *  - one of many, and futarchy: the position of the outcome, counted from 0, or its name. 0 is YES in a futarchy proposal.
 *  - multi-select: all positions that come true, "0,3"
 *  - a number: "42.5"; several numbers: one per question, "10,20,30"
 *  - "invalid", "too soon", or the 32 bytes themselves
 */
async function encode(chain: TestChain, market: Address, answer: string, questions: number): Promise<Hex[]> {
  const same = (x: Hex) => Array.from({ length: questions }, () => x);
  if (/^0x[0-9a-f]{64}$/i.test(answer)) return same(answer as Hex);
  if (/^invalid$/i.test(answer)) return same(INVALID);
  if (SOON.test(answer)) return same(TOO_SOON);
  const kind = await view<bigint>(chain, market, "templateId").catch(() => 2n); // a proposal has none
  const parts = answer.split(",").map((p) => p.trim());
  if (kind === 1n) {
    if (parts.length !== questions) throw new Error("This market asks for " + questions + " numbers, not " + parts.length + ".");
    return parts.map((p) => hex(parseUnits(p, 18), { size: 32 }));
  }
  const names = await Promise.all(Array.from({ length: Number(await view<bigint>(chain, market, "numOutcomes")) }, (_, i) => view<string>(chain, market, "outcomes", [BigInt(i)])));
  const places = (kind === 3n ? parts : [answer]).map((p) => {
    const i = /^\d+$/.test(p) ? Number(p) : names.findIndex((x) => x.toLowerCase() === p.toLowerCase());
    if (i < 0 || i >= names.length) throw new Error('This market has no outcome "' + p + '". It has: ' + names.map((x, k) => k + " " + x).join(", ") + ".");
    return BigInt(i);
  });
  return [hex(kind === 3n ? places.reduce((a, i) => a | (1n << i), 0n) : places[0], { size: 32 })];
}

/** Reality.eth keeps finalize_ts, timeout and opening_ts of a question in one word: field 1 of the struct in its mapping number 4. */
async function times(chain: TestChain, question: Hex, set: { opening?: number; final?: number }): Promise<Changes> {
  const { reality } = PLACES[chain.id];
  const place = hex(BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [question, 4n]))) + 1n, { size: 32 });
  let word = BigInt((await chain.handle("eth_getStorageAt", [reality, place, "latest"])) as Hex);
  const [opening, timeout] = await Promise.all([view<number>(chain, reality, "getOpeningTS", [question]), view<number>(chain, reality, "getTimeout", [question])]);
  if (((word >> 160n) & 0xffffffffn) !== BigInt(opening) || ((word >> 192n) & 0xffffffffn) !== BigInt(timeout)) throw new Error("Reality.eth keeps its questions in another place than this test chain knows. Settle with --wait.");
  if (set.opening !== undefined) word = (word & ~(0xffffffffn << 160n)) | (BigInt(set.opening) << 160n);
  if (set.final !== undefined) word = (word & ~(0xffffffffn << 224n)) | (BigInt(set.final) << 224n);
  return { [reality]: { stateDiff: { [place]: hex(word, { size: 32 }) } } };
}

export interface Settling {
  /** let the oracle's time go by for real: the clock moves past the opening and then 84 hours on. Without it no time passes. */
  wait?: boolean;
  /** only answer: the answer stands and can still be replaced */
  answerOnly?: boolean;
  /** the answer is final, but nobody has told the market yet */
  leaveOpen?: boolean;
  /** first settle the markets above so that this one's condition comes true */
  parents?: boolean;
}

/** The questions behind a market, and whether an answer to them can no longer change. */
async function questions(chain: TestChain, market: Address): Promise<{ live: Hex[]; final: boolean }> {
  const { reality } = PLACES[chain.id];
  const asked = await view<Hex[]>(chain, market, "questionsIds").catch(async () => [await view<Hex>(chain, market, "questionId")]);
  // one that was settled "too soon" and asked again lives on under another id
  const live = await Promise.all(asked.map(async (q) => view<Hex>(chain, reality, "reopened_questions", [q]).then((again) => (BigInt(again) ? again : q))));
  return { live, final: (await Promise.all(live.map((q) => view<boolean>(chain, reality, "isFinalized", [q])))).some(Boolean) };
}

/** Answers a market's questions and settles it. Returns what each outcome pays, as shares of 1; empty while it is not settled. `tell` hears of every market that is settled. */
export async function settle(chain: TestChain, market: Address, answer: string, how: Settling, jump: (seconds: number) => void, tell: (market: Address, pays: number[]) => void): Promise<number[]> {
  const { reality, conditionalTokens } = PLACES[chain.id];
  if (how.parents)
    for (const { market: above, next } of (await pathTo(chain, market)).slice(0, -1)) {
      let pays = await payout(chain, above);
      if (!pays.length) pays = await settle(chain, above, (await questions(chain, above)).final ? "final" : await answerFor(chain, above, Number(next)), { wait: how.wait }, jump, tell);
      if (!pays[Number(next)]) throw new Error("The market above, " + above + ", was answered on the real chain in a way that makes this one worth nothing.");
    }
  if ((await payout(chain, market)).length) throw new Error("The market " + market + " is settled already.");
  const { live, final } = await questions(chain, market);
  if (final) {
    if (answer !== "final") throw new Error("The answer for the market " + market + ' is final already and cannot be changed. Settle it with the answer "final".');
  } else {
    const answers = await encode(chain, market, answer, live.length);
    const [opening, bonds] = await Promise.all([
      Promise.all(live.map((q) => view<number>(chain, reality, "getOpeningTS", [q]))),
      Promise.all(live.map(async (q) => [2n * (await view<bigint>(chain, reality, "getBond", [q])), await view<bigint>(chain, reality, "getMinBond", [q]), 1n].reduce((a, b) => (a > b ? a : b)))),
    ]);
    const now = Math.floor(chain.now());
    let changes = COINS;
    if (Math.max(...opening) > now) {
      if (how.wait) jump(Math.max(...opening) - now + 1);
      else changes = await joined(COINS, live.filter((_, i) => opening[i] > now).map((q) => times(chain, q, { opening: now - 1 })));
    }
    await chain.happen(live.map((q, i) => ({ from: BANK, to: reality, value: bonds[i], data: data("submitAnswer", [q, answers[i], 0n]) })), changes);
    if (how.answerOnly) return [];
    if (how.wait) jump(1 + Math.max(...(await Promise.all(live.map((q) => view<number>(chain, reality, "getTimeout", [q]))))));
    else await chain.put(await joined({}, live.map((q) => times(chain, q, { final: Math.floor(chain.now()) - 1 }))));
  }
  if (how.leaveOpen || SOON.test(answer)) return []; // no market takes "too soon": the question must be asked again first
  await chain.happen([{ from: BANK, to: market, data: data("resolve") }], COINS);
  const pays = await payout(chain, market);
  if (!pays.length) throw new Error("The market says it is settled, but " + conditionalTokens + " knows no payout.");
  tell(market, pays);
  return pays;
}

/** What each outcome of a settled market pays, as shares of 1; empty when it is not settled. The last one is Invalid. */
export async function payout(chain: TestChain, market: Address): Promise<number[]> {
  const { conditionalTokens } = PLACES[chain.id];
  const condition = await view<Hex>(chain, market, "conditionId");
  const whole = await view<bigint>(chain, conditionalTokens, "payoutDenominator", [condition]);
  if (!whole) return [];
  const slots = Number(await view<bigint>(chain, conditionalTokens, "getOutcomeSlotCount", [condition]));
  return Promise.all(Array.from({ length: slots }, async (_, i) => Number((await view<bigint>(chain, conditionalTokens, "payoutNumerators", [condition, BigInt(i)])) * 10n ** 12n / whole) / 1e12));
}

/** The answer that makes one outcome of a market pay everything (the last one is Invalid). */
async function answerFor(chain: TestChain, market: Address, outcome: number): Promise<string> {
  if (outcome === Number(await view<bigint>(chain, market, "numOutcomes"))) return "invalid";
  if ((await view<bigint>(chain, market, "templateId")) !== 1n) return String(outcome);
  const questions = (await view<Hex[]>(chain, market, "questionsIds")).length;
  if (questions > 1) return Array.from({ length: questions }, (_, i) => (i === outcome ? "1" : "0")).join(",");
  return formatUnits(await view<bigint>(chain, market, outcome ? "upperBound" : "lowerBound"), 18); // the first pays below, the second above
}

async function joined(first: Changes, more: Array<Promise<Changes>>): Promise<Changes> {
  const all = await Promise.all(more);
  const out: Changes = { ...first };
  for (const changes of all) for (const [k, v] of Object.entries(changes)) out[k] = { ...out[k], stateDiff: { ...out[k]?.stateDiff, ...v.stateDiff } };
  return out;
}
