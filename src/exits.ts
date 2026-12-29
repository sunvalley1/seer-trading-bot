/**
 * What the two commands that bring money out of a market share, unwind.ts and redeem.ts: who signs, the way up through the markets
 * above, the check of the whole sequence before anything is sent, and the sending, counted by what really arrived.
 *
 * Nothing in here asks whether a market may be entered: no rule for the way in ever closes the way out.
 */
import { appendFileSync } from "node:fs";
import { encodeFunctionData, formatUnits, getAddress, isAddress, isAddressEqual, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import type { Args } from "./args.js";
import { agentWith, byBudgetMode } from "./agent-wallets.js";
import { agentDef } from "./agents.js";
import { resolveSigner, getPublicClient, type Signer } from "./clients.js";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { outcomeName } from "./describe.js";
import { erc20FullAbi, seerRouterAbi } from "./dex.js";
import { AGENT } from "./env.js";
import { readCommand, tooMany } from "./estimate.js";
import { readApart, readMany } from "./many.js";
import { asRecorded, type MarketState } from "./market-state.js";
import { usdPerUnit } from "./money.js";
import { quoted } from "./names.js";
import { feesLine } from "./network-fee.js";
import { goOn } from "./next-command.js";
import { allMarkets, originsOf } from "./origin.js";
import { DUST, joinUp, readPaths, redeemUp, type Held, type JoinStep, type Path, type RedeemStep } from "./path.js";
import { asSent } from "./pools.js";
import { tokenChanges, waitForReceipt } from "./receipt.js";
import { startRunLog, withoutAddress } from "./runlog.js";
import { botLabel, botMode } from "./settings.js";
import { simulateSequence, stopReason, type PlannedCall, type SequenceResult } from "./simulate.js";
import { readWallet, tokensOf, type Wallet } from "./snapshot.js";
import { seerRouter } from "./trade.js";
import { gasCost, sendAndWait, sendTogether } from "./tx.js";
import { setsGas } from "./ways-out.js";
import { count, list } from "./words.js";

const key = (a: Address) => a.toLowerCase();
const last = <T>(all: readonly T[]): T => all[all.length - 1];

/** An amount in a sentence: four digits behind the point, and never 0 for something that is there. */
export function say(amount: bigint, decimals = 18): string {
  const x = Number(formatUnits(amount, decimals));
  return x === 0 || Math.abs(x) >= 0.0001 ? x.toFixed(4) : x.toPrecision(2);
}

// ---------------------------------------------------------------- the end of a command

/** Ends a command: the message is for a person, `code` is what the program ends with. */
export class Stop extends Error {
  constructor(
    message: string,
    readonly code = 1,
  ) {
    super(message);
  }
}

/** What went wrong without the whole request behind it, which is what viem puts there. */
export function inShort(e: unknown): string {
  const { shortMessage, details, message } = (e ?? {}) as { shortMessage?: string; details?: string; message?: string };
  // for an error without a number viem has only this sentence, and what the wallet or the node said stands beside it
  return ((/unknown RPC error/i.test(shortMessage ?? "") && details) || shortMessage || message || String(e)).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 2).join(" ").slice(0, 700);
}

/** Runs a money command. Whatever goes wrong ends in a sentence; where in the code it happened stands in the log only. */
export async function command(kind: string, work: () => Promise<void>): Promise<never> {
  const log = startRunLog(kind);
  try {
    await work();
  } catch (e) {
    console.error("");
    console.error(e instanceof Stop ? e.message : inShort(e));
    try {
      if (log && !(e instanceof Stop)) appendFileSync(log, withoutAddress((e as Error)?.stack ?? String(e)) + "\n");
    } catch {
      /* logging must never break a run */
    }
    process.exit(e instanceof Stop ? e.code : 1);
  }
  process.exit(0);
}

/**
 * What was typed: one market, the options of both commands, and those that only this one has. One that nobody knows ends the command:
 * a misspelt --dry-run would send, and a misspelt --sets would let all of it go.
 */
export function commandLine(usage: string, own: { flags: readonly string[]; values: readonly string[] } = { flags: [], values: [] }): { args: Args; ref: string; dryRun: boolean } {
  const read = () => {
    const args = readCommand(process.argv.slice(2), { values: [...own.values, "account", "expect-account", "signer"], flags: [...own.flags, "join", "no-join", "dry-run", "yes", "no-batch"] }), odd = tooMany(args);
    if (odd) throw new Error(odd);
    return args;
  };
  let args: Args;
  try {
    args = read();
  } catch (e) {
    throw new Stop((e as Error).message + "\nNothing was sent.", 2);
  }
  const [ref] = args._, dryRun = !!args["dry-run"];
  if (!ref) throw new Stop(usage, 2);
  if (!dryRun && !args.yes) throw new Stop("Nothing is sent without --yes. Run it with --dry-run first.", 2);
  return { args, ref, dryRun };
}

