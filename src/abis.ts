/** What this bot reads of Seer's own contracts, as their verified source has it. They are the same on all four chains. */
import { parseAbi } from "viem";

export const marketViewAbi = parseAbi([
  "struct ParentMarketInfo { address id; string marketName; string[] outcomes; address[] wrappedTokens; bytes32 conditionId; bool payoutReported; uint256[] payoutNumerators; }",
  "struct Question { bytes32 content_hash; address arbitrator; uint32 opening_ts; uint32 timeout; uint32 finalize_ts; bool is_pending_arbitration; uint256 bounty; bytes32 best_answer; bytes32 history_hash; uint256 bond; uint256 min_bond; }",
  "struct MarketInfo { address id; string marketName; string[] outcomes; ParentMarketInfo parentMarket; uint256 parentOutcome; address collateralToken; address[] wrappedTokens; uint256 outcomesSupply; uint256 lowerBound; uint256 upperBound; bytes32 parentCollectionId; address collateralToken1; address collateralToken2; bytes32 conditionId; bytes32 questionId; uint256 templateId; Question[] questions; bytes32[] questionsIds; bytes32[] baseQuestionsIds; string[] encodedQuestions; bool payoutReported; uint256[] payoutNumerators; }",
  "function getMarket(address marketFactory, address market) view returns (MarketInfo)",
]);
export const marketFactoryAbi = parseAbi(["function collateralToken() view returns (address)"]);
