/**
 * The tokens of a futarchy proposal, as its contract has them, and which of its two kinds of money is which. What it asks and where
 * it stands is read with everything else (path.ts).
 *
 * TWO FAMILIES, told apart by what the condition can end as:
 *   binary       one Yes/No question. Two ways to end and four tokens: Yes and No in each kind of money. There is no Invalid token:
 *                whatever is not Yes, Invalid included, pays No.
 *   categorical  N answers and Invalid. It can hang on an answer of another proposal: it is then made from that answer's tokens.
 * Nothing here is told by a name: wrappedOutcome() is [Yes, No] of the first money and then of the second, or all answers of the
 * first, all answers of the second, and Invalid of both at the end.
 */
import { isAddressEqual, parseAbi, type Address, type PublicClient } from "viem";
import { CHAIN_SHORT, FUTARCHY, MONEY_TOKENS, SEER_ADDRESSES, type ChainId, type FutarchyFamily } from "./config.js";
import { readMany, type Call } from "./many.js";
import type { Standing } from "./path.js";

/** One proposal of the chain from the root to this one: what a split of it gives, and which answer above it hangs on. */
export interface FutarchyLevel {
  proposal: Address;
  /** the slot of the proposal above; undefined at the root */
  parentSlot?: number;
  /** by slot */
  assetTokens: Address[];
  moneyTokens: Address[];
}

export interface Proposal {
  proposal: Address;
  family: FutarchyFamily;
  /** how many ways it can end: 2 for a Yes/No proposal, answers + 1 for the others */
  slots: number;
  /** what to call each slot */
  slotNames: string[];
  /** the answers, which have pools; Invalid is not among them */
  answers: string[];
  /** the slot that an Invalid answer pays: No (1) for a Yes/No proposal, the last one for the others */
  invalidPays: number;
  /** Invalid has a slot of its own, so an Invalid answer undoes every trade; without one it pays No */
  hasInvalidSlot: boolean;
  /** collateralToken1 is the money and collateralToken2 the asset */
  reversed: boolean;
  /** the root first, this proposal last */
  levels: FutarchyLevel[];
  /** the tokens of this proposal by slot */
  assetTokens: Address[];
  moneyTokens: Address[];
  /** what is priced, and what it is priced in: the root's own tokens */
  asset: Address;
  money: Address;
  /** splits, merges and redeems */
  router: Address;
}

const abi = parseAbi([
  "function collateralToken1() view returns (address)",
  "function collateralToken2() view returns (address)",
  "function realityProxy() view returns (address)",
  "function conditionalTokens() view returns (address)",
  "function wrappedOutcome(uint256 index) view returns (address wrapped1155, bytes data)",
]);

/** Which of the two is the money: the one that people rather price things in, and the second when neither or both are known equally well. */
function moneyIsFirst(chainId: ChainId, c1: Address, c2: Address): boolean {
  const list = (MONEY_TOKENS[chainId] ?? []).map((a) => a.toLowerCase());
  const [r1, r2] = [c1, c2].map((c) => list.indexOf(c.toLowerCase()));
  return r1 >= 0 && (r2 < 0 || r1 < r2);
}

