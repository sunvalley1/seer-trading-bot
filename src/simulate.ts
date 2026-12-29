/**
 * Simulates a whole multi-transaction trade in order, against the current chain state, before anything is sent.
 *
 * A trade here is several transactions (approve, split, one swap per outcome), and each one depends on the
 * tokens the previous one produced. Simulating them one at a time can only check the first: the rest fail for
 * want of tokens that do not exist yet. eth_simulateV1 carries the state from call to call, so the sequence is
 * checked as it will actually run. That matters most before a live send: a sequence that would revert at the
 * third leg is caught before the first two are mined and the wallet is left holding half a trade.
 *
 * Not every endpoint serves it, so the chain's list for simulations is asked one by one until one answers. When none does,
 * `supported` is false and nothing at all is known about the trade. Whoever is about to send must stop then: stopReason() says so.
 */
import { decodeErrorResult, decodeFunctionResult, encodeFunctionData, numberToHex, type Address, type Hex, type PublicClient } from "viem";
import { eachClient, rpcOf } from "./clients.js";
import { MAX_TX_GAS, type ChainId } from "./config.js";
import { asSent } from "./pools.js";
import { tokenChanges } from "./receipt.js";
import { notePlan } from "./steps.js";
import type { ContractCall } from "./tx.js";

export interface PlannedCall extends ContractCall {
  label: string;
  /** a swap's own: what its quote says that goes out of the wallet, and what comes in for it */
  quote?: Record<"pays" | "brings", { token: Address; amount: bigint }>;
}

export interface StepResult {
  label: string;
  ok: boolean;
  /** why it fails, in a few words */
  error?: string;
  /** it would not fail, but what it was made from cannot be right */
  doubt?: true;
  /** the decoded return value, e.g. of a balance read placed in the sequence */
  result?: unknown;
  /** what it uses, which is what is paid for. The limit it needs is about a quarter higher: a mint that uses 14.7M needs 18.4M. */
  gasUsed: bigint;
}

export interface SequenceResult {
  /** false when no endpoint could simulate the whole sequence: nothing was checked */
  supported: boolean;
  /** why `supported` is false */
  unsupportedReason?: string;
  results: StepResult[];
  /** index of the first call that reverts, or -1 when the whole sequence succeeds */
  firstFailure: number;
  /** of all calls together */
  gasUsed: bigint;
  /** what the wallet's token balances change by over the whole sequence; the keys are lower-case addresses */
  changes: Record<string, bigint>;
}

/**
 * A simulation does not know by itself what one transaction may have at most, and lets a first mint of 100 outcomes pass. So every
 * call is given that much, less a little so that what passes here also fits when it is sent.
 */
const GAS_PER_CALL = MAX_TX_GAS - 100_000n;
/** The calls share the gas of one block: left alone, a Gnosis block of 17M starves the later ones. The endpoints accept up to this. */
const BLOCK_GAS = 500_000_000n;

/** The exchanges answer in codes. */
const MEANS: Record<string, string> = {
  STF: "not enough of the token it pays with",
  SPL: "the price is already past the limit",
  "Too little received": "the price got worse since the quote",
  "Too much requested": "the price got worse since the quote",
  "Insufficient token": "the pool no longer has the whole amount within the limit",
};

/**
 * A swap accepts what its quote says, less the tolerance. The quote and the pool's price are what one endpoint said, and when that one is
 * wrong or far behind, the swap accepts much less than there is to have: whoever trades around it keeps the rest. The check is asked of
 * another endpoint first (config.ts), so it shows. A price that moved a little between the two is no reason.
 */
const MORE_THAN_QUOTED = 5;
/** By how many percent a swap does better in the check than in its quote. Of less than a thousand units one more says nothing. */
function better({ pays, brings }: NonNullable<PlannedCall["quote"]>, changes: Record<string, bigint>): number {
  const paid = -(changes[pays.token.toLowerCase()] ?? 0n), got = changes[brings.token.toLowerCase()] ?? 0n;
  return paid >= 1000n && got >= 1000n ? 100 * ((Number(got) * Number(pays.amount)) / (Number(paid) * Number(brings.amount)) - 1) : 0;
}

interface SimulatedCall {
  status: Hex;
  gasUsed: Hex;
  returnData: Hex;
  logs?: Array<{ address: Address; topics: Hex[]; data: Hex }>;
  error?: { message?: string; data?: Hex };
}

function whyFailed(call: ContractCall, r: SimulatedCall): string {
  const data = r.error?.data && r.error.data !== "0x" ? r.error.data : r.returnData;
  let reason = "";
  if (data && data !== "0x") {
    try {
      const e = decodeErrorResult({ abi: call.abi, data });
      reason = e.errorName === "Error" ? String(e.args?.[0]) : e.errorName + "(" + (e.args ?? []).map(String).join(", ") + ")";
    } catch {
      reason = "error " + data.slice(0, 10);
    }
  }
  // a call inside that ran out of gas leaves no reason, only the bill
  if (!reason && BigInt(r.gasUsed) > (GAS_PER_CALL * 9n) / 10n) return "it needs more gas than one transaction may use";
  const said = r.error?.message?.replace(/^execution reverted:? ?/, "").split("\n")[0] ?? "";
  const words = reason || said || "it reverts without a reason";
  return (MEANS[words] ? MEANS[words] + " (" + words + ")" : words).slice(0, 160);
}

