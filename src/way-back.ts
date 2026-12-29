/**
 * The way back: all that a wallet has on one chain and that is in no market, as the coins that a person sent, to the address that
 * they name. wallet.ts shows it first and asks; nothing here is sent without a person at the keyboard.
 *
 * The savings dollar is changed back into its coin in the wallet itself, and a plain transfer sends it from there: what a contract
 * pays straight to the address of an exchange is often not credited. Wrapped ETH and xDAI are unwrapped, because ETH and xDAI is what
 * was sent. What else the bot knows goes as it is. The chain's own coin pays the fees of all that, so it goes last.
 */
import { createWalletClient, custom, formatEther, formatUnits, getAddress, isAddressEqual, keccak256, parseAbi, parseEther, parseUnits, type Address, type Hex, type PrivateKeyAccount, type PublicClient } from "viem";
import { estimateL1Fee } from "viem/op-stack";
import { checkedRpcUrls, eachClient, getPublicClient } from "./clients.js";
import { BRIDGED_FROM, CHAIN_SHORT, CHAINS, NATIVE_SYMBOL, OTHER_DOLLARS, USD_FEEDS, VAULT_MONEY, WRAPPED_NATIVE, type ChainId } from "./config.js";
import { costOf, lastBlock, makeChange, NotChanged, planChange, say, whyNot, type Change } from "./convert.js";
import { withRetry } from "./dex.js";
import { fateOf } from "./fate.js";
import { after, COIN, fairFor, feesFor, feesToGetOut, MOST_LOST_BACK, SAVINGS, toSend, type Coin } from "./fund.js";
import { refused } from "./many.js";
import { estimateFees } from "./market-view.js";
import { savingsRate, tokenInfo, usdPerUnit } from "./money.js";
import { cleanName } from "./names.js";
import { newest, nextNonce } from "./newest.js";
import { waitForReceipt } from "./receipt.js";
import { keepTurn } from "./sending.js";
import { simulateSequence, stopReason, type PlannedCall } from "./simulate.js";
import { offer, sendAndWait, sound, type TxLogger } from "./tx.js";

