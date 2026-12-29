/**
 * What really happened to what was sent, asked of the chain and never guessed from an exit code or from how long something took.
 *
 * Every transaction of a wallet has a number, one higher than the last, and of all that carry the same number the chain takes one.
 * So the number of transactions that a wallet has sent, which every endpoint knows, says whether a step can still happen: while its
 * number is free it can, and once it is used up either this step went through or something else took its place, for good.
 */
import { isAddressEqual, keccak256, serializeTransaction, type Address, type Hex, type PublicClient, type Transaction, type TransactionReceipt } from "viem";
import { blockBefore } from "./activity.js";
import { awake } from "./awake.js";
import { chainTime } from "./clock.js";
import { eachClient, getPublicClient } from "./clients.js";
import { PRIVATE_BROADCAST_RPC, type ChainId } from "./config.js";
import { withRetry } from "./dex.js";
import { noteFee } from "./network-fee.js";
import { asText, tokenChanges } from "./receipt.js";
import { isPermission, onlyPrepared, type Run, type Step } from "./steps.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** An endpoint that has not answered by then has not answered. */
const SILENT_MS = 8_000;
/** The answer; null when it is "that is not there"; undefined when there was none. One that came while this PC stood still is read first. */
function answer<T>(ask: Promise<T>, ms = SILENT_MS): Promise<T | null | undefined> {
  let timer: NodeJS.Timeout;
  const said = ask.catch((e: Error) => (/^Transaction(Receipt)?NotFoundError$/.test(e.name) ? null : undefined)), began = awake();
  const over = new Promise<undefined>((done) => {
    const look = () => {
      const left = ms - (awake() - began);
      if (left > 0) timer = setTimeout(look, left);
      else done(undefined);
    };
    look();
  });
  return Promise.race([said, over]).finally(() => clearTimeout(timer));
}

/** Every endpoint of a chain once, those for reading and those that keep the past. */
function everyone(chainId: ChainId, rpc: string | undefined): Array<{ host: string; client: PublicClient }> {
  const all = [...eachClient(chainId, rpc, "read"), ...eachClient(chainId, rpc, "logs")];
  return all.filter((one, i) => all.findIndex((x) => x.host === one.host) === i);
}

export interface Counts {
  /** how many transactions of the wallet are mined, by the endpoint that has seen most of them; undefined when none answered */
  mined: number | undefined;
  /** how many wait behind those, for all that the endpoints say */
  waiting: number;
}
/**
 * The numbers of a wallet. A single endpoint can keep transactions to itself that nobody else will ever see (one of Gnosis's held
 * five for months), and that must not put the bot on hold for good. So waiting is what the endpoint that is asked first
 * says, or what two of them say.
 */
export async function countsOf(chainId: ChainId, wallet: Address, rpc?: string): Promise<Counts> {
  const said = await Promise.all(
    eachClient(chainId, rpc, "read").map(async ({ client }) => {
      const count = (blockTag: "latest" | "pending") => answer(client.getTransactionCount({ address: wallet, blockTag }), 4_000);
      const [latest, pending] = await Promise.all([count("latest"), count("pending")]);
      return { latest: latest ?? undefined, pending: pending ?? undefined };
    }),
  );
  const seen = said.flatMap((s) => s.latest ?? []);
  if (!seen.length) return { mined: undefined, waiting: 0 };
  const mined = Math.max(...seen);
  const [first, ...others] = said.flatMap((s) => s.pending ?? []);
  const agreed = [first ?? 0, ...others].sort((a, b) => b - a)[1] ?? 0;
  return { mined, waiting: Math.max(0, first === undefined ? 0 : first - mined, agreed - mined) };
}

/**
 * The first number that is free for the next transaction of a wallet. Whoever asks a browser wallet for one writes this down first: when
 * nobody hears the wallet's answer, it is looked for from there. Throws when no endpoint says it, because then it could never be found.
 */
export async function nextNumber(chainId: ChainId, wallet: Address, rpc?: string): Promise<number> {
  const { mined, waiting } = await countsOf(chainId, wallet, rpc);
  if (mined === undefined) throw new Error("no endpoint says how many transactions this wallet has sent");
  return mined + waiting;
}