// ---------------------------------------------------------------- who signs

/** The last word of a dry run where nothing is sent without --expect-account: all that has to be typed so that it is done. */
export const tried = (args: Args, signer: Signer): string => "\nDRY RUN  Nothing was sent. With --yes " + (args["expect-account"] === undefined ? "--expect-account " + signer.address + " " : "") + "instead of --dry-run it is.";

/** The wallet of this command, after every check that it is the right one. `must`: nothing is sent without --expect-account. */
export async function signerFor(chainId: ChainId, args: Args, must: boolean): Promise<Signer> {
  const dryRun = !!args["dry-run"], said = args["expect-account"], own = process.env.LIQUIDITY_WALLET?.trim();
  for (const name of ["expect-account", "account"]) if (args[name] !== undefined && !(typeof args[name] === "string" && isAddress(args[name], { strict: false }))) throw new Stop("--" + name + " needs the address of a wallet after it, 0x and 40 characters. Nothing was sent.", 2);
  if (!said && must && !dryRun) throw new Stop("Say which wallet this is for: --expect-account 0x... Without that nothing is sent.", 2);
  const expected = said === undefined ? undefined : getAddress(said as string);
  if (expected && own && isAddress(own, { strict: false }) && !isAddressEqual(own as Address, expected)) {
    // in approve mode that is the person's wallet, whichever agent is named
    const yours = botMode() === "approve", whose = yours ? agentWith(expected)?.name : undefined;
    throw new Stop("WRONG FOLDER OR WALLET. Nothing was sent.\n  " + (yours ? "your wallet" : AGENT ? agentDef(AGENT).name + "'s wallet" : "the wallet of this folder") + " (LIQUIDITY_WALLET): " + getAddress(own) + "\n  --expect-account: " + expected + "\n  " + (whose ? "That is " + whose + "'s own wallet, and in approve mode no command sells or collects there. So first: " + byBudgetMode("this command again") : "Each agent has a wallet of its own. To act for one of them, name it: --agent opus (or fable, astra, sol)."));
  }
  const signer = await resolveSigner(chainId, { signer: args.signer as string | undefined, rpc: args.rpc as string | undefined, account: args.account as string | undefined, expectAccount: expected, dryRun, noBatch: !!args["no-batch"] });
  signer.address = getAddress(signer.address); // as it was typed, with one capital letter wrong, no node takes it
  try {
    console.log("SIGNER   " + signer.mode + "  " + signer.address);
    console.log("BOT      " + botLabel() + "   wallet " + (own || "(LIQUIDITY_WALLET unset)"));
    if (expected && !isAddressEqual(expected, signer.address)) throw new Stop("WRONG WALLET. Nothing was sent.\n  --expect-account: " + expected + "\n  " + (signer.mode === "metamask" ? "connected in the browser: " : "the key here is for: ") + getAddress(signer.address));
    if (expected) console.log("         wallet matches --expect-account");
    if (!dryRun) {
      const on = await signer.walletClient().getChainId().catch(() => undefined);
      if (on !== undefined && on !== Number(chainId)) throw new Stop("WRONG NETWORK. Nothing was sent. This market is on " + CHAIN_SHORT[chainId] + ", and the wallet is on " + (CHAIN_SHORT[on as ChainId] ?? "chain " + on) + ".");
    }
    return signer;
  } catch (e) {
    signer.close();
    throw e;
  }
}

// ---------------------------------------------------------------- the wallet at work

/** What a transaction takes out of the wallet. The contract that takes it has to be allowed to first. */
export interface Take {
  token: Address;
  amount: bigint;
  spender: Address;
  /** "Yes -> Seer Router" */
  what: string;
}
export interface Step extends PlannedCall {
  takes: readonly Take[];
}

/**
 * A wallet during one command: what it holds, what it has allowed, and what it sends. Both are read once and then counted, by what
 * the receipt of each transaction says. Read again right after one, a node that is a block late says that nothing has arrived, and
 * the step that needed it would be left out.
 */
export class Work {
  /** transactions that went through */
  sent = 0;
  /** transactions that were handed to the network, however they ended */
  offered = 0;
  /** transactions in the last check */
  planned = 0;
  private readonly now = new Map<string, bigint>();
  private readonly came = new Map<string, bigint>();
  private readonly allowed = new Map<string, bigint>();
  /** the most an approval has used in a check */
  private approval = 80_000n;

  constructor(
    readonly client: PublicClient,
    readonly chainId: ChainId,
    readonly signer: Pick<Signer, "mode" | "address" | "walletClient" | "batch">,
    private first: Wallet,
    /** who sends one call, and several at once; a test puts its own here */
    private readonly by = { one: sendAndWait, together: sendTogether },
  ) {}