/** The same words for a call that a node has refused by itself. */
export function whyReverted(e: unknown): string {
  const causes: Array<{ reason?: string; data?: { errorName?: string }; details?: string; message?: string; cause?: unknown }> = [];
  for (let x = e as (typeof causes)[number] | undefined; x; x = x.cause as typeof x) causes.push(x);
  const find = (of: (x: (typeof causes)[number]) => string | undefined) => causes.map(of).find(Boolean);
  const words = (find((x) => x.reason) ?? find((x) => x.data?.errorName) ?? find((x) => x.details) ?? causes[0]?.message ?? "").replace(/^execution reverted:? ?/, "").split("\n")[0] || "it reverts without a reason";
  return (MEANS[words] ? MEANS[words] + " (" + words + ")" : words).slice(0, 200);
}

export async function simulateSequence(client: PublicClient, account: Address, calls: PlannedCall[]): Promise<SequenceResult> {
  const chainId = client.chain!.id as ChainId;
  const outcome = (results: StepResult[], changes: Record<string, bigint> = {}): SequenceResult => ({ supported: true, results, firstFailure: results.findIndex((r) => !r.ok), gasUsed: results.reduce((a, r) => a + r.gasUsed, 0n), changes });
  if (!calls.length) return outcome([]);

  const ready: ContractCall[] = [];
  for (const c of calls) {
    try {
      ready.push(asSent(chainId, account, c));
    } catch (e) {
      return outcome([...ready.map((_, i) => ({ label: calls[i].label, ok: true, gasUsed: 0n })), { label: c.label, ok: false, error: (e as Error).message, gasUsed: 0n }]);
    }
  }
  const data = ready.map((c) => encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args }));
  notePlan(ready.map((c, i) => ({ label: calls[i].label, to: c.address, does: data[i].slice(0, 10) as Hex })));
  const total = GAS_PER_CALL * BigInt(calls.length);
  const params = [
    {
      blockStateCalls: [
        {
          blockOverrides: { gasLimit: numberToHex(total < BLOCK_GAS ? total : BLOCK_GAS) },
          calls: ready.map((c, i) => ({ from: account, to: c.address, data: data[i], gas: numberToHex(GAS_PER_CALL), ...(c.value ? { value: numberToHex(c.value) } : {}) })),
        },
      ],
      validation: false,
    },
    "latest",
  ];

  const refused: string[] = [];
  for (const { host, client: one } of eachClient(chainId, rpcOf(client), "simulate")) {
    let answers: SimulatedCall[];
    try {
      const blocks = (await one.request({ method: "eth_simulateV1", params } as never)) as unknown as Array<{ calls: SimulatedCall[] }>;
      answers = blocks[0].calls;
      if (answers.length !== calls.length) throw new Error("answered " + answers.length + " of " + calls.length + " calls");
    } catch (e) {
      const why = ((e as { details?: string }).details ?? (e as Error).message ?? "").split("\n")[0].slice(0, 80);
      const pays = calls.findIndex((c) => c.value);
      // no gas is charged here, so this can only mean what a call sends along
      if (/insufficient (funds|balance)/i.test(why) && pays >= 0) return outcome([...calls.slice(0, pays).map((c) => ({ label: c.label, ok: true, gasUsed: 0n })), { label: calls[pays].label, ok: false, error: "not enough of the chain's own coin", gasUsed: 0n }]);
      refused.push(host + " (" + why + ")");
      continue;
    }
    const changes: Record<string, bigint> = {};
    const results = answers.map((r, i): StepResult => {
      const step = { label: calls[i].label, gasUsed: BigInt(r.gasUsed) };
      if (r.status !== "0x1") return { ...step, ok: false, error: whyFailed(ready[i], r) };
      const own = tokenChanges(r.logs ?? [], account), { quote } = calls[i], more = quote ? better(quote, own) : 0;
      if (more > MORE_THAN_QUOTED) return { ...step, ok: false, doubt: true, error: "in the check it brings " + Math.round(more) + "% more than its quote says, so one of the endpoints is wrong or behind" };
      for (const [token, by] of Object.entries(own)) changes[token] = (changes[token] ?? 0n) + by;
      let result: unknown;
      try {
        result = r.returnData === "0x" ? undefined : decodeFunctionResult({ abi: ready[i].abi, functionName: ready[i].functionName, data: r.returnData });
      } catch {
        // it succeeded; a token that answers in its own way is no reason to doubt that
      }
      return { ...step, ok: true, result };
    });
    return outcome(results, changes);
  }
  return { supported: false, unsupportedReason: refused.join("; "), results: [], firstFailure: -1, gasUsed: 0n, changes: {} };
}

/** Why a trade with this simulation must not be sent, in words for a person; undefined when it may. */
export function stopReason(sim: SequenceResult): string | undefined {
  if (!sim.supported) return "The whole trade could not be checked before sending, so nothing was sent. Try again in a few minutes. Asked: " + sim.unsupportedReason + ".";
  const bad = sim.results[sim.firstFailure];
  return bad && "\"" + bad.label + "\" " + (bad.doubt ? "is not sent: " : "would fail: ") + bad.error + ". Nothing was sent.";
}