/** Whether a transaction that this bot has signed looks like this: its hash is made of all that is in it. */
function asSigned(t: Transaction, hash: Hex): boolean {
  try {
    const { chainId, nonce, gas, to, value, input: data, maxFeePerGas, maxPriorityFeePerGas, r, s, yParity } = t;
    return keccak256(serializeTransaction({ type: "eip1559", chainId: chainId!, nonce, gas, to, value, data, maxFeePerGas, maxPriorityFeePerGas }, { r, s, yParity: yParity! })) === hash;
  } catch {
    return false; // such numbers nobody can have signed
  }
}
/**
 * Those of this bot's own transactions that no block has yet, with the fee that each offers. Whoever takes their place has to offer more, and
 * pays that in full, so the word of an endpoint is not enough for it: what does not give the hash that the bot has written down is not true.
 */
export async function offersOf(chainId: ChainId, hashes: readonly Hex[]): Promise<Transaction[]> {
  const said = await Promise.all(everyone(chainId, undefined).flatMap(({ client }) => hashes.map(async (hash) => ({ hash, t: await answer(client.getTransaction({ hash })) }))));
  return said.flatMap(({ hash, t }) => (t && t.blockNumber === null && asSigned(t, hash) ? [t] : []));
}

const sentBefore = (client: PublicClient, wallet: Address, blockNumber: bigint) => withRetry(() => client.getTransactionCount({ address: wallet, blockNumber }), "transaction count");
/** The transactions of a wallet in one block; none when the block is older than `since`, in seconds. */
async function ofWallet(client: PublicClient, wallet: Address, blockNumber: bigint, since = 0): Promise<Transaction[]> {
  const { timestamp, transactions } = await withRetry(() => client.getBlock({ blockNumber, includeTransactions: true }), "block");
  return timestamp < BigInt(Math.floor(since)) ? [] : (transactions as Transaction[]).filter((t) => isAddressEqual(t.from, wallet));
}

/** The mined transaction of a wallet that has this number, whoever made it; undefined when it cannot be found. */
export async function txAt(chainId: ChainId, wallet: Address, nonce: number, rpc?: string): Promise<Transaction | undefined> {
  const client = getPublicClient(chainId, rpc, "logs") as PublicClient;
  // a block after another, further and further back, until the number was still free; then the one in between that used it
  const used = async (blockNumber: bigint) => (await sentBefore(client, wallet, blockNumber)) > nonce;
  const newest = await withRetry(() => client.getBlockNumber({ cacheTime: 0 }), "block number");
  if (!(await used(newest))) return undefined;
  let [free, taken] = [newest, newest];
  for (let back = 8n; ; back *= 4n) {
    free = newest > back ? newest - back : 0n;
    if (!(await used(free))) break;
    if (!free) return undefined;
    taken = free;
  }
  while (taken - free > 1n) {
    const middle = (taken + free) / 2n;
    if (await used(middle)) taken = middle;
    else free = middle;
  }
  return (await ofWallet(client, wallet, taken)).find((t) => t.nonce === nonce);
}

/**
 * What a wallet has had mined since a moment, whoever sent it, the oldest first. For a trade of which only its beginning is written
 * down: the computer it ran on is gone. Throws when that cannot be read. `most`: with more than that it is somebody else's wallet, too.
 * `sent`: how many it has sent by now, as all endpoints say together. The one that is asked for the blocks may be behind the others, and
 * what it does not show would pass for a trade that was never sent, and that is sent again.
 */
export async function minedSince(chainId: ChainId, wallet: Address, since: Date, most = 150, sent = 0): Promise<TransactionReceipt[]> {
  const client = getPublicClient(chainId, undefined, "logs") as PublicClient;
  const second = since.getTime() / 1000 - 60; // a minute to spare: the clocks of the computer that wrote it down and of the chain differ
  const from = await blockBefore(client, second), to = await withRetry(() => client.getBlockNumber({ cacheTime: 0 }), "block number");
  const blocks: bigint[] = [];
  const look = async (a: bigint, sentA: number, b: bigint, sentB: number): Promise<void> => {
    if (sentA >= sentB) return;
    if (b - a <= 1n) return void blocks.push(b);
    const middle = (a + b) / 2n, sent = await sentBefore(client, wallet, middle);
    await look(a, sentA, middle, sent);
    await look(middle, sent, b, sentB);
  };
  const [sentA, sentB] = await Promise.all([sentBefore(client, wallet, from), sentBefore(client, wallet, to)]);
  if (sentB < sent) throw new Error("the endpoint that was asked what this wallet has sent has not seen all of it yet");
  if (sentB - sentA > most) throw new Error("the wallet has sent " + (sentB - sentA) + " transactions since then");
  await look(from, sentA, to, sentB);
  const all: TransactionReceipt[] = [];
  for (const block of blocks) for (const { hash } of await ofWallet(client, wallet, block, second)) all.push((await withRetry(() => client.getTransactionReceipt({ hash }), "receipt")) as TransactionReceipt);
  return all;
}
/** Whether a private endpoint can still have a transaction that nobody else knows. They give up after a few minutes. */
export const keptPrivate = (chainId: ChainId, since: Date): boolean => !!PRIVATE_BROADCAST_RPC[chainId] && Date.now() - since.getTime() < 3600_000;

