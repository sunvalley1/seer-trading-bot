/**
 * A market with everything above it, as the chain has it now, and the plans for getting into it and out again.
 *
 * A market can hang on an outcome of another one, and that one on a third. It is then made from that outcome's token instead of
 * from money, so its tokens are worth something only if every level above it goes the right way. To trade it, the levels above
 * have to be split first; to get the money back, they are merged or redeemed from the bottom up.
 *
 * Everything goes by slot number, never by name: slot 0 of a number market is DOWN even where the market calls it UP, and the
 * last slot is Invalid whatever the one before it is called.
 */
import { isAddressEqual, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { marketViewAbi } from "./abis.js";
import { CHAIN_SHORT, SEER_ADDRESSES, type ChainId } from "./config.js";
import { withRetry } from "./dex.js";
import { readMany, type Call } from "./many.js";
import type { MarketKind } from "./market-ref.js";
import type { MarketInfo } from "./market-view.js";
import { cleanName } from "./names.js";
import { originsOf, type Factory, type Origin } from "./origin.js";

/**
 * How the answer becomes money. "categorical": one outcome is paid. "multi-select": every ticked outcome gets the same share.
 * "scalar": a number, split between DOWN (slot 0) and UP (slot 1) by where it lies in the range. "multi-scalar": several
 * numbers, each outcome gets its number's share of their sum. "futarchy": a proposal, whose answers pay in two kinds of money.
 */
export type MarketType = "categorical" | "multi-select" | "scalar" | "multi-scalar" | "futarchy";

/** A question as the oracle, Reality.eth, has it now. */
export interface Question {
  /** the one that counts: a question that was closed as "asked too early" and asked again is followed to the new one */
  id: Hex;
  /** the one the market names */
  asked: Hex;
  /** nobody can answer before; 0 means from the start */
  opensAt: number;
  /** seconds everybody has to give a better answer */
  timeout: number;
  /** the smallest bond for the first answer, in the chain's own coin */
  minBond: bigint;
  /** the standing answer; undefined while there is none */
  answer?: bigint;
  /** what its author put behind it, in the chain's own coin */
  bond: bigint;
  /** when the standing answer is final, unless somebody gives another one before; undefined while there is none */
  finalAt?: number;
  /** it waits for Kleros' court */
  disputed: boolean;
}

/** One market: what it asks, and what it pays. */
export interface Asked {
  market: Address;
  kind: MarketKind;
  factory: Factory;
  /** the whole question as the contract has it (up to 555 characters, and its end often holds the rule), without characters that could play tricks */
  name: string;
  /** undefined for a kind of question this bot does not know */
  type?: MarketType;
  /** Reality.eth's own number for it: 1 numbers, 2 one answer, 3 several answers */
  template: number;
  questions: Question[];
  /** one name for each slot, the last is Invalid. A Yes/No proposal has only two: there Invalid pays No. */
  outcomes: string[];
  /** the range of a number market, with 18 decimals */
  low: bigint;
  high: bigint;
  condition: Hex;
  /** the slot of the market above that this one hangs on; undefined without one */
  parentSlot?: number;
  /** what each slot is paid, as shares of their sum; undefined until the answer was recorded */
  payouts?: readonly bigint[];
  /** the oracle's page shows other options or another question than the market does, so that its answer can pay the wrong slot */
  askedOtherwise?: true;
  /** the question or one of its outcomes is longer than this bot reads, so that `name` or `outcomes` lacks the end of it */
  cut?: true;
}

/** A market and all above it, the uppermost first. Any kind of market: this is what market-state.ts judges. */
export interface Standing {
  chainId: ChainId;
  levels: Asked[];
  /** the first level that can pay nothing any more, because the one above it was settled another way: it and all below are worthless */
  dead?: number;
  /** Levels whose payouts are what their final answer says, although nobody has recorded it yet: only where asRecorded() was asked. Before anything comes out of them somebody has to call their resolve(). */
  unrecorded?: readonly number[];
  origin: Origin;
  /** the chain's own time when this was read */
  at: number;
}

export interface Level extends Asked {
  /** the outcome tokens by slot */
  tokens: Address[];
  /** what this market is made from: the root's money, or the token of `parentSlot` in the level above */
  own: Address;
}

/** A Standing with everything a trade needs. levels[0] is the root, levels.at(-1) the market itself. */
export interface Path extends Standing {
  levels: Level[];
  /** the root's money. The router's split, merge and redeem want this one as their first argument, on every level. */
  collateral: Address;
}

/** The type by the oracle's number for the kind of question and by how many questions there are: "a number" is only one with a single question. */
export function typeOf(template: number, questions: number): MarketType | undefined {
  if (template === 1) return questions === 1 ? "scalar" : "multi-scalar";
  return questions !== 1 ? undefined : template === 2 ? "categorical" : template === 3 ? "multi-select" : undefined;
}

export const INVALID = (1n << 256n) - 1n;
/** "Asked too early": the answer decides nothing, and somebody has to ask again. */
export const TOO_SOON = INVALID - 1n;

/**
 * What these answers pay each slot, as shares of their sum: the rules of Seer's RealityProxy contracts, one answer for each question.
 * Undefined for a kind of question this bot does not know. "Asked too early" pays nothing at all, so it must not get here.
 */
export function wouldPay(m: Pick<Asked, "type" | "outcomes" | "low" | "high">, answers: readonly bigint[]): bigint[] | undefined {
  const last = m.outcomes.length - 1, out = Array<bigint>(last + 1).fill(0n);
  const [a] = answers;
  if (m.type === "futarchy" && last === 1) out[a === 0n ? 0 : 1] = 1n;
  else if (m.type === "categorical" || m.type === "futarchy") out[a < BigInt(last) ? Number(a) : last] = 1n;
  else if (m.type === "multi-select") {
    if (a !== INVALID) for (let i = 0; i < last; i++) out[i] = (a >> BigInt(i)) & 1n;
  } else if (m.type === "scalar") {
    if (a === INVALID) out[last] = 1n;
    else if (a <= m.low) out[0] = 1n;
    else if (a >= m.high) out[1] = 1n;
    else [out[0], out[1]] = [m.high - a, a - m.low];
  } else if (m.type === "multi-scalar") {
    // the contract cuts a number off here, so that the sum of all cannot run over
    for (let i = 0; i < last; i++) out[i] = answers[i] === INVALID ? 0n : answers[i] < 1n << 128n ? answers[i] : (1n << 128n) - 1n;
  } else return undefined;
  if (!out.some((x) => x > 0n)) out[last] = 1n;
  return out;
}

/** Whether a text stays one piece inside the quotes that are put around it. */
function staysInside(text: string): boolean {
  try {
    return typeof JSON.parse('"' + text + '"') === "string";
  } catch {
    return false;
  }
}

/**
 * Whether the oracle's page shows this question as the market does. Seer's factory writes title, options, category and language one behind the
 * other with the sign U+241F between them, and escapes nothing. A quote in the category is then enough to put another list of options on the
 * oracle's page, and nothing of that shows in the market: in December 2026 somebody turned the list around that way on Gnosis, "Yes" was
 * picked from it, and "No" was paid. A quote in the title only spoils that page, and some honest markets have one.
 */
function asksTheSame(encoded: string, options: readonly string[]): boolean {
  const [, ...behind] = encoded.split("\u241f");
  return behind.length === (options.length ? 3 : 2) && [...options, ...behind.slice(-2)].every(staysInside);
}

const proposalAbi = parseAbi([
  "function marketName() view returns (string)",
  "function encodedQuestion() view returns (string)",
  "function numOutcomes() view returns (uint256)",
  "function outcomes(uint256) view returns (string)",
  "function conditionId() view returns (bytes32)",
  "function questionId() view returns (bytes32)",
]);
const tokensAbi = parseAbi(["function getOutcomeSlotCount(bytes32) view returns (uint256)", "function payoutDenominator(bytes32) view returns (uint256)", "function payoutNumerators(bytes32, uint256) view returns (uint256)"]);
const oracleAbi = parseAbi([
  "function reopened_questions(bytes32) view returns (bytes32)",
  "function getOpeningTS(bytes32) view returns (uint32)",
  "function getTimeout(bytes32) view returns (uint32)",
  "function getMinBond(bytes32) view returns (uint256)",
  "function getBestAnswer(bytes32) view returns (bytes32)",
  "function getBond(bytes32) view returns (uint256)",
  "function getFinalizeTS(bytes32) view returns (uint32)",
  "function isPendingArbitration(bytes32) view returns (bool)",
]);
/** MarketView's answer about one market is long and dear to put together: with 25 in a request every endpoint still answers. */
const VIEWS_AT_ONCE = 25;
const isZero = (h: string) => /^0x0*$/.test(h);
/** Longer than any question on Seer (555 letters) and any outcome (97) on 2026-12-24, so that only a hostile one is cut. */
const NAME = 1000, OUTCOME = 120;
/** `invalid`: the market has an outcome "Invalid" behind these. */
function texts(name: string, outcomes: readonly string[], invalid: boolean): Pick<Asked, "name" | "outcomes" | "cut"> {
  const long = (t: string, max: number) => cleanName(t, Infinity).length > max;
  return { name: cleanName(name, NAME), outcomes: [...outcomes.map((o) => cleanName(o, OUTCOME)), ...(invalid ? ["Invalid"] : [])], ...(long(name, NAME) || outcomes.some((o) => long(o, OUTCOME)) ? { cut: true } : {}) };
}

interface Found extends Asked {
  tokens?: Address[];
  madeFrom?: Address;
}

function fromView(m: MarketInfo, factory: Factory, on: string): Found {
  const template = Number(m.templateId);
  if (!m.questions.length || m.questionsIds.length !== m.questions.length || m.wrappedTokens.length !== m.outcomes.length || m.outcomes.length < 2) throw new Error("The market " + m.id + on + " answers in a way that makes no sense: " + m.outcomes.length + " outcomes, " + m.wrappedTokens.length + " tokens, " + m.questions.length + " questions.");
  return {
    market: m.id,
    kind: "market",
    factory,
    type: typeOf(template, m.questions.length),
    template,
    questions: m.questions.map((q, i) => ({
      id: m.questionsIds[i],
      asked: m.baseQuestionsIds[i] ?? m.questionsIds[i],
      opensAt: q.opening_ts,
      timeout: q.timeout,
      minBond: q.min_bond,
      ...(q.finalize_ts ? { answer: BigInt(q.best_answer), finalAt: q.finalize_ts } : {}),
      bond: q.bond,
      disputed: q.is_pending_arbitration,
    })),
    ...texts(m.marketName, m.outcomes.slice(0, -1), true),
    low: m.lowerBound,
    high: m.upperBound,
    condition: m.conditionId,
    ...(m.payoutReported ? { payouts: m.payoutNumerators } : {}),
    ...(m.encodedQuestions.every((q) => asksTheSame(q, template === 1 ? [] : m.outcomes.slice(0, -1))) ? {} : { askedOtherwise: true }),
    tokens: [...m.wrappedTokens],
    madeFrom: m.collateralToken,
  };
}

/** Seer's MarketView fails on a proposal with several answers, so proposals are asked themselves. */
async function readProposals(client: PublicClient, chainId: ChainId, asked: Array<{ market: Address; factory: Factory }>): Promise<Found[]> {
  const on = " on " + CHAIN_SHORT[chainId], { ConditionalTokens: tokens, Reality: oracle } = SEER_ADDRESSES[chainId];
  const must = async <T>(calls: Call[], what: string): Promise<T[]> => {
    const got = await readMany<T>(client, calls, what + on);
    const i = got.indexOf(undefined);
    if (i >= 0) throw new Error(calls[i].functionName + "() of " + calls[i].address + on + " gave no answer, so this proposal cannot be judged.");
    return got as T[];
  };
  const GET = ["marketName", "numOutcomes", "conditionId", "questionId", "encodedQuestion"], N = GET.length;
  const g = await must<never>(asked.flatMap((p) => GET.map((functionName) => ({ address: p.market, abi: proposalAbi, functionName }))), "the proposals");
  const first = asked.map((p, i) => ({ ...p, name: g[N * i] as string, listed: Number(g[N * i + 1]), condition: g[N * i + 2] as Hex, question: g[N * i + 3] as Hex, encoded: g[N * i + 4] as string }));
  const [slots, paid, again] = await Promise.all([
    must<bigint>(first.map((p) => ({ address: tokens, abi: tokensAbi, functionName: "getOutcomeSlotCount", args: [p.condition] })), "the proposals' answers"),
    must<bigint>(first.map((p) => ({ address: tokens, abi: tokensAbi, functionName: "payoutDenominator", args: [p.condition] })), "the proposals' payouts"),
    must<Hex>(first.map((p) => ({ address: oracle, abi: oracleAbi, functionName: "reopened_questions", args: [p.question] })), "the oracle"),
  ]);
  const live = first.map((p, i) => (isZero(again[i]) ? p.question : again[i]));
  const ASK = ["getOpeningTS", "getTimeout", "getMinBond", "getBestAnswer", "getBond", "getFinalizeTS", "isPendingArbitration"];
  const range = (n: number) => Array.from({ length: n }, (_, i) => BigInt(i));
  // two slots: Yes and No. Otherwise one for each answer, and Invalid.
  first.forEach((p, i) => {
    if (slots[i] !== 2n && slots[i] !== BigInt(p.listed) + 1n) throw new Error("The proposal " + p.market + on + " has " + p.listed + " outcomes and " + slots[i] + " ways to be paid, which fits no kind this bot knows.");
  });
  const [names, shares, said] = await Promise.all([
    must<string>(first.flatMap((p, i) => (slots[i] === 2n ? [] : range(p.listed).map((k) => ({ address: p.market, abi: proposalAbi, functionName: "outcomes", args: [k] })))), "the proposals' answers"),
    must<bigint>(first.flatMap((p, i) => (paid[i] ? range(Number(slots[i])).map((k) => ({ address: tokens, abi: tokensAbi, functionName: "payoutNumerators", args: [p.condition, k] })) : [])), "the proposals' payouts"),
    must<never>(live.flatMap((q) => ASK.map((functionName) => ({ address: oracle, abi: oracleAbi, functionName, args: [q] }))), "the oracle"),
  ]);
  return first.map((p, i): Found => {
    const [opens, timeout, minBond, answer, bond, final, disputed] = said.slice(ASK.length * i, ASK.length * (i + 1)) as unknown as [number, number, bigint, Hex, bigint, number, boolean];
    const two = slots[i] === 2n, options = two ? ["Yes", "No"] : names.splice(0, p.listed);
    return {
      market: p.market,
      kind: "futarchy",
      factory: p.factory,
      type: "futarchy",
      template: 2,
      questions: [{ id: live[i], asked: p.question, opensAt: opens, timeout, minBond, ...(final ? { answer: BigInt(answer), finalAt: final } : {}), bond, disputed }],
      ...texts(p.name, options, !two),
      low: 0n,
      high: 0n,
      condition: p.condition,
      ...(paid[i] ? { payouts: shares.splice(0, Number(slots[i])) } : {}),
      ...(asksTheSame(p.encoded, options) ? {} : { askedOtherwise: true }),
    };
  });
}

/**
 * Each of these markets with everything above it, in the same order; each different market is read once, so a contest of 98 under
 * one root is a handful of requests. Ends in a sentence when one of them is not Seer's, and throws when the chain could not be asked.
 */
export async function readStandings(client: PublicClient, chainId: ChainId, markets: readonly Address[]): Promise<Standing[]> {
  return await standingsOf(client, chainId, await originsOf(client, chainId, markets));
}

/** The same for markets whose origin is known already. */
export async function standingsOf(client: PublicClient, chainId: ChainId, origins: readonly Origin[]): Promise<Standing[]> {
  const bad = origins.find((o) => o.may === "never");
  if (bad) throw new Error(bad.why);
  if (!origins.length) return [];
  const on = " on " + CHAIN_SHORT[chainId], key = (a: Address) => a.toLowerCase();
  const all = [...new Map(origins.flatMap((o) => [{ market: o.market, factory: o.factory! }, ...o.parents.map((p) => ({ market: p.market, factory: p.factory! }))]).map((m) => [key(m.market), m])).values()];
  const ordinary = all.filter((m) => m.factory.kind === "market"), proposals = all.filter((m) => m.factory.kind === "futarchy");
  const [views, props, block] = await Promise.all([
    readMany<MarketInfo>(client, ordinary.map((m) => ({ address: SEER_ADDRESSES[chainId].MarketView, abi: marketViewAbi, functionName: "getMarket", args: [m.factory.address, m.market] })), "the markets" + on, VIEWS_AT_ONCE),
    proposals.length ? readProposals(client, chainId, proposals) : [],
    withRetry(() => client.getBlock(), "the time" + on),
  ]);
  const found = new Map<string, Found>(props.map((p) => [key(p.market), p]));
  ordinary.forEach((m, i) => {
    const v = views[i];
    if (!v || !isAddressEqual(v.id, m.market)) throw new Error("Seer's MarketView gives no answer about " + m.market + on + ", so it cannot be judged.");
    found.set(key(m.market), fromView(v, m.factory, on));
  });
  // each hangs on one other at most, so what it hangs on can be kept with it
  for (const o of origins) [{ market: o.market }, ...o.parents].forEach((m, i) => {
    const above = o.parents[i], it = found.get(key(m.market))!;
    if (!above) return;
    const parent = found.get(key(above.market))!;
    if (above.slot >= parent.outcomes.length || (it.madeFrom && !isAddressEqual(it.madeFrom, parent.tokens![above.slot]))) throw new Error("The market " + it.market + on + " is not made from the outcome it says it depends on, so this bot does not touch it.");
    it.parentSlot = above.slot;
  });
  return origins.map((origin) => {
    const levels = [...origin.parents].reverse().map((p) => p.market).concat(origin.market).map((m) => found.get(key(m))!);
    const dead = levels.findIndex((m, i) => i > 0 && levels[i - 1].payouts?.[m.parentSlot!] === 0n);
    return { chainId, levels, ...(dead > 0 ? { dead } : {}), origin, at: Number(block.timestamp) };
  });
}

/** The same with the tokens and what each level is made from. A proposal is refused: its tokens are read in proposal.ts. */
export function pathOf(s: Standing): Path {
  const levels = s.levels.map(({ madeFrom, ...m }: Found): Level => {
    if (!m.tokens || !madeFrom) throw new Error(m.market + " on " + CHAIN_SHORT[s.chainId] + " is a futarchy proposal, not an ordinary market.");
    return { ...m, tokens: m.tokens, own: madeFrom };
  });
  return { ...s, levels, collateral: levels[0].own };
}

/** Each of these ordinary markets with everything above it and all tokens. */
export const readPaths = async (client: PublicClient, chainId: ChainId, markets: readonly Address[]): Promise<Path[]> => (await readStandings(client, chainId, markets)).map(pathOf);

export const readPath = async (client: PublicClient, chainId: ChainId, market: Address): Promise<Path> => (await readPaths(client, chainId, [market]))[0];

// ---------------------------------------------------------------- plans: no network, nothing but arithmetic

/** What the wallet holds of a token. To keep tokens out of a plan, because they are a bet of their own, answer 0 for them. */
export type Held = (token: Address) => bigint;
/** A millionth of a token. Less than this is left where it is: moving it would cost more than it is worth. */
export const DUST = 10n ** 12n;

/** A copy of the wallet that a plan can change as it goes. */
function wallet(held: Held) {
  const now = new Map<string, bigint>();
  const get = (t: Address) => now.get(t.toLowerCase()) ?? held(t);
  return { get, add: (t: Address, amount: bigint) => void now.set(t.toLowerCase(), get(t) + amount) };
}

export interface MintStep {
  level: number;
  market: Address;
  /** what is approved and leaves the wallet: `amount` of it */
  pays: Address;
  amount: bigint;
  /** every one of these arrives, `amount` of each */
  gives: readonly Address[];
}
export interface MintPlan {
  /** the uppermost first: approve `pays`, then splitPosition(path.collateral, market, amount) */
  steps: MintStep[];
  /** what the wallet has of the market's own token afterwards: what was asked for, or a speck less when only dust was missing */
  amount: bigint;
  /** the root's money it takes: what a limit has to count */
  cost: bigint;
  /** tokens of the levels above that are in the wallet already and get used up. They may be a bet somebody made: say so before. A speck that an earlier trade left is not in here. */
  uses: Array<{ level: number; slot: number; token: Address; amount: bigint }>;
}

/** What to split above the market so that the wallet holds `need` of its own token. Nothing for a market without one above it: its own token is the money. */
export function mintDown(path: Path, held: Held, need: bigint): MintPlan {
  const steps: MintStep[] = [], uses: MintPlan["uses"] = [];
  let amount = need;
  for (let i = path.levels.length - 1; i > 0; i--) {
    const { own, parentSlot } = path.levels[i], above = path.levels[i - 1], have = held(own);
    const used = have < need ? have : need;
    if (used > DUST) uses.unshift({ level: i - 1, slot: parentSlot!, token: own, amount: used });
    need -= used;
    if (need > 0n && need <= DUST) {
      // only a speck is missing: do with less instead of opening the levels above for it
      for (const s of steps) s.amount -= need;
      amount -= need;
      need = 0n;
    }
    if (need > 0n) steps.unshift({ level: i - 1, market: above.market, pays: above.own, amount: need, gives: above.tokens });
  }
  return { steps, amount, cost: need, uses };
}

export interface JoinStep {
  level: number;
  market: Address;
  /** each is approved and leaves the wallet: `amount` of every one, Invalid included */
  pays: readonly Address[];
  amount: bigint;
  /** `amount` of this comes back */
  gives: Address;
}

/**
 * Which complete sets can be put together again, the lowest first: approve every token, then mergePositions(path.collateral,
 * market, amount). It starts above the market itself; with `from` = path.levels.length - 1 it takes the market's own sets too.
 * A level without a complete set does not stop the ones above it, and from path.dead down there is nothing worth having.
 */
export function joinUp(path: Path, held: Held, from = path.levels.length - 2): JoinStep[] {
  const w = wallet(held), steps: JoinStep[] = [];
  for (let level = Math.min(from, (path.dead ?? path.levels.length) - 1); level >= 0; level--) {
    const { market, tokens, own } = path.levels[level];
    const amount = tokens.map(w.get).reduce((a, b) => (b < a ? b : a));
    if (amount <= DUST) continue;
    w.add(own, amount);
    steps.push({ level, market, pays: tokens, amount, gives: own });
  }
  return steps;
}

export interface RedeemStep {
  level: number;
  market: Address;
  /** parallel lists: each token is approved, then redeemPositions(path.collateral, market, slots, amounts) */
  slots: number[];
  tokens: Address[];
  amounts: bigint[];
  /** what comes back, and of what. A redemption that pays nothing succeeds too, so this has to be compared with what arrived. */
  expect: bigint;
  gives: Address;
}

/**
 * What can be cashed in, the lowest first. Only slots that pay are touched, and nothing from path.dead down, where only
 * worthless tokens would come back. A level whose answer is not recorded yet is passed over. `atOnce` slots go into one transaction.
 */
export function redeemUp(path: Path, held: Held, atOnce = 30): RedeemStep[] {
  const w = wallet(held), steps: RedeemStep[] = [];
  for (let level = (path.dead ?? path.levels.length) - 1; level >= 0; level--) {
    const { market, tokens, own, payouts } = path.levels[level];
    const whole = payouts?.reduce((a, b) => a + b, 0n);
    if (!payouts || !whole) continue;
    const worth = (slot: number) => (w.get(tokens[slot]) * payouts[slot]) / whole;
    const paid = tokens.map((_, slot) => slot).filter((slot) => worth(slot) > DUST);
    for (let i = 0; i < paid.length; i += atOnce) {
      const slots = paid.slice(i, i + atOnce), amounts = slots.map((s) => w.get(tokens[s]));
      const expect = slots.reduce((sum, s) => sum + worth(s), 0n);
      w.add(own, expect);
      steps.push({ level, market, slots, tokens: slots.map((s) => tokens[s]), amounts, expect, gives: own });
    }
  }
  return steps;
}