  readonly held: Held = (token) => this.now.get(key(token)) ?? this.first.held(token);
  /** what this command has brought of a token so far, or taken: the sum of what its receipts say */
  readonly change = (token: Address): bigint => this.came.get(key(token)) ?? 0n;

  /** Whether anything has come into the wallet or gone out of it. A permission moves nothing, and neither does a transaction that failed. */
  get moved(): boolean {
    return [...this.came.values()].some((x) => x !== 0n);
  }

  /** A receipt can name tokens that nobody asked the wallet for. */
  private reads(token: Address): boolean {
    try {
      return this.held(token) >= 0n;
    } catch {
      return false;
    }
  }

  /** Whether nothing came of it: nothing was sent, or in a dry run there was nothing to send. */
  idle(dryRun: boolean): boolean {
    return !this.sent && !(dryRun && this.planned);
  }

  /** Whether a person has to confirm each transaction by itself. */
  get asksForEach(): boolean {
    return this.signer.mode === "metamask" && !this.signer.batch;
  }

  /** The approvals still missing for these steps, one for each token and contract, however many of the steps take it. */
  async approvals(steps: readonly Step[]): Promise<PlannedCall[]> {
    const pair = (t: Take) => key(t.token) + key(t.spender), all = new Map<string, Take>();
    for (const t of steps.flatMap((s) => s.takes)) all.set(pair(t), { ...t, amount: t.amount + (all.get(pair(t))?.amount ?? 0n), what: all.get(pair(t))?.what ?? t.what });
    const unknown = [...all.values()].filter((t) => !this.allowed.has(pair(t)));
    const got = await readMany<bigint>(this.client, unknown.map((t) => ({ address: t.token, abi: erc20FullAbi, functionName: "allowance", args: [this.signer.address, t.spender] })), "what the wallet has approved on " + CHAIN_SHORT[this.chainId], 300);
    unknown.forEach((t, i) => this.allowed.set(pair(t), got[i] ?? 0n));
    return [...all.values()].filter((t) => this.allowed.get(pair(t))! < t.amount).map((t) => ({ label: "approve " + t.what, address: t.token, abi: erc20FullAbi, functionName: "approve", args: [t.spender, t.amount] }));
  }

  /** Runs the steps, with the approvals they still need before them, against the chain as it is now. Sends nothing. */
  async check(steps: readonly Step[]): Promise<{ sim: SequenceResult; calls: PlannedCall[] }> {
    const approvals = await this.approvals(steps), calls = [...approvals, ...steps];
    this.planned = calls.length;
    const sim = await simulateSequence(this.client, this.signer.address, calls);
    for (const r of sim.results.slice(0, approvals.length)) if (r.gasUsed > this.approval) this.approval = r.gasUsed;
    return { sim, calls };
  }