/**
 * Whether a transaction that a browser wallet has sent is this step: the same function of the same contract. The person may have given
 * it another fee there, which makes another hash, or changed the amount of a permission. Several calls in one are a transaction of the
 * wallet to itself that names where each of them goes; one that only cancels another goes to itself, too, and so do calls that the person
 * has made on another site. What this bot signs itself it knows by its hash.
 */
const isThis = (t: Pick<Transaction, "to" | "input">, step: Pick<Step, "to" | "does" | "calls">): boolean =>
  !!t.to && ((isAddressEqual(t.to, step.to) && (step.calls ? step.calls.every((c) => t.input.toLowerCase().includes(c.to.slice(2).toLowerCase())) : t.input.slice(0, 10).toLowerCase() === step.does.toLowerCase())) || (step.calls?.length === 1 && isThis(t, step.calls[0])));

export type Fate =
  /** it is in a block. `hash` is the version of it that got there, `nonce` its number where that had to be looked for. `shown`: how many endpoints say what it did there, `denied`: for how many its number is still free */
  | { is: "mined"; hash: Hex; receipt: TransactionReceipt; nonce?: number; shown?: number; denied?: number }
  /** the wallet has not made one transaction of its calls but sent them one after the other, none before this number */
  | { is: "one by one"; from: number }
  /** another transaction has used up its number, so it can never happen */
  | { is: "taken back"; by: Hex }
  /** it is mined, or something else that has used up its number, but nobody shows it. `surely`: it is this one that is mined */
  | { is: "hidden"; surely: boolean }
  /** the network knows it and has not taken it yet. Without a number when somebody else sends it for the wallet */
  | { is: "waiting"; nonce: number | undefined }
  /** its number is free, and nobody knows it. It may still happen: somebody may have kept it */
  | { is: "nowhere" }
  /** no endpoint answers */
  | { is: "silent" };

/**
 * What a transaction did, by what several endpoints show of it: the word of most of them, because one alone can be wrong. One against one it
 * went through: what has failed has spent nothing and does not count for the limit of a day, so that has to be certain.
 */
function mostSay(receipts: ReadonlyArray<TransactionReceipt | null | undefined>): TransactionReceipt | undefined {
  const all = receipts.filter((r) => !!r), good = all.filter((r) => r.status === "success"), right = 2 * good.length >= all.length ? good : all.filter((r) => r.status !== "success");
  // among those, too: which version it was, and what it has moved
  const says = right.map((r) => [r.transactionHash, ...(r.logs ?? []).flatMap((l) => [l.address, ...l.topics, l.data])].join().toLowerCase()), like = (i: number) => says.filter((x) => x === says[i]).length;
  return right[right.reduce((best, _, i) => (like(i) > like(best) ? i : best), 0)];
}

