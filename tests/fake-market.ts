/**
 * One market on the fake node, for running a whole command against it: with --import (see `before` in code-copy.ts) this file is
 * loaded into the command's process and builds what FAKE_MARKET says. Nothing is ever sent: a transaction finds no answer here.
 */
import { encodeFunctionData, erc20Abi, parseAbi, type Address, type Hex } from "viem";
import { marketViewAbi } from "../src/abis.js";
import { SEER_ADDRESSES, type ChainId } from "../src/config.js";
import { erc20FullAbi } from "../src/dex.js";
import { node } from "./fake-node.js";
import { exchange, FakePool, type Shape } from "./fake-pools.js";

export interface FakeMarket {
  chain: ChainId;
  /** the last one is Invalid; one without a shape has no pool. `held` in base units, as text */
  outcomes: Array<{ name: string; held?: string; pool?: Partial<Shape> }>;
  /** what the wallet holds of the collateral, in base units */
  cash?: string;
  /** no endpoint can simulate */
  blind?: boolean;
}
export const MARKET: Address = "0x00000000000000000000000000000000000aa4e7";
export const WALLET: Address = "0x00000000000000000000000000000000000a11ce";
const CASH: Address = "0x2000000000000000000000000000000000000002";

if (process.env.FAKE_MARKET) {
  const m = JSON.parse(process.env.FAKE_MARKET) as FakeMarket;
  const tokens = m.outcomes.map((_, i): Address => `0x5${String(i).padStart(39, "0")}`);
  const zero = `0x${"0".repeat(40)}` as Address;
  const nothing = `0x${"0".repeat(64)}` as Hex, question = `0x${"5".repeat(64)}` as Hex;
  exchange(m.chain, { plain: m.outcomes.flatMap((o, i) => (o.pool ? [new FakePool({ address: tokens[i], decimals: 18 }, { address: CASH, decimals: 18 }, { price: 0.5, from: 0.01, to: 0.99, money: 100, fee: 0.0001, ...o.pool })] : [])) });
  const mine = new Map<string, bigint>([[CASH, BigInt(m.cash ?? 0)], ...tokens.map((t, i): [string, bigint] => [t, BigInt(m.outcomes[i].held ?? 0)])]);
  for (const [token, held] of mine) {
    const pools = node.contracts.get(token.toLowerCase())?.on.balanceOf;
    node.contract(token as Address, erc20FullAbi, {
      balanceOf: ([who], call) => (who.toLowerCase() === WALLET ? held : (pools?.([who], call) ?? 0n)),
      allowance: () => 0n,
      decimals: () => 18,
      symbol: () => (token === CASH ? "CASH" : m.outcomes[tokens.indexOf(token as Address)].name.toUpperCase()),
    });
  }
  node.contract(MARKET, parseAbi(["function marketName() view returns (string)", "function questionsIds() view returns (bytes32[])", "function templateId() view returns (uint256)", "function parentMarket() view returns (address)", "function parentOutcome() view returns (uint256)"]), { marketName: () => "A made-up question?", questionsIds: () => [nothing], templateId: () => 2n, parentMarket: () => zero, parentOutcome: () => 0n });
  node.contract(SEER_ADDRESSES[m.chain].MarketFactory, parseAbi(["function allMarkets() view returns (address[])"]), { allMarkets: () => [MARKET] }); // it is one of Seer's own
  node.contract(SEER_ADDRESSES[m.chain].MarketView, marketViewAbi, {
    getMarket: () => ({
      id: MARKET, marketName: "A made-up question?", outcomes: m.outcomes.map((o) => o.name), wrappedTokens: tokens, collateralToken: CASH, collateralToken1: zero, collateralToken2: zero,
      parentMarket: { id: zero, marketName: "", outcomes: [], wrappedTokens: [], conditionId: nothing, payoutReported: false, payoutNumerators: [] },
      parentOutcome: 0n, outcomesSupply: 0n, lowerBound: 0n, upperBound: 0n, parentCollectionId: nothing, conditionId: nothing, questionId: nothing, templateId: 2n,
      questions: [{ content_hash: nothing, arbitrator: zero, opening_ts: 1_700_000_000, timeout: 86_400, finalize_ts: 0, is_pending_arbitration: false, bounty: 0n, best_answer: nothing, history_hash: nothing, bond: 0n, min_bond: 0n }],
      questionsIds: [question], baseQuestionsIds: [question], payoutReported: false, payoutNumerators: m.outcomes.map(() => 0n),
      encodedQuestions: [["A made-up question?", m.outcomes.slice(0, -1).map((o) => JSON.stringify(o.name)).join(), "misc", "en_US"].join("\u241f")],
    }),
  }); // prettier-ignore
  const done = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [WALLET, 1n] }).slice(-64);
  if (!m.blind) node.methods.eth_simulateV1 = ({ params }) => [{ calls: params[0].blockStateCalls[0].calls.map(() => ({ status: "0x1", gasUsed: "0x186a0", returnData: "0x" + done, logs: [] })) }];
}