/** Each of these proposals with its tokens, in the same order. Ends in a sentence when one is not built like any this bot knows, and throws when the chain could not be asked. */
export async function readProposals(client: PublicClient, chainId: ChainId, standings: readonly Standing[]): Promise<Proposal[]> {
  if (!standings.length) return [];
  const on = " on " + CHAIN_SHORT[chainId], key = (a: Address) => a.toLowerCase();
  const all = [...new Map(standings.flatMap((s) => s.levels).map((m) => [key(m.market), m])).values()];
  const must = async <T>(calls: Call[], what: string): Promise<T[]> => {
    const got = await readMany<T>(client, calls, what + on, 200);
    const i = got.indexOf(undefined);
    if (i >= 0) throw new Error(calls[i].functionName + "() of " + calls[i].address + on + " gave no answer, so this proposal cannot be used.");
    return got as T[];
  };
  // two names are Yes and No: that proposal has four tokens and no Invalid
  const howMany = (names: readonly string[]) => 2 * names.length;
  const GET = ["collateralToken1", "collateralToken2", "realityProxy"];
  const said = await must<Address | readonly [Address, string]>(
    all.flatMap((m) => [...GET.map((functionName) => ({ address: m.market, abi, functionName })), ...Array.from({ length: howMany(m.outcomes) }, (_, k) => ({ address: m.market, abi, functionName: "wrappedOutcome", args: [BigInt(k)] }))]),
    "the tokens of the proposals",
  );
  let at = 0;
  const read = new Map(all.map((m) => {
    const [c1, c2, proxy] = said.slice(at, (at += GET.length)) as Address[], tokens = said.slice(at, (at += howMany(m.outcomes))).map((w) => w[0] as Address);
    const n = m.outcomes.length, binary = n === 2, answers = binary ? 2 : n - 1;
    const first = binary ? tokens.slice(0, 2) : [...tokens.slice(0, answers), tokens[2 * answers]], second = binary ? tokens.slice(2) : [...tokens.slice(answers, 2 * answers), tokens[2 * answers + 1]];
    return [key(m.market), { c1, c2, proxy, binary, first, second }] as const;
  }));
  // The contracts of the first factory, which nobody uses any more, are not in config.ts. Its proposals go through the same routers if these keep the same tokens.
  const routerOf = (binary: boolean) => FUTARCHY[chainId]?.[binary ? "binary" : "categorical"]?.router;
  const keepers = [...new Set([...[...read.values()].map((r) => r.proxy), ...[true, false].flatMap((b) => routerOf(b) ?? [])])];
  const keeps = new Map((await must<Address>(keepers.map((address) => ({ address, abi, functionName: "conditionalTokens" })), "the contracts of the proposals")).map((t, i) => [keepers[i], t]));

  return standings.map((s): Proposal => {
    const own = s.levels[s.levels.length - 1], me = read.get(key(own.market))!;
    const refuse = (why: string) => new Error("The proposal " + own.market + on + " " + why + ", so this bot does not touch it.");
    const known = Object.entries(FUTARCHY[chainId] ?? {}).find(([, d]) => isAddressEqual(d.factory, own.factory.address))?.[0];
    const family: FutarchyFamily = me.binary ? "binary" : "categorical", router = routerOf(me.binary);
    if (known && known !== family) throw refuse("has " + own.outcomes.length + " ways to end, which is not how Seer's " + known + " proposals are built");
    if (!router) throw refuse("is of a kind for which Seer has no contract there");
    if (isAddressEqual(me.c1, me.c2)) throw refuse("is made from " + me.c1 + " twice: there is no price in it to trade");
    const tokens = SEER_ADDRESSES[chainId].ConditionalTokens, strange = [router, ...s.levels.map((m) => read.get(key(m.market))!.proxy)].find((k) => !isAddressEqual(keeps.get(k)!, tokens));
    if (strange) throw refuse("goes with a contract, " + strange + ", that keeps its tokens somewhere else than Seer's others");
    const reversed = moneyIsFirst(chainId, me.c1, me.c2);
    const levels = s.levels.map((m): FutarchyLevel => {
      const l = read.get(key(m.market))!;
      if (s.levels.length > 1 && (l.binary || !isAddressEqual(l.c1, me.c1) || !isAddressEqual(l.c2, me.c2))) throw refuse("hangs together with " + m.market + ", which is of another kind or made from other money");
      return { proposal: m.market, ...(m.parentSlot === undefined ? {} : { parentSlot: m.parentSlot }), assetTokens: reversed ? l.second : l.first, moneyTokens: reversed ? l.first : l.second };
    });
    const answers = me.binary ? own.outcomes : own.outcomes.slice(0, -1), { assetTokens, moneyTokens } = levels[levels.length - 1];
    return {
      proposal: own.market,
      family,
      slots: own.outcomes.length,
      slotNames: me.binary ? ["Yes", "No (or Invalid)"] : own.outcomes,
      answers,
      invalidPays: me.binary ? 1 : answers.length,
      hasInvalidSlot: !me.binary,
      reversed,
      levels,
      assetTokens,
      moneyTokens,
      asset: reversed ? me.c2 : me.c1,
      money: reversed ? me.c1 : me.c2,
      router,
    };
  });
}