/** What became of one step until now. */
export async function fateOf(chainId: ChainId, wallet: Address, step: Pick<Step, "nonce" | "next" | "hashes" | "to" | "does" | "calls">, rpc?: string): Promise<Fate> {
  const said = await Promise.all(
    everyone(chainId, rpc).map(async ({ client }) => {
      const [count, receipts, known] = await Promise.all([
        answer(client.getTransactionCount({ address: wallet, blockTag: "latest" })),
        Promise.all(step.hashes.map((hash) => answer(client.getTransactionReceipt({ hash })))),
        Promise.all(step.hashes.map((hash) => answer(client.getTransaction({ hash })))),
      ]);
      return { count, receipts, known };
    }),
  );
  const known = said.flatMap((s) => s.known).filter((t) => !!t), own = known.find((t) => isAddressEqual(t.from, wallet)), nonce = own?.nonce ?? step.nonce;
  // one receipt of each endpoint, because only one version of a step can get into a block
  const receipts = said.map((s) => s.receipts.find(Boolean)), receipt = mostSay(receipts), shown = receipts.filter(Boolean).length;
  const denied = nonce === undefined ? 0 : said.filter((s, i) => !receipts[i] && typeof s.count === "number" && s.count <= nonce).length;
  // one against two for whom its number is still free is not known yet: they are a block behind it, or it is wrong
  if (receipt && (shown > 1 || denied < 2)) return { is: "mined", hash: receipt.transactionHash, receipt, shown, denied };
  const counts = said.flatMap((s) => s.count ?? []);
  if (!counts.length) return { is: "silent" };
  if (known.some((t) => t.blockNumber !== null)) return { is: "hidden", surely: true };
  if (known.length && !own) return { is: "waiting", nonce: undefined };
  const mined = Math.max(...counts);
  // The blocks are shown by one endpoint. What it says has used up a number counts when another one has it there, too, or when nobody
  // else says that it is not there: something that never happened would let a trade that still comes pass for one that never can
  const seen = async (t: Transaction): Promise<boolean> => {
    const others = await Promise.all(everyone(chainId, rpc).map(({ client }) => answer(client.getTransaction({ hash: t.hash }))));
    return others.filter((o) => o && o.blockNumber !== null && o.nonce === t.nonce && isAddressEqual(o.from, wallet)).length > 1 || !others.includes(null);
  };
  // the number of a browser wallet's transaction may be unknown. Then it is looked for among all that the wallet has sent since it was asked
  const from = nonce ?? step.next;
  let back: Transaction | undefined;
  for (let n = from ?? mined; n < mined && n < (nonce ?? from! + 9 + (step.calls?.length ?? 0)) + 1; n++) {
    const t = await txAt(chainId, wallet, n, rpc).catch(() => undefined);
    if (!t) return { is: "hidden", surely: false };
    if (step.hashes.includes(t.hash) || (step.next !== undefined && isThis(t, step))) {
      const receipt = await answer(getPublicClient(chainId, rpc, "logs").getTransactionReceipt({ hash: t.hash }));
      return receipt ? { is: "mined", hash: t.hash, receipt: receipt as TransactionReceipt, nonce: n } : { is: "hidden", surely: true };
    }
    if (n === nonce) return (await seen(t)) ? { is: "taken back", by: t.hash } : { is: "hidden", surely: false };
    // One of the calls that were to be sent as one, sent by itself: a wallet may do that when it cannot do it otherwise. A permission alone
    // is no proof of it: the person may have given the same one somewhere else, and it moves nothing
    if (step.calls?.some((c) => !isPermission(c) && isThis(t, c))) return { is: "one by one", from: from! };
    // The first that it has sent since it was asked is an empty one to itself: that is how a wallet cancels one, and this is the only one
    // that it can have been. An empty one that makes a wallet a smart one, or an ordinary one again, is of a kind of its own
    if (n === from && !!t.to && isAddressEqual(t.to, wallet) && t.input === "0x" && t.type !== "eip7702") back = t;
  }
  if (back) return (await seen(back)) ? { is: "taken back", by: back.hash } : { is: "hidden", surely: false };
  return own ? { is: "waiting", nonce: own.nonce } : { is: "nowhere" };
}

/** What became of a whole command. */
export interface Became {
  /**
   * "all": everything that was planned went through. "part": some of it moved money, and the rest did not happen, or not yet, or nobody
   * knows any more what the rest was. "nothing": no step moved money until now, except from one kind of money into another.
   */
  is: "all" | "part" | "nothing";
  /** the steps that may still happen, or have happened without anybody showing it */
  open: Step[];
  /** what was sent, with what became of each */
  steps: Step[];
  /** the planned calls that move money and did not go through, open ones among them */
  rest: string[];
  /** what the wallet's balances changed by through it, by the token's address in lower case */
  changes: Record<string, bigint>;
}
/** The names of what a step does: of several calls in one, all of them. */
const labels = (s: Step): string[] => s.calls?.filter((c) => !isPermission(c)).map((c) => c.label) ?? [s.label];