  /** Sends the missing approvals and then each step, always after the one before it is mined, or all of them at once where the wallet can do that. */
  async send(steps: readonly Step[]): Promise<void> {
    if (!steps.length) return;
    const approvals = await this.approvals(steps), { client, chainId, signer } = this;
    // whoever sends says so for each transaction, the moment it is handed over
    const log = (l: string) => {
      if (/^ +submitted /.test(l)) this.offered++;
      console.log(l);
    };
    const note = (changes: Readonly<Record<string, bigint>>) => {
      this.sent++;
      for (const [token, amount] of Object.entries(changes) as Array<[Address, bigint]>) {
        this.came.set(token, this.change(token) + amount);
        if (this.reads(token)) this.now.set(token, this.held(token) + amount);
      }
    };
    const allow = (c: PlannedCall) => this.allowed.set(key(c.address) + key(c.args![0] as Address), c.args![1] as bigint);
    const used = (s: Step) => s.takes.forEach((t) => this.allowed.set(key(t.token) + key(t.spender), (this.allowed.get(key(t.token) + key(t.spender)) ?? 0n) - t.amount));
    if (signer.batch) {
      // One transaction may use only so much gas, and what each call here can use at most is not known. 30 calls stay far under it.
      const calls = [...approvals, ...steps];
      for (let i = 0; i < calls.length; i += 30) {
        const part = calls.slice(i, i + 30), ready = part.map((c) => asSent(chainId, signer.address, c));
        let stopped: unknown, to: Address | null | undefined;
        const said = await signer.batch(ready.map((c, k) => ({ to: c.address, data: encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args }), value: c.value ?? 0n, label: part[k].label })), count(part.length, "step") + ": " + last(part).label).catch((e): Hex[] => {
          stopped = e;
          return (e as { hashes?: Hex[] })?.hashes ?? []; // what it has sent before it stopped is counted all the same
        }), hashes = [...new Set(said)]; // one transaction for all calls can be named once for each of them
        hashes.forEach((hash, k) => log("  submitted " + (hashes.length > 1 && part[k] ? part[k].label : count(part.length, "step") + " at once").padEnd(37) + " " + hash));
        for (const hash of hashes) {
          const receipt = await waitForReceipt(client, getPublicClient(chainId, undefined, "logs"), chainId, hash, log);
          note(tokenChanges(receipt.logs ?? [], signer.address));
          to = receipt.to;
        }
        // Most wallets make one transaction of all of them, from the wallet to itself. Others send them one after the other, and stop at the first that goes wrong.
        const forAll = hashes.length === 1 && !(to && isAddressEqual(to, part[0].address) && !isAddressEqual(to, signer.address));
        if (!stopped && hashes.length < part.length && !forAll) stopped = new Error("Your wallet has sent " + hashes.length + " of the " + count(part.length, "transaction") + ', up to "' + part[hashes.length - 1]?.label + '", and not the others.');
        if (stopped) throw stopped;
      }
      approvals.forEach(allow);
      steps.forEach(used);
      return;
    }
    const wallet = signer.walletClient();
    // each is counted when it is through: when the next one fails, that is what has happened so far
    const given = approvals.length > 3 && signer.mode === "key" ? await this.by.together(wallet, client, chainId, approvals.map((c) => ({ ...c, gas: this.approval })), log) : [];
    given.forEach((r) => note(r.changes));
    for (const c of approvals.slice(given.length)) note((await this.by.one(wallet, client, chainId, c, c.label, log)).changes);
    approvals.forEach(allow);
    for (const s of steps) {
      note((await this.by.one(wallet, client, chainId, s, s.label, log, s === steps[steps.length - 1])).changes);
      used(s);
    }
  }

  /**
   * After something went wrong: reads the wallet again, and where there is less than was counted, that is what there is. A node that
   * is a block late says less too, so it is given time to say something else.
   */
  async lookAgain(tokens: readonly Address[]): Promise<void> {
    const seen = new Map<Address, bigint>(), short = () => tokens.filter((t) => (seen.get(t) ?? 0n) < this.held(t));
    for (let i = 0; i < 4 && (!i || short().length); i++) {
      if (i || this.offered) await sleep(5000);
      const { held } = await readWallet(this.client, this.chainId, this.signer.address, tokens);
      for (const t of tokens) if (held(t) >= (seen.get(t) ?? 0n)) seen.set(t, held(t));
    }
    for (const t of short()) this.now.set(key(t), seen.get(t)!);
    this.allowed.clear();
  }
}