// That transfer() answers something is left out: Ethereum's USDT answers nothing, and then viem would take each transfer of it for one that fails.
const abi = parseAbi(["function transfer(address to, uint256 amount)", "function withdraw(uint256 amount)"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const larger = (a: bigint, b: bigint) => (a > b ? a : b);
const smaller = (a: bigint, b: bigint) => (a < b ? a : b);
const above = (a: bigint, b: bigint) => (a > b ? a - b : 0n);

/** The chain's own coin, as a coin. */
export const own = (chain: ChainId): Coin => ({ symbol: NATIVE_SYMBOL[chain], decimals: 18 });
/** What nobody misses, and what sending it costs more than it is worth: about a cent. */
const DUST = 0.01;
const ownDust = (chain: ChainId) => (chain === 100 ? parseEther("0.01") : parseEther("0.000005"));

export interface Held extends Coin {
  address: Address;
  held: bigint;
}
/** What one wallet has on one chain, outside of the markets. */
export interface Pot {
  chain: ChainId;
  wallet: Address;
  /** the chain's own coin */
  native: bigint;
  /** the same, wrapped */
  wrapped: bigint;
  savings: bigint;
  /** the coin that a person is told to send, where it is a token */
  coin: bigint;
  /** what is there of every other token that the bot knows: proposals are traded in them, or a person sent the wrong one */
  others: Held[];
}

/** `also`: the tokens of the proposals on the bot's list. `notBefore`: a block in which the wallet is known to have sent something. */
export async function potOf(chain: ChainId, wallet: Address, also: readonly Address[] = [], notBefore = 0n): Promise<Pot> {
  const root = SAVINGS[chain].address, coin = COIN[chain].address, wrapped = WRAPPED_NATIVE[chain]!, main = [root, wrapped, ...(coin ? [coin] : [])];
  const known = Object.keys({ ...USD_FEEDS[chain], ...VAULT_MONEY[chain], ...BRIDGED_FROM[chain], ...OTHER_DOLLARS[chain] }).map((a) => getAddress(a));
  const all = [...main, ...known, ...also].filter((t, i, every) => every.findIndex((x) => isAddressEqual(x, t)) === i);
  const now = await newest(chain, wallet, all, notBefore), client = getPublicClient(chain) as PublicClient;
  const others = all.slice(main.length).filter((t) => now.held(t) > 0n);
  return {
    chain, wallet, native: now.native, wrapped: now.held(wrapped), savings: now.held(root), coin: coin ? now.held(coin) : 0n,
    others: await Promise.all(others.map(async (t) => { const { symbol, decimals } = await tokenInfo(client, t); return { address: t, symbol: OTHER_DOLLARS[chain]?.[t.toLowerCase()] ?? (cleanName(symbol, 20) || "?"), decimals, held: now.held(t) }; })),
  }; // prettier-ignore
}

/** What is in it, coin by coin, without what is worth less than a cent. */
export async function coinsIn({ chain, native, wrapped, savings, coin, others }: Pot): Promise<string[]> {
  const cent = (amount: bigint, t: Coin) => (Number(formatUnits(amount, t.decimals)) >= DUST ? [say(amount, t)] : []), more = (amount: bigint, symbol: string) => (amount >= ownDust(chain) ? [say(amount, { symbol, decimals: 18 })] : []);
  const rest = others.length ? await worthIt(getPublicClient(chain) as PublicClient, chain, others) : [];
  return [...cent(savings, SAVINGS[chain]), ...cent(coin, COIN[chain]), ...rest.map((t) => say(t.held, t)), ...more(wrapped, "W" + NATIVE_SYMBOL[chain].toUpperCase()), ...more(native, NATIVE_SYMBOL[chain])];
}

/** As a person reads it, and never rounded up: this number can be typed, and there is as much. */
const atMost = (amount: bigint, coin: Coin): string => say(parseFloat(say(amount, coin)) > Number(formatUnits(amount, coin.decimals)) ? amount - amount / 200_000n : amount, coin);

export interface Wish {
  /** not known yet while somebody only looks */
  to?: Address;
  /** something of this wallet is still in a market on this chain, or won and not collected, and to get it costs fees */
  keepFees?: boolean;
  /** only so much of the coin that was sent, and nothing else */
  amount?: bigint;
  /** the savings dollar goes as it is */
  asIs?: boolean;
  /** the share that changing it back may lose at most */
  mostLost?: number;
}

export interface Back {
  pot: Pot;
  /** the savings dollar into its coin */
  change?: Change;
  /** why something stays in the wallet, each a sentence */
  stays: string[];
  unwrap: bigint;
  /** of the coin that was sent, where it is a token, once it is changed back */
  coin: bigint;
  others: Held[];
  /** of the chain's own coin: about what is left of it in the end */
  native: bigint;
  /** a contract is at that address, and it takes none of the chain's own coin */
  closed?: true;
  /** of the chain's own coin: what stays for fees */
  kept: bigint;
  /** of the chain's own coin: what the network takes for all of that, about, and in dollars when that is known */
  costs: { amount: bigint; usd?: number };
  /** the wallet cannot pay the fees of all that: what to send it first */
  lacks?: string;
}

/** What would go back, by a simulation of every step. Nothing is sent. Throws a sentence when there is not as much as was asked for. */
export async function planBack(pot: Pot, wish: Wish = {}): Promise<Back> {
  const { chain, wallet } = pot, client = getPublicClient(chain) as PublicClient, coin = COIN[chain], root = SAVINGS[chain], part = wish.amount !== undefined, stays: string[] = [];
  const [price, offered, rate, dollar] = await Promise.all([
    withRetry(() => client.getGasPrice(), "gas price"),
    withRetry(() => estimateFees(client, chain), "fees"),
    pot.savings ? savingsRate(client, chain) : 0n,
    usdPerUnit(client, chain, WRAPPED_NATIVE[chain]!).catch(() => undefined), // only for the person to read
  ]);
  const fees = parseEther(String(feesFor(chain, price))), mostLost = wish.mostLost ?? MOST_LOST_BACK;
  // with a part of it gone, the agent goes on trading with the rest
  let kept = wish.keepFees || part ? fees : 0n;

  // ---- the savings dollar
  let shares = wish.asIs ? 0n : pot.savings;
  const here = coin.address ? pot.coin : above(pot.native, kept);
  if (part && shares) {
    // less than a cent is not changed, so where only that is missing a little more is
    const missing = above(wish.amount!, here), least = parseUnits(String(2 * DUST), coin.decimals);
    shares = missing ? smaller(shares, (fairFor(chain, "in", larger(missing, least), rate) * 1_000_000n) / BigInt(Math.round((1 - mostLost) * 1e6)) + 1n) : 0n;
  }
  let change: Change | undefined;
  if (shares && Number(formatUnits(fairFor(chain, "out", shares, rate), coin.decimals)) >= DUST) {
    try {
      change = await planChange(client, chain, wallet, "out", shares, mostLost);
    } catch (e) {
      if (!(e instanceof NotChanged)) throw e;
      // a pool may have enough for a part of it; where there is nothing at all, or nobody could even look, a part is no easier
      const some = coin.address && chain !== 1 && / has only | none left to give| cannot fill | would take /.test(e.message);
      const later = / Try again in a few minutes\./.test(e.message) ? " Or" : " Try again later, " + (some ? "send back only a part of it (--amount <how much>), " : "") + "or";
      stays.push(e.message + (part ? "" : later + " take the " + root.symbol + " as it is, to a wallet of your own and not to an exchange: add --as-is"));
      kept = larger(kept, fees); // for the next time
    }
  }
  if (part) {
    // Only now it is known what a pool takes for it. A few of the smallest units less are rounding
    const all = here + (change?.brings ?? (stays.length ? fairFor(chain, "out", shares, rate) : 0n));
    if (all < wish.amount! - wish.amount! / 1_000_000n) {
      const some = Number(formatUnits(all, coin.decimals)) >= DUST, stay = coin.address || !pot.native ? "" : " (" + say(smaller(kept, pot.native), coin) + " stays for fees)";
      throw new Error("There " + (some ? "are only " + atMost(all, coin) : "is no " + coin.symbol) + " on " + CHAIN_SHORT[chain] + " to send" + stay + (some ? ", less than " + say(wish.amount!, coin) : "") + ".");
    }
  }
  const coins = coin.address ? pot.coin + (change?.brings ?? 0n) : 0n;
  const back: Back = {
    // when somebody asks for a part of another coin, all the rest stays anyway
    pot, change, stays, kept: part && coin.address ? 0n : kept, native: 0n, costs: { amount: 0n },
    unwrap: !part && pot.wrapped >= ownDust(chain) ? pot.wrapped : 0n,
    coin: part ? (coin.address ? smaller(wish.amount!, coins) : 0n) : Number(formatUnits(coins, coin.decimals)) >= DUST ? coins : 0n,
    others: part ? [] : await worthIt(client, chain, [...(wish.asIs && pot.savings ? [{ ...root, held: pot.savings }] : []), ...pot.others]),
  }; // prettier-ignore

  // ---- all of it, one after the other, against the chain as it is now
  const to = wish.to ?? wallet, sending = (t: Coin, amount: bigint): PlannedCall => ({ label: say(amount, t), address: t.address!, abi, functionName: "transfer", args: [to, amount] });
  // the price in a pool may move a little until this simulation
  const least = pot.coin + (change && coin.address ? after(change.brings, 0.01) : 0n);
  const before: PlannedCall[] = [...(change?.calls ?? []), ...(back.unwrap ? [{ label: "unwrap", address: WRAPPED_NATIVE[chain]!, abi, functionName: "withdraw", args: [back.unwrap] }] : [])];
  const calls = [...before, ...(back.coin ? [sending(coin, smaller(back.coin, least))] : []), ...back.others.map((t) => sending(t, t.held))];
  const sim = calls.length ? await simulateSequence(client, wallet, calls) : undefined, used = calls.map((_, i) => sim?.results[i]?.gasUsed || 120_000n);
  // What cannot go to that address stays, and the rest goes. Nobody can look at all of it together now: then nothing is left out here, because
  // each transfer is checked by itself once more right before it is sent (tx.ts), and a change that nobody could look at is no longer in it.
  if (sim && stopReason(sim)) {
    const fails = (i: number) => sim.results[i]?.ok === false, stay = (i: number, what: string) => fails(i) && !!stays.push(what + " cannot be sent there: " + sim.results[i].error + ".");
    const first = before.length + (back.coin ? 1 : 0);
    back.others = back.others.filter((t, i) => !stay(first + i, say(t.held, t)));
    // without its coin nothing is changed back either. When the change itself fails here, the transfer after it says nothing
    if (back.coin && !before.some((_, i) => fails(i)) && stay(first - 1, say(back.coin, coin))) [back.coin, back.change] = [0n, undefined];
  }

  // ---- the chain's own coin, which pays for it. Before each step a node wants to see all in the wallet that it could cost at most
  let spent = 0n, most = 0n;
  for (const gas of used) [most, spent] = [larger(most, spent + (gas * 130n) / 100n + 100_000n), spent + gas];
  const need = calls.length ? most * sound(chain, offered, most).maxFeePerGas + (chain === 10 || chain === 8453 ? BigInt(calls.length) * 10n ** 10n : 0n) : 0n;
  if (pot.native < need) back.lacks = toSend(chain, 0, [], feesToGetOut(chain, need));
  const itself = 21_000n * sound(chain, offered, 21_000n).maxFeePerGas, brought = coin.address ? 0n : (change?.brings ?? 0n), costs = spent * price + itself, rest = above(pot.native + brought + back.unwrap, costs + kept);
  // the fees of sending a part come out of what stays for fees
  back.native = part ? (coin.address ? 0n : smaller(wish.amount!, smaller(here + brought, above(pot.native + brought, costs)))) : rest > larger(itself, ownDust(chain)) ? rest : 0n;
  // a contract can refuse the chain's own coin. Then that stays, and nothing is made into it for nothing
  if (back.native && wish.to && (await client.estimateGas({ account: wallet, to: wish.to, value: 1n }).then(() => false, refused))) {
    stays.push(NATIVE_SYMBOL[chain] + " cannot be sent there: the contract at that address takes none. Give another address.");
    [back.native, back.unwrap, back.closed] = [0n, 0n, true];
    if (!coin.address) back.change = undefined;
  }
  const taken = spent * price + (back.native ? 21_000n * price : 0n);
  back.costs = { amount: taken, usd: dollar && Number(formatEther(taken)) * dollar.usd };
  return back;
}

/** Whatever is worth more than a cent, or has no price. */
async function worthIt(client: PublicClient, chain: ChainId, tokens: Held[]): Promise<Held[]> {
  const priceOf = async (t: Address) => (OTHER_DOLLARS[chain]?.[t.toLowerCase()] ? 1 : ((await usdPerUnit(client, chain, t).catch(() => undefined))?.usd ?? 1e4));
  const prices = await Promise.all(tokens.map((t) => priceOf(t.address)));
  return tokens.filter((t, i) => Number(formatUnits(t.held, t.decimals)) * prices[i] >= DUST);
}

/** What stays in the wallet for fees. Less than a cent is nothing. */
export function forFees({ pot, kept }: Back): bigint {
  const stays = smaller(kept, pot.native);
  return stays < ownDust(pot.chain) ? 0n : stays;
}

/** What goes back, a line for each coin, the chain's own coin last. And what stays for fees, so that nobody misses it, and what the network takes, where that is a cent or more. */
export function linesOf(back: Back): string[] {
  const { pot, change, coin, others, native, lacks, costs } = back, on = " on " + CHAIN_SHORT[pot.chain], sent = COIN[pot.chain], mine = own(pot.chain);
  const dear = (coin || others.length || native) && !lacks && (costs.usd === undefined ? costs.amount >= ownDust(pot.chain) : costs.usd >= 0.01);
  const how = change && say(change.amount, change.from) + " are changed back into " + sent.symbol + " first, which costs " + costOf(change);
  const left = forFees(back) ? say(forFees(back), mine) : "";
  return [
    ...(coin ? [say(coin, sent) + on + (how ? ": " + how : "")] : []),
    ...others.map((t) => say(t.held, t) + on),
    ...(native ? ["about " + say(native, mine) + on + (!sent.address && how ? ": " + how : "") + (left && ", and " + left + " stays for fees")] : left && !lacks ? [left + on + " stays for fees"] : []),
    ...(dear ? [CHAIN_SHORT[pot.chain] + "'s network fees for that are about " + (costs.usd === undefined ? Number(Number(formatEther(costs.amount)).toPrecision(3)) + " " + mine.symbol : "$" + costs.usd.toFixed(2))] : []),
    ...(lacks ? ["not now: the wallet has " + say(pot.native, mine) + on + ", too little for the fees. Send it " + lacks + ", then type this command again"] : []),
  ];
}

// ---------------------------------------------------------------- sending it

export interface Hands {
  account: PrivateKeyAccount;
  /** in whose records a change is written down */
  agent: string | undefined;
  log?: TxLogger;
  /** A step is done: something is changed back, or has gone to the person. Or it waits: it is sent, and no block has taken it yet. */
  done: (verb: "changed" | "sent" | "waits", what: string, tx: Hex) => void;
  failed: (what: string, why: string) => void;
}
/** The transaction that was sent and that no block has taken yet, by the words of tx.ts and receipt.ts. It can still happen, so nobody must read that it was not sent. */
const onItsWay = (e: unknown): Hex | undefined => /\b(0x[0-9a-f]{64})\b.* (?:is not confirmed after|receipt could not be verified)/s.exec((e as Error).message)?.[1] as Hex | undefined;
/**
 * Sends what planBack() would send now; `shown` is what the person said yes to. The wallet's turn has to be taken before. One step
 * that fails does not stop the others, but then the money for fees stays, because the next try needs it.
 */
export async function bringBack(shown: Back, wish: Wish & { to: Address }, h: Hands): Promise<void> {
  const { chain, wallet } = shown.pot, client = getPublicClient(chain) as PublicClient, coin = COIN[chain], part = wish.amount !== undefined;
  // minutes may have gone by until somebody typed the word, and the agent may have traded. What is still on its way would change it once more
  await nextNonce(chain, wallet, h.agent);
  const pot = await potOf(chain, wallet, shown.pot.others.map((t) => t.address), lastBlock(h.agent, chain, wallet));
  const back = await planBack(pot, { ...wish, mostLost: Math.min(MOST_LOST_BACK, (shown.change?.loss ?? 0) + 0.0005) });
  if (back.lacks) return h.failed("everything on " + CHAIN_SHORT[chain], "the wallet has " + say(pot.native, own(chain)) + ", too little for the fees. Send it " + back.lacks);
  const walletClient = createWalletClient({ account: h.account, chain: CHAINS[chain], transport: custom({ request: client.request as never }) });
  let block = 0n, coins = pot.coin, missed = back.stays.length > 0;
  for (const why of back.stays) h.failed("on " + CHAIN_SHORT[chain], why);
  const step = async (what: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (e) {
      missed = true;
      const tx = onItsWay(e);
      if (tx) h.done("waits", what + " on " + CHAIN_SHORT[chain], tx);
      else h.failed(what + " on " + CHAIN_SHORT[chain], whyNot(e));
    }
  };
  const send = (t: Coin, amount: bigint) =>
    step(say(amount, t), async () => {
      const { hash, receipt } = await sendAndWait(walletClient, client, chain, { address: t.address!, abi, functionName: "transfer", args: [wish.to, amount] }, "send " + say(amount, t), h.log, true);
      block = receipt.blockNumber;
      h.done("sent", say(amount, t) + " on " + CHAIN_SHORT[chain], hash);
    });

  const { change } = back;
  if (change)
    await step(say(change.amount, change.from), async () => {
      const done = await makeChange(client, change, { walletClient, agent: h.agent, why: "to send back", log: h.log });
      [block, coins] = [done.block, coins + done.got];
      h.done("changed", say(change.amount, change.from) + " into " + say(done.got, change.to) + " on " + CHAIN_SHORT[chain], done.tx);
    });
  if (back.unwrap)
    await step(say(back.unwrap, { ...own(chain), symbol: "wrapped " + own(chain).symbol }), async () => {
      block = (await sendAndWait(walletClient, client, chain, { address: WRAPPED_NATIVE[chain]!, abi, functionName: "withdraw", args: [back.unwrap] }, "unwrap " + say(back.unwrap, own(chain)), h.log)).receipt.blockNumber;
    });
  if (coin.address) {
    const amount = part ? smaller(wish.amount!, coins) : coins;
    if (back.coin && Number(formatUnits(amount, coin.decimals)) >= DUST) await send(coin, amount);
  }
  for (const t of back.others) await send(t, t.held);

  if ((part && coin.address) || back.closed) return;
  const fees = missed ? parseEther(String(feesFor(chain, await client.getGasPrice().catch(() => 0n)))) : 0n;
  await step(own(chain).symbol, async () => {
    const done = await sendCoin(chain, h.account, wish.to, { keep: larger(back.kept, fees), exactly: part ? back.native : undefined, notBefore: block, agent: h.agent });
    if (done) h.done(done.waits ? "waits" : "sent", say(done.amount, own(chain)) + " on " + CHAIN_SHORT[chain], done.hash);
  });
}

/** Whether some endpoint has this transaction in a block. */
async function inBlock(chain: ChainId, hash: Hex): Promise<boolean> {
  for (let looks = 1; ; looks++, await sleep(2_000)) {
    const has = await Promise.all(eachClient(chain, undefined, "read").map(({ client }) => client.getTransactionReceipt({ hash }).then(() => true, () => false)));
    if (has.includes(true) || looks === 3) return has.includes(true);
  }
}

/**
 * Whether it is in a block by the word of more than one endpoint, or of one that no other contradicts. After the last transfer the wallet is
 * given up for empty, so one that is wrong must not say it alone. The others may be a block or two behind it: they get a quarter of a minute.
 */
async function surely(chain: ChainId, wallet: Address, to: Address, nonce: number, hash: Hex): Promise<boolean> {
  for (let looks = 1; ; looks++, await sleep(3_000)) {
    const fate = await fateOf(chain, wallet, { nonce, hashes: [hash], to, does: "0x" });
    if (fate.is === "mined" && (fate.shown! > 1 || !fate.denied)) return true;
    if (looks === 6) return false;
  }
}

/** Sends the chain's own coin: `exactly` so much, or all of it but `keep` and what this very transfer costs. Undefined when that leaves nothing worth its fee. `waits`: it is sent, and no block has taken it yet. */
export async function sendCoin(chain: ChainId, account: PrivateKeyAccount, to: Address, o: { keep?: bigint; exactly?: bigint; notBefore?: bigint; agent?: string } = {}): Promise<{ hash: Hex; amount: bigint; waits: boolean } | undefined> {
  const client = getPublicClient(chain) as PublicClient, wallet = account.address;
  // An endpoint that is a block behind knows less money than there is, or more, and refuses. A few seconds later it knows better.
  for (let tries = 1; ; tries++, await sleep(5_000)) {
    const [{ native }, offered, nonce] = await Promise.all([newest(chain, wallet, [], o.notBefore), withRetry(() => estimateFees(client, chain), "fees"), nextNonce(chain, wallet, o.agent)]);
    if (!native) return undefined;
    // more than 21000 where the receiver is a contract, and then not always the same
    const asked = await withRetry(() => client.estimateGas({ account: wallet, to, value: 1n }), "estimating the transfer"), gas = asked > 21_000n ? (asked * 130n) / 100n : asked;
    // on Gnosis the coin that pays for it is all the money there is, so one endpoint alone must not say what it costs
    const fees = sound(chain, offered, gas);
    // Optimism and Base take a second fee, for writing it down on Ethereum, which moves with that chain's own price
    const asks = { account: wallet, to, value: native, chain: CHAINS[chain] };
    const second = chain === 10 || chain === 8453 ? (await withRetry(() => estimateL1Fee(client as never, asks as never), "the network's fees")) * 2n : 0n;
    const costs = gas * fees.maxFeePerGas + second, rest = above(native, costs + (o.keep ?? 0n)), amount = o.exactly ?? rest;
    if (o.exactly !== undefined && o.exactly > above(native, costs)) throw new Error("only " + say(above(native, costs), own(chain)) + " can be sent.");
    if (!amount || (o.exactly === undefined && rest < larger(costs, ownDust(chain)))) return undefined;
    keepTurn(); // as before every other step: a trade that has the wallet by now needs what this would take from under it
    const serializedTransaction = await account.signTransaction({ chainId: Number(chain), type: "eip1559", to, value: amount, gas, nonce, ...fees });
    // to every endpoint, as tx.ts does: one of them alone may keep it to itself, and the same signed transfer cannot be done twice
    const a = await offer(chain, await checkedRpcUrls(chain), serializedTransaction), hash = keccak256(serializedTransaction);
    // When all of them say that its number is used up, it is by another transaction, or by this very one: the line was cut before their first
    // answers came. What has gone must not go again
    if (a.took || (a.unsure && (!a.refused.every((r) => /nonce too low|OldNonce/i.test(r)) || (await inBlock(chain, hash))))) {
      const waits = await waitForReceipt(client, getPublicClient(chain, undefined, "logs"), chain, hash, () => {}).then(async () => !(await surely(chain, wallet, to, nonce, hash)), (e: unknown) => {
        if (onItsWay(e)) return true;
        throw e;
      });
      return { hash, amount, waits };
    }
    if (tries === 3) throw new Error("no endpoint took the transfer of " + formatEther(amount) + " " + own(chain).symbol + ": " + a.refused.join("; "));
  }
}