/** Puts together what is known of the steps. `planned`: the names of those that were to move money, or undefined when nobody knows any more. */
export function sumUp(steps: Step[], planned: readonly string[] | undefined, chain?: number): Became {
  const changes: Record<string, bigint> = {};
  for (const s of steps) if (s.is === "done") for (const [token, by] of Object.entries(s.changes ?? {})) changes[token] = (changes[token] ?? 0n) + BigInt(by);
  const money = steps.filter((s) => !isPermission(s)), done = money.filter((s) => s.is === "done"), moved = done.filter((s) => !onlyPrepared(s, chain));
  const rest = [...(planned ?? money.filter((s) => !s.earlier).flatMap(labels))];
  // by their names, not by their places: a permission that was planned may turn out to be there already
  for (const name of done.filter((s) => !s.earlier).flatMap(labels)) if (rest.includes(name)) rest.splice(rest.indexOf(name), 1);
  return { is: !moved.length ? "nothing" : rest.length || !planned ? "part" : "all", open: steps.filter((s) => !s.is), steps, rest, changes };
}

/**
 * Asks the chain about every step whose end the command itself did not see. `patienceMs`: how long to go on asking about one that is
 * on its way.
 */
export async function whatBecame(run: Pick<Run, "chain" | "wallet" | "plan" | "steps">, patienceMs = 0): Promise<Became> {
  const { chain, wallet } = run;
  const steps: Step[] = run.steps.map((s) => ({ ...s }));
  const began = awake();
  if (chain && wallet)
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s.is) continue;
      // its number was chosen and it was never signed: the program ended between the two
      if (s.nonce !== undefined && !s.hashes.length) s.is = "not sent";
      else for (;; await sleep(4_000)) {
        const fate = await fateOf(chain as ChainId, wallet, s);
        if (fate.is === "one by one") {
          // from here on each of them is a step of its own. How many the wallet has sent is what is looked for now
          steps.splice(i--, 1, ...s.calls!.map((c) => ({ ...c, at: s.at, next: fate.from, hashes: [] })));
          break;
        }
        if (fate.is === "mined") await noteFee(chain as ChainId, fate.receipt, { at: s.at });
        // by that it is known what took its place, when nobody knows it any more
        if (fate.is === "waiting") s.nonce ??= fate.nonce;
        // it sends them in their order: those after this one are behind it
        if (fate.is === "mined" && fate.nonce !== undefined) for (const later of steps.slice(i + 1)) if (later.next === s.next && !later.hashes.length) later.next = fate.nonce + 1;
        // without a hash it is known only by what it looks like, and what waits may be this one
        if (fate.is !== "taken back" || s.hashes.length || (await nothingWaits(chain as ChainId, wallet))) settle(s, fate, wallet);
        // one whose number is used up has happened, one way or the other, and no time that runs out makes that undone
        if ((fate.is === "nowhere" || fate.is === "waiting") && (await tooLate(chain as ChainId, wallet, s))) s.is = "too late";
        if (s.is || awake() - began > patienceMs) break;
      }
    }
  return sumUp(steps, run.plan.length ? run.plan.filter((p) => !isPermission(p)).map((p) => p.label) : undefined, chain);
}

/** Writes into a step what the chain says about it, when that is final. */
function settle(s: Step, fate: Fate, wallet: Address): void {
  if (fate.is === "taken back") s.is = "taken back";
  if (fate.is !== "mined") return;
  const ok = fate.receipt.status === "success";
  s.is = ok ? "done" : "failed";
  s.hashes = [...s.hashes.filter((h) => h !== fate.hash), fate.hash];
  s.changes = ok ? asText(tokenChanges(fate.receipt.logs ?? [], wallet)) : undefined;
}

async function nothingWaits(chainId: ChainId, wallet: Address): Promise<boolean> {
  const { mined, waiting } = await countsOf(chainId, wallet);
  return mined !== undefined && !waiting;
}
/** A browser wallet that was asked and has not sent anything in this time never will: its question went away with the program that asked. */
const FORGOTTEN_S = 2 * 3600;
/** Whether a step whose number is still free can never happen any more: a swap knows its own last moment, by the clock of the chain. */
async function tooLate(chainId: ChainId, wallet: Address, s: Step): Promise<boolean> {
  const last = s.until ?? (s.hashes.length ? undefined : Date.parse(s.at) / 1000 + FORGOTTEN_S);
  if (last === undefined || chainTime() < last) return false; // not worth a question
  if (!s.hashes.length && !(await nothingWaits(chainId, wallet))) return false; // a wallet that never named a hash can have sent it all the same
  const now = await answer((getPublicClient(chainId) as PublicClient).getBlock());
  return !!now && Number(now.timestamp) > last + 60;
}