/** The lines of a check, for a person: what would go through and what would not. Many approvals are one line. */
export function checkLines(sim: SequenceResult): string[] {
  const line = (ok: boolean, label: string, error?: string, doubt?: true) => "  " + (ok ? "ok       " : doubt ? "UNSURE   " : "REVERTS  ") + label + (error ? "   <- " + error : "");
  const good = sim.results.filter((r) => r.ok && r.label.startsWith("approve "));
  return [...(good.length > 6 ? [line(true, count(good.length, "approval") + ", one for each token that a contract takes")] : []), ...sim.results.flatMap((r) => (good.length > 6 && good.includes(r) ? [] : [line(r.ok, r.label, r.error, r.doubt)]))];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Checks a sequence and says what came out. It throws when that must not be sent. */
async function passed(work: Work, steps: readonly Step[], dryRun: boolean): Promise<SequenceResult> {
  let { sim, calls } = await work.check(steps);
  // the node that checks may not have seen yet what was sent a moment ago
  for (let i = 0; i < 4 && work.offered && stopReason(sim); i++) {
    await sleep(4000);
    ({ sim, calls } = await work.check(steps));
  }
  console.log("");
  if (!sim.supported) {
    if (!dryRun) throw new Stop("REFUSED  " + stopReason(sim));
    console.log("CHECK    nobody could check it just now, and with --yes nothing would be sent then. Asked: " + sim.unsupportedReason + ".");
    return sim;
  }
  console.log("CHECK    " + count(calls.length, "transaction") + " in this order against the chain as it is now, " + (work.offered ? "not sent yet:" : "nothing sent yet:"));
  checkLines(sim).forEach((l) => console.log(l));
  const no = stopReason(sim);
  if (no) throw new Stop("REFUSED  " + no);
  // What is missing is only a word of warning: the network wants to see more than it takes, and a part of the way is better than none.
  // The file it comes from needs this one, so it is not named at the top.
  const [fee, lack] = await Promise.all([gasCost(work.client, work.chainId, sim.gasUsed).catch(() => undefined), import("./send-trade.js").then((m) => m.feesMissing(work.client, work.chainId, work.signer.address, sim)).catch(() => undefined)]);
  if (fee) console.log(feesLine(fee, work.chainId, work.asksForEach ? calls.length : 0));
  if (lack) console.log("         " + lack);
  return sim;
}

// ---------------------------------------------------------------- the way up

const fees = new Map<string, Promise<number>>();
/** What a million gas costs in the root's money; 0 when nobody says it, and then no fee keeps anything back. It is asked once. */
export function feeOf(client: PublicClient, chainId: ChainId, root: Address): Promise<number> {
  const known = fees.get(chainId + key(root));
  if (known) return known;
  const fee = Promise.all([gasCost(client, chainId, 1_000_000n).catch(() => undefined), usdPerUnit(client, chainId, root).catch(() => undefined)]).then(([gas, usd]) => (gas?.usd !== undefined && usd?.usd ? gas.usd / usd.usd : 0));
  fees.set(chainId + key(root), fee);
  return fee;
}

const resolveAbi = parseAbi(["function resolve()"]);

export type UpStep = ({ kind: "redeem" } & RedeemStep) | ({ kind: "join" } & JoinStep);

/**
 * What to do from `from` up to the root, the lowest first, with what the wallet has and what each step brings to the next: a settled
 * level is cashed in, and in an open one the complete sets are put together where `join` says so.
 */
export function wayUp(path: Path, held: Held, from: number, join: (level: number) => boolean): UpStep[] {
  const now = new Map<string, bigint>(), get: Held = (t) => now.get(key(t)) ?? held(t), add = (t: Address, x: bigint) => void now.set(key(t), get(t) + x);
  const out: UpStep[] = [];
  for (let level = Math.min(from, (path.dead ?? path.levels.length) - 1); level >= 0; level--) {
    if (path.levels[level].payouts) for (const s of redeemUp(path, get).filter((x) => x.level === level)) {
      s.tokens.forEach((t, i) => add(t, -s.amounts[i]));
      add(s.gives, s.expect);
      out.push({ kind: "redeem", ...s });
    }
    else if (join(level)) for (const s of joinUp(path, get, level).filter((x) => x.level === level)) {
      s.pays.forEach((t) => add(t, -s.amount));
      add(s.gives, s.amount);
      out.push({ kind: "join", ...s });
    }
  }
  return out;
}

/** What the wallet has after these steps. */
export function afterwards(held: Held, ups: readonly UpStep[]): Held {
  const now = new Map<string, bigint>(), add = (t: Address, x: bigint) => void now.set(key(t), (now.get(key(t)) ?? held(t)) + x);
  for (const u of ups) {
    if (u.kind === "redeem") u.tokens.forEach((t, i) => add(t, -u.amounts[i]));
    else u.pays.forEach((t) => add(t, -u.amount));
    add(u.gives, u.kind === "redeem" ? u.expect : u.amount);
  }
  return (t) => now.get(key(t)) ?? held(t);
}

/** What a level pays in: the root's money, or the tokens of an outcome one level further up. */
export const paidIn = (path: Path, level: number, money: string): string => (level === 0 ? money : outcomeName(path.levels[level - 1], path.levels[level].parentSlot!, 40) + " tokens of the market above");

/** The transactions for a way up. `money`: what the root's money is called. */
export function upSteps(chainId: ChainId, path: Path, ups: readonly UpStep[], record: ReadonlySet<number>, money: string): Step[] {
  const router = seerRouter(chainId), recorded = new Set<number>();
  return ups.flatMap((u): Step[] => {
    const level = path.levels[u.level], name = (slot: number) => (slot === level.outcomes.length - 1 ? "Invalid" : level.outcomes[slot]);
    const take = (token: Address, amount: bigint): Take => ({ token, amount, spender: router, what: name(level.tokens.findIndex((t) => key(t) === key(token))) + " -> Seer Router" });
    // the router's first argument is the root's money on every level, also where a level pays in the token of the one above
    if (u.kind === "join") return [{ label: "merge " + say(u.amount) + " complete sets into " + paidIn(path, u.level, money), address: router, abi: seerRouterAbi, functionName: "mergePositions", args: [path.collateral, u.market, u.amount], takes: u.pays.map((t) => take(t, u.amount)) }];
    const first = record.has(u.level) && !recorded.has(u.level) && recorded.add(u.level);
    return [
      ...(first ? [{ label: "record the answer of " + (u.level === path.levels.length - 1 ? "this market" : "the market above"), address: u.market, abi: resolveAbi, functionName: "resolve", args: [], takes: [] }] : []),
      { label: "redeem " + (u.slots.length > 1 ? count(u.slots.length, "outcome") : say(u.amounts[0]) + " " + name(u.slots[0])) + " for " + say(u.expect) + " " + paidIn(path, u.level, money), address: router, abi: seerRouterAbi, functionName: "redeemPositions", args: [path.collateral, u.market, u.slots.map(BigInt), u.amounts], takes: u.tokens.map((t, i) => take(t, u.amounts[i])) },
    ];
  });
}

/** Where a market stands, for whoever leaves it: its own answer, and what the markets above have to do with it. */
export function stateLines({ oracle, notes }: Pick<MarketState, "oracle" | "notes">, path: Path): string[] {
  const above = notes.filter((n) => /^above-|^dead$/.test(n.code)).map((n) => n.text);
  // a market that is settled itself has none of these notes, and "it pays UP 43%" alone would be wrong here
  return [oracle + (asRecorded(path).path.dead !== undefined && !above.length ? " But it depends on an outcome that did not happen, so its tokens are worth nothing." : ""), ...above];
}

/** Another market that the wallet holds something of, and on which of the levels of a path it hangs, at any depth. */
export interface Dependent {
  market: Address;
  name: string;
  levels: ReadonlySet<number>;
  /** of the outcome that it has most of there */
  amount: bigint;
}

/**
 * What else this wallet holds that hangs on this market or on one above it. All markets of the chain are asked where they hang,
 * because the bot's list does not know what somebody bought by hand. Invalid by itself is what stays behind when somebody gets out,
 * because hardly any pool buys it, so that is no position.
 */
export async function dependents(client: PublicClient, chainId: ChainId, path: Path, account: Address): Promise<Dependent[]> {
  const here = path.levels.map((l) => key(l.market)), all = (await allMarkets(client, chainId)).filter((m) => !here.includes(key(m)));
  const under = (await originsOf(client, chainId, all)).filter((o) => o.may !== "never" && o.factory?.kind === "market" && o.parents.some((p) => here.includes(key(p.market))));
  const paths = (await readApart(under.map((o) => o.market), (some) => readPaths(client, chainId, some))).flatMap((p) => (p instanceof Error ? [] : [asRecorded(p).path])).filter((p) => !last(p.levels).payouts && p.dead === undefined);
  // a twin has the same tokens as one of the levels here: that is this position, not another one
  const tokens = new Set(path.levels.flatMap((l) => l.tokens.map(key))), own = paths.map((p) => last(p.levels).tokens.slice(0, -1).filter((t) => !tokens.has(key(t))));
  const { held } = await readWallet(client, chainId, account, own.flat());
  return paths.flatMap((p, i) => {
    const { market, name } = last(p.levels), amount = own[i].reduce((a, t) => (held(t) > a ? held(t) : a), 0n);
    return amount > DUST ? [{ market, name, amount, levels: new Set(p.levels.map((l) => here.indexOf(key(l.market))).filter((x) => x >= 0)) }] : [];
  });
}

/** What is still in the wallet along this path and can pay later, by market, the lowest first. `path` as asRecorded() in market-state.ts gives it. */
export function waiting(path: Path, held: Held): Array<{ level: number; market: Address; text: string }> {
  return path.levels.flatMap((l, level) => {
    if (l.payouts || level >= (path.dead ?? path.levels.length)) return [];
    const has = l.tokens.flatMap((t, slot) => (held(t) > DUST ? [say(held(t)) + " " + outcomeName(l, slot, 40)] : []));
    return has.length ? [{ level, market: l.market, text: (has.length > 4 ? count(has.length, "outcome") : list(has)) + " in " + quoted(l.name, 70) }] : [];
  }).reverse();
}

/** What the wallet holds along this path that can never pay anything: outcomes that lost, and everything that hangs on one of them. */
export function worthless(path: Path, held: Held): string[] {
  return path.levels.flatMap((l, level) => {
    const dead = level >= (path.dead ?? path.levels.length);
    if (!l.payouts && !dead) return [];
    const lost = l.tokens.flatMap((t, slot) => (held(t) > DUST && (dead || !l.payouts![slot]) ? [say(held(t)) + " " + outcomeName(l, slot, 40)] : []));
    return lost.length ? [(lost.length > 4 ? count(lost.length, "outcome") : list(lost)) + " in " + quoted(l.name, 70)] : [];
  }).reverse();
}

/** The words for a way up, a line for each step. */
export const upLines = (path: Path, ups: readonly UpStep[], record: ReadonlySet<number>, money: string): string[] =>
  ups.map((u) => {
    const l = path.levels[u.level], where = " of " + quoted(l.name, 70), into = paidIn(path, u.level, money);
    if (u.kind === "join") return "put " + say(u.amount) + " complete sets" + where + " together again: " + say(u.amount) + " " + into;
    return "cash in " + (u.slots.length > 4 ? count(u.slots.length, "outcome") : list(u.slots.map((s, i) => say(u.amounts[i]) + " " + outcomeName(l, s, 40)))) + where + ": " + say(u.expect) + " " + into + (record.has(u.level) ? ". Its answer is final and nobody has recorded it yet, so that is done first" : "");
  });

/** What is held in another market counts as a position there from this part of the sets on. Less was left behind by a trade, and must not keep all the money of the sets locked in. */
const LEFT_BEHIND = 20n;

/** A person has to confirm at most so many transactions for complete sets that could as well wait. */
export const MOST_CONFIRMATIONS = 12;

export interface JoinRule {
  join: (level: number) => boolean;
  /** what stays as it is, and why */
  notes: string[];
}

/**
 * In which of the levels above the market complete sets are put together again: with --join in all of them, with --no-join in none.
 * Otherwise where nothing else that the wallet holds hangs there, because the next trade there would only have to make them again,
 * and where it brings more than its fee. Putting them together never loses anything else: a complete set pays exactly 1 whatever
 * the answer is, only later. `held`: what the wallet has once the position itself is closed. `others`: what dependents() found,
 * where the caller has asked already.
 */
export async function joinRule(work: Work, path: Path, held: Held, args: Args, others?: readonly Dependent[]): Promise<JoinRule> {
  if (args["no-join"]) return { join: () => false, notes: [] };
  const top = path.levels.length - 2, joins = wayUp(path, held, top, () => true).filter((u) => u.kind === "join");
  if (args.join || !joins.length) return { join: () => true, notes: [] };
  const notes: string[] = [], not = new Set<number>(), stay = (level: number, why: string) => {
    not.add(level);
    notes.push("Complete sets of " + quoted(path.levels[level].name, 70) + " stay as they are: " + why + " To put them together all the same: --join");
  };
  try {
    others ??= await dependents(work.client, work.chainId, path, work.signer.address);
  } catch (e) {
    notes.push("It could not be found out whether the wallet holds other markets that depend on the same ones (" + inShort(e).slice(0, 120) + "). Complete sets are put together all the same: that loses nothing.");
  }
  const fee = await feeOf(work.client, work.chainId, path.collateral);
  for (const u of joins) {
    const outcomes = path.levels[u.level].tokens.length, calls = outcomes + 1, busy = u.kind === "join" && others?.some((d) => d.levels.has(u.level) && d.amount * LEFT_BEHIND > u.amount);
    if (busy) stay(u.level, "the wallet holds another market that depends on it, and trading there would only make them again.");
    else if (work.asksForEach && calls > MOST_CONFIRMATIONS) stay(u.level, "your wallet would ask you " + calls + " times.");
    else if (u.kind === "join" && setsGas(outcomes) * fee > Number(formatUnits(u.amount, 18))) stay(u.level, "the fees would be more than the " + say(u.amount) + " they can bring at most.");
  }
  return { join: (level) => !not.has(level), notes };
}

const told = new Set<string>();
/** What stays as it is, and why: each only once, also when there is another round. `below`: it stands under lines with a heading of their own. */
export function sayNotes(rule: JoinRule, below: boolean): void {
  const fresh = rule.notes.filter((n) => !told.has(n) && told.add(n));
  if (fresh.length && !below) console.log("");
  fresh.forEach((n, i) => console.log((i || below ? "" : "NOTE").padEnd(9) + n));
}

/** Whether a transaction may have happened, and nobody can say so. The words are those of tx.ts, receipt.ts and the browser wallet's page. */
export const mayHaveHappened = (e: unknown): boolean => /receipt could not be verified|is not confirmed after|did not say whether it has sent|signer page (stopped while waiting|was restarted)/.test((e as Error)?.message ?? "");
/** Whether nothing may be tried again: that, or somebody has taken a transaction back, or another program sends from this wallet. */
export const unverified = (e: unknown): boolean => mayHaveHappened(e) || /never happened|Another command has sent|could not be written down/.test((e as Error)?.message ?? "");
/** Another look changes nothing about these: the wallet cannot pay the network, or an older transaction of it does not move. */
const staysSo = (e: unknown): boolean => /for the network fee of "|still waiting, and "|insufficient funds|exceeds the balance of the account/i.test((e as Error)?.message ?? "");
/** the person at the wallet said no */
export const declined = (e: unknown): boolean => /\buser\b.*\b(reject|den[iy]|declin|cancel)|rejected the request|rejected in the wallet|You said no to/i.test((e as Error)?.message ?? "");
/** For whom it did not go through in the end: what has happened all the same. */
function soFar(work: Pick<Work, "sent" | "offered" | "moved">): string {
  const again = " Run the same command again: it goes on with what the wallet holds then.";
  if (work.moved) return count(work.sent, "transaction") + " before that went through, so a part of it is done." + again;
  if (work.offered) return count(work.offered, "transaction") + (work.offered === 1 ? " was" : " were") + " sent, but nothing has moved: only the network fees are gone." + again;
  return "Nothing was sent.";
}

export interface Tries {
  /** how often it did not work so far */
  failed: number;
}

/**
 * Checks steps and sends them. `then` is what comes after them: it is checked with them, but not sent yet. When something does not go
 * through, the wallet is read again and the answer is false: the caller looks at everything anew. The third time that is an error, and
 * the first time where another look changes nothing.
 */
export async function carryOut(work: Work, steps: readonly Step[], o: { then?: readonly Step[]; tries: Tries; tokens: readonly Address[]; dryRun: boolean; fits?: (sim: SequenceResult) => string | undefined }): Promise<boolean> {
  try {
    const sim = await passed(work, [...steps, ...(o.then ?? [])], o.dryRun), no = sim.supported ? o.fits?.(sim) : undefined;
    if (no) throw new Stop("REFUSED  " + no);
    if (!o.dryRun) await work.send(steps);
    return true;
  } catch (e) {
    if (unverified(e)) throw e;
    const no = declined(e), text = inShort(e).replace(/, so nothing was sent\b| Nothing was sent\.$/, ""), why = no && !/You said no/.test(text) ? "You said no in your wallet." : text;
    if (++o.tries.failed > 2 || no || staysSo(e) || (o.dryRun && o.tries.failed > 1)) throw new Stop(why + "\n" + soFar(work));
    console.log("  " + why.replace(/^REFUSED +/, ""));
    console.log("  Looking at the wallet and the market again.");
    await work.lookAgain(o.tokens);
    return false;
  }
}

/**
 * Cashes in everything along a path that has an answer, from the market up, and puts together what is complete above it. For
 * `redeem`, and for `unwind` in a market that is settled. `read` gives the path as the chain has it now. With `rule` the position
 * in the market was just closed, and this is the rest of the way.
 */
export async function cashIn(o: { work: Work; path: Path; read: () => Promise<Path>; args: Args; money: { symbol: string }; rule?: JoinRule }): Promise<void> {
  const { work, args, money } = o, { chainId } = work, dryRun = !!args["dry-run"], lowest = o.path.levels.length - 1, tries: Tries = { failed: 0 };
  let { path, record } = asRecorded(o.path), { rule } = o;
  for (let first = true; ; first = false) {
    // what a market pays that is still open comes later, and until then its owner may want to trade with what is above it
    const over = !!rule || !!path.levels[lowest].payouts || path.dead !== undefined;
    if (over) rule ??= await joinRule(work, path, afterwards(work.held, wayUp(path, work.held, lowest, () => false)), args);
    const ups = wayUp(path, work.held, lowest, (level) => over && level < lowest && rule!.join(level)), steps = upSteps(chainId, path, ups, record, money.symbol);
    if (first) {
      const lines = upLines(path, ups, record, money.symbol), lost = o.rule ? [] : worthless(path, work.held);
      if (lines.length || lost.length) console.log("");
      lines.forEach((l, i) => console.log((i ? "" : o.rule && work.sent ? "THEN" : "PLAN").padEnd(9) + l));
      if (!o.rule && rule) sayNotes(rule, lines.length > 0);
      lost.forEach((l, i) => console.log((i ? "" : "LOST").padEnd(9) + l + ": worth nothing"));
    }
    if (!steps.length) return;
    const root = ups.filter((u) => u.level === 0).reduce((sum, u) => sum + (u.kind === "join" ? u.amount : u.expect), 0n), came = (sim: SequenceResult) => sim.changes[key(path.collateral)] ?? 0n;
    // cashing in what pays nothing succeeds as well, and then the tokens are gone
    const fits = (sim: SequenceResult) => (came(sim) < root ? "This would bring " + say(came(sim)) + " " + money.symbol + " and not " + say(root) + "." : undefined);
    if (await carryOut(work, steps, { tries, tokens: tokensOf(path), dryRun, fits })) return;
    ({ path, record } = asRecorded(await o.read()));
  }
}

/** The last lines of a command: what came back now, and what waits for which market. `sell`: what is left in a market above can be sold, so that is said too. */
export function results(work: Work, read: Path, money: { symbol: string }, verb: string, sell = false): void {
  const { path } = asRecorded(read), { chainId } = work, got = work.change(path.collateral), later = waiting(path, work.held);
  const other = path.levels.slice(1).flatMap((l, i) => (work.change(l.own) > DUST ? [say(work.change(l.own)) + " " + outcomeName(path.levels[i], l.parentSlot!, 40) + " tokens of " + quoted(path.levels[i].name, 70)] : []));
  console.log("");
  console.log(verb + " " + (got > 0n || !other.length ? say(got) + " " + money.symbol : list(other)) + (got > 0n && other.length ? ", and " + list(other) : ""));
  if (!later.length) return;
  later.forEach((l, i) => console.log((i ? "" : "WAITS").padEnd(9) + l.text));
  // from the lowest one it goes all the way up
  console.log("         That pays when its market is settled, if its outcome does. Then: npm run redeem -- " + later[0].market + goOn(chainId, work.signer));
  const above = later.find((l) => l.level < path.levels.length - 1);
  if (sell && above) console.log("         To sell what is left in the market above now, if somebody buys it: npm run unwind -- " + above.market + goOn(chainId, work.signer));
}
