/**
 * The agents' wallets. In budget mode each agent trades from a small one of its own; `npm start` makes them.
 *
 *   npm run wallet                              what is in each, on every chain, and what to send it
 *        --other-folders                        in the wallets that another folder of the bot made on this PC, also when it is gone. It
 *                                               goes with withdraw and export, too
 *   npm run wallet -- withdraw                  send everything that is in no market back to you, as the coins that you sent
 *        --to <address>                         where to; without it you are asked
 *        --dry-run                              only show what would be sent, and what that costs
 *        --agent opus, --chain 100              only from this agent, only on this chain
 *        --amount <x>                           only so much of the coin that you sent, from one wallet
 *        --all                                  also the money for fees where something is still in a market, or not collected yet
 *        --as-is                                sDAI and sUSDS as they are, not changed back
 *        --from-words                           from the wallets of the bot in the cloud: you are asked for their 12 words,
 *                                               which are not shown and kept nowhere
 *   npm run wallet -- export [--agent opus]     show the keys, to keep a copy or to open a wallet in your browser
 *   npm run wallet -- new --for-cloud           make the wallets for the cloud and show their 12 words once (CLOUD.md)
 *
 * withdraw, export and new --for-cloud have you type a word at the keyboard first. An unattended run (the scheduler, an AI
 * agent's shell) has no keyboard, so it cannot empty a wallet or read its key through them.
 */
import { AGENT, ownerOnly } from "./env.js";
import path from "node:path";
import { getAddress, isAddressEqual, parseAbi, parseUnits, type Address, type Hex, type PrivateKeyAccount, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { holdingOn } from "./agent-news.js";
import { byBudgetMode, moreWallets, noKey, walletAddress, walletOf, walletsElsewhere } from "./agent-wallets.js";
import { AGENTS, enabledAgents } from "./agents.js";
import { askFor, finish, KEYBOARD, typed } from "./ask.js";
import { canSignFor, loadBotKey } from "./botkey.js";
import { getPublicClient } from "./clients.js";
import { accountsOf, newWords, readWords } from "./cloud-wallets.js";
import { CHAIN_SHORT, CHAINS, FUTARCHY, NATIVE_SYMBOL, parseChainId, WRAPPED_NATIVE, type ChainId } from "./config.js";
import { withRetry } from "./dex.js";
import { isSetUp, NOT_SET_UP } from "./envfile.js";
import { readOrEnd } from "./estimate.js";
import { COIN, SAVINGS } from "./fund.js";
import { recordsAreOnGitHub } from "./limits.js";
import { holdLock } from "./lock.js";
import { readApart } from "./many.js";
import { lookAt, marketLink } from "./market-ref.js";
import { quotedApart } from "./names.js";
import { readPath, readStandings } from "./path.js";
import { recordsOf } from "./paths.js";
import { readProposals } from "./proposal.js";
import { forEach, hangingOn, heldIn, hurry, marketInfo, moneyFor, proposalInfo, savingsWords } from "./purse.js";
import { SENDING_MS } from "./queue-file.js";
import { toCollect } from "./redeem-sweep.js";
import { scopeFor, type ScopeEntry } from "./scope.js";
import { holdingsOf } from "./seer-api.js";
import { takeTurn } from "./sending.js";
import { botMode } from "./settings.js";
import { bringBack, coinsIn, forFees, linesOf, planBack, potOf, type Back, type Pot } from "./way-back.js";
import { count, list, OFFLINE, row } from "./words.js";

const abi = parseAbi(["function totalSupply() view returns (uint256)", "function allMarkets() view returns (address[])"]);
const args = readOrEnd({ flags: ["dry-run", "all", "as-is", "from-words", "other-folders", "for-cloud"], values: ["to", "amount"] });
const cmd = String(args._[0] ?? "status");

interface Own {
  /** undefined for the wallet of this folder from the time when it was one bot */
  id?: string;
  name: string;
  wallet: Address;
  /** the person's own, which approve mode trades for */
  yours?: true;
  /** of a wallet of the cloud, whose words somebody has typed: it is in this program only, and the bot here cannot sell or collect with it */
  key?: Hex;
  /** another folder of the bot made it: its key is on this PC, and nobody here trades from it */
  away?: true;
}
const AWAY = !!args["other-folders"];
/** The wallets that this command is about instead of this folder's: the cloud's, once their words are typed, or those of another folder. */
let instead: Own[] | undefined = AWAY ? walletsElsewhere().map((wallet, i) => ({ name: "Other " + (i + 1), wallet, away: true })) : undefined;
const CLOUDS = "For the wallets of the bot in the cloud: npm run wallet -- withdraw --from-words";
const NONE_AWAY = "No other folder of the bot has a wallet on this PC.";

/** The agents whose file cannot be read, once that was said. The money of the others can be seen and sent all the same. */
const leftOut = new Set<string>();

/** Every wallet an agent has, also one that is switched off or that approve mode does not use: what is in it is still the person's. */
function own(): Own[] {
  if (instead) return instead;
  const all: Own[] = AGENTS.filter((a) => !AGENT || a.id === AGENT).flatMap(({ id, name }) => {
    try {
      const wallet = walletOf(id);
      return wallet ? [{ id, name, wallet }] : [];
    } catch (e) {
      if (!leftOut.has(id)) console.log(name + " is left out: " + (e as Error).message);
      leftOut.add(id);
      return [];
    }
  });
  const before = process.env.LIQUIDITY_WALLET;
  if (!AGENT && canSignFor(before) && !all.some((o) => isAddressEqual(o.wallet, getAddress(before!)))) all.push({ name: "This bot", wallet: getAddress(before!) });
  return all;
}

/** Whether anything can be sent from it here. */
const usable = (o: Own) => !!o.key || !noKey(o.wallet);
/** The wallets that anything can be sent from here. One that has to stay out is named, because its money stays too. */
function withKeys(): Own[] {
  const all = own();
  for (const o of all) if (!usable(o)) console.log(o.name + " is left out: " + noKey(o.wallet) + ".");
  return all.filter(usable);
}

/** Long enough for our own sentences, which end with what to do; what a node says can go on for pages. */
const firstLine = (e: unknown) => (e as Error).message.split("\n")[0].slice(0, 400);

/** Why the list of the bot's markets cannot be read. It is only needed to name what is still in a market, so that is said once, and the money can be seen and sent all the same. */
let noList: string | undefined;
function marketsOn(chain: ChainId): ScopeEntry[] {
  try {
    return scopeFor(chain);
  } catch (e) {
    noList = firstLine(e);
    return [];
  }
}

/** Asks every chain, or the one of --chain. One that does not answer is named, and the others go on. */
async function everywhere<T>(ask: (chain: ChainId) => Promise<T[]>): Promise<{ all: T[]; unread: string[] }> {
  const chains = args.chain === undefined ? (Object.keys(CHAINS).map(Number) as ChainId[]) : [parseChainId(args.chain as string)];
  const unread: string[] = [];
  const all = await Promise.all(
    chains.map((c) =>
      ask(c).catch((e: unknown): T[] => {
        unread.push(CHAIN_SHORT[c] + " could not be read now (" + firstLine(e) + "). Try again in a few minutes.");
        return [];
      }),
    ),
  );
  return { all: all.flat(), unread: unread.length > 1 && unread.length === chains.length ? [OFFLINE + " Try again when it is online."] : unread };
}

/** What is in a wallet on a chain and what to send it, as every summary of the bot says it, and what the bot leaves alone. */
async function told(chain: ChainId, o: Own, asks: boolean): Promise<string> {
  if (o.away || (!o.yours && botMode() === "approve")) {
    // nobody here trades from it, and nobody looks after what it holds: what is still in a market is said here or nowhere
    const [{ pot, markets, won, apart, sure }] = await holdings(chain, [o]), known = sure && won !== undefined;
    const has = [...(await coinsIn(pot)), ...(markets.length ? ["something in " + count(markets.length, "market")] : []), ...(won || apart.length ? ["something that it has won and that is not collected yet"] : [])];
    if (known && !has.length) return "";
    return CHAIN_SHORT[chain] + ": " + (list(has) || "no coins") + (known ? "" : ". Whether it still holds something in " + (markets.length ? "another" : "a") + " market could not be looked up now");
  }
  const listed = marketsOn(chain), on = CHAIN_SHORT[chain];
  // what else a person has in their own wallet is none of the bot's business
  const idle = o.yours ? [] : await ofNoUse(chain, o.wallet, listed);
  if (!listed.length) return idle.length ? on + ": " + list(idle) + (noList ? "" : ". The bot has no market on " + on + " and does not use what is there: withdraw sends it back to you") : "";
  const { has, needs, trouble } = await holdingOn(chain, o.wallet, o.id), send = asks ? needs : undefined;
  if (!has.length && !idle.length && !send) return "";
  // the trouble comes last, because it can end with a command
  return on + ": " + [list(has) || "nothing " + (idle.length ? "to trade with" : "in the wallet") + " yet", send, idle.length && "The bot does not trade with the " + list(idle) + " in it: withdraw sends " + (idle.length > 1 ? "them" : "it") + " back to you", trouble].filter(Boolean).join(". ");
}
/** What somebody has sent to an agent's wallet and the bot has no use for: another coin than it asks for, or any coin on a network where it has no market. */
async function ofNoUse(chain: ChainId, wallet: Address, listed: readonly ScopeEntry[]): Promise<string[]> {
  const pot = await potOf(chain, wallet);
  if (!listed.length) return coinsIn(pot);
  const traded = await moneyFor(chain, listed), is = (t: Address) => traded.some((m) => isAddressEqual(m.address, t)), root = is(SAVINGS[chain].address);
  return coinsIn({ ...pot, native: 0n, savings: root ? 0n : pot.savings, coin: root && botMode() === "budget" ? 0n : pot.coin, wrapped: is(WRAPPED_NATIVE[chain]!) ? 0n : pot.wrapped, others: pot.others.filter((t) => !is(t.address)) });
}

async function status(): Promise<number> {
  const wallets = own();
  const approve = botMode() === "approve" && !AWAY, more = AWAY ? undefined : moreWallets();
  if (approve) {
    const yours = process.env.LIQUIDITY_WALLET;
    if (yours) wallets.unshift({ name: "Yours", wallet: walletAddress(yours), yours: true });
    console.log("Approve mode: the trades are for your own wallet, and nothing is sent from it without your yes.");
  }
  if (!wallets.length) {
    console.log(AWAY ? NONE_AWAY : approve ? "It is not set which wallet that is. To set it: npm run setup" : (AGENT ? "This agent has" : "The agents have") + " no wallet yet. To make one for each: npm start");
    if (more) console.log("\n" + more);
    return 0;
  }
  // a wallet that nobody trades from now, or that nothing can be sent from, is not one to send money to
  const on = new Set<string>(enabledAgents().map((a) => a.id));
  const works = (o: Own) => !o.away && (approve ? !!o.yours : usable(o) && (!o.id || on.has(o.id)));
  const { all, unread } = await everywhere((chain) => forEach(wallets, async (o) => ({ o, line: await told(chain, o, works(o)) })));
  for (const o of wallets) {
    const lines = all.filter((x) => x.o === o && x.line).map((x) => x.line);
    console.log("");
    console.log(row(o.name, o.wallet + (o.yours ? "" : usable(o) ? "   its key is encrypted on this PC" : canSignFor(o.wallet) ? "   its key does NOT open on this PC, so nothing can be sent from it" : "   its key is NOT on this PC, so nothing can be sent from it"), ...(lines.length ? lines : ["nothing in it" + (unread.length ? " where it could be read" : "")])));
  }
  if (unread.length || noList) console.log("\n" + [...unread, noList].filter(Boolean).join("\n"));
  const said = all.map((x) => x.line).join("\n"), savings = savingsWords(said, AWAY || botMode() === "budget");
  if (savings) console.log("\n" + savings);
  // What is sent over a network that the bot does not know is the most frequent slip, and nobody else tells them that it is not lost. A coin that is in none of the bot's lists is not shown either
  if (!approve && / it needs /.test(said)) console.log("\nYou have sent it, and it is not shown here? It can take some minutes. If it is a coin that the bot does not know, or went over another network than Ethereum, Optimism, Gnosis or Base, it is not lost: open the wallet with its key in Rabby or MetaMask (npm run wallet -- export), choose the network there, and send it on.");
  if (more) console.log("\n" + more);
  const those = AWAY ? " --other-folders" : "";
  if (wallets.some(usable)) console.log("\nMoney back to you: npm run wallet -- withdraw" + those + "      A copy of the keys: npm run wallet -- export" + those);
  return 0;
}

// ---------------------------------------------------------------- money back

interface Holding {
  own: Own;
  chain: ChainId;
  pot: Pot;
  /** markets it holds something in that has not paid out yet, and what each is called here */
  markets: Array<Pick<ScopeEntry, "address" | "kind"> & { called: string }>;
  /** these are all of them: everything could be looked up */
  sure: boolean;
  /** it has won something that nobody has collected yet; undefined when that could not be looked up */
  won?: boolean;
  /** Proposals in which it has won something and that are not on the list. What collects everything (queue redeem) may not know of them: the index does not name those with more than two answers. */
  apart: Address[];
}

/** The outcome tokens of a market; `whole`: and those of every market above it, which a position in it is made of. */
async function tokensIn(e: ScopeEntry, whole: boolean): Promise<Address[]> {
  if (e.kind === "futarchy") return (await proposalInfo(e.chain, e.address)).levels.slice(whole ? 0 : -1).flatMap((l) => [...l.assetTokens, ...l.moneyTokens]);
  const m = await marketInfo(e.chain, e.address);
  return whole && BigInt(m.parentMarket.id) ? (await readPath(getPublicClient(e.chain) as PublicClient, e.chain, e.address)).levels.flatMap((l) => l.tokens) : [...m.wrappedTokens];
}
/** Which proposals these tokens are of. The index does not say it of those with more than two answers, and there are few of them. `all`: each token that somebody would miss has one. */
async function proposalsWith(chain: ChainId, tokens: ReadonlyArray<{ token: Address; amount: bigint }>): Promise<{ found: Address[]; all: boolean }> {
  const factory = FUTARCHY[chain]?.categorical?.factory, client = getPublicClient(chain) as PublicClient;
  const every = tokens.length && factory ? await withRetry(() => client.readContract({ address: factory, abi, functionName: "allMarkets" }), "the list of the proposals") : [];
  const read = await readApart(every, async (some) => readProposals(client, chain, await readStandings(client, chain, some)));
  const of = tokens.map(({ token }) => every.find((_, i) => { const p = read[i]; return !(p instanceof Error) && [...p.assetTokens, ...p.moneyTokens].some((t) => isAddressEqual(t, token)); })); // prettier-ignore
  return { found: of.filter((p) => p !== undefined), all: tokens.every(({ amount }, i) => of[i] || amount < 10n ** 16n) };
}
/**
 * In which markets a wallet holds something that has not paid out yet: those on the list, and those that Seer's public index knows of besides.
 * A trade can be typed for a market that is not on it, a conditional market pays out in tokens of the one above it, and somebody types the
 * words of the cloud in a folder with another list or none. The money for the fees must not go before all of that is out. A market that is
 * not on the list has no name here, because anybody can send a wallet tokens of one that is called what they like; one that a market on
 * the list hangs on has its name, because a sale there leaves something in it.
 */
async function positions(chain: ChainId, wallet: Address, listed: ScopeEntry[], pot: Pot): Promise<Pick<Holding, "markets" | "sure"> & { nameless: Address[] }> {
  // one that says nothing now takes no other with it
  const among = async (entries: ScopeEntry[]) => {
    const read = await readApart(entries, async (some) => heldIn(wallet, some).then((held) => some.map((e) => held.includes(e)))).catch(() => entries.map(() => new Error()));
    return { held: entries.filter((_, i) => read[i] === true), sure: !read.some((r) => r instanceof Error) };
  };
  const here = await among(listed);
  const others = async (): Promise<{ entries: ScopeEntry[]; nameless: Address[]; all: boolean }> => {
    // Two markets with the same question share their tokens, and the index names one of them. A position in a market below another one has tokens
    // of that one, too, and they go when it is sold. So what is told already is known by its tokens. A coin that goes home by itself is of no market
    const told = new Set([...pot.others.map((t) => t.address), ...(await forEach(listed, (e) => tokensIn(e, here.held.includes(e)).catch(() => []))).flat()].map((t) => t.toLowerCase()));
    const rows = (await holdingsOf(chain, wallet)).holdings.filter((h) => !told.has(h.token.toLowerCase())), more = await proposalsWith(chain, rows.filter((h) => !h.market));
    const found = [...new Set([...rows.flatMap((h) => h.market ?? []), ...more.found].map((a) => getAddress(a)))].filter((a) => !listed.some((e) => isAddressEqual(e.address, a)));
    const proposal = await forEach(found, async (a) => (await lookAt(getPublicClient(chain) as PublicClient, a)).is === "futarchy");
    return { entries: found.map((address, i) => ({ ref: address, chain, address, kind: proposal[i] ? "futarchy" : "market", site: "app", name: "", active: false, addedAt: "" })), nameless: found.filter((a) => more.found.some((p) => isAddressEqual(a, p))), all: more.all };
  };
  const known = await others().catch(() => undefined), more = await among(known?.entries ?? []), held = [...here.held, ...more.held];
  const names = await forEach(held, async (e) => (listed.includes(e) ? e.name || "a market" : e.kind === "market" && (await hangingOn(chain, e.address, listed).catch(() => undefined)) ? (await marketInfo(chain, e.address)).marketName : ""));
  const called = quotedApart(names, 60);
  return {
    markets: held.map((e, i) => ({ ...e, called: names[i] ? called[i] : "a market that is not on this folder's list" })),
    sure: here.sure && !!known?.all && more.sure,
    nameless: known?.nameless ?? [],
  };
}
async function holdings(chain: ChainId, wallets: Own[]): Promise<Holding[]> {
  const client = getPublicClient(chain) as PublicClient, listed = marketsOn(chain);
  // the coins that most proposals are traded in are looked for anyway, so one that says nothing now keeps nobody from the money (positions() says that it is not known)
  const traded = (await forEach(listed.filter((e) => e.kind === "futarchy"), (e) => moneyFor(chain, [e]).catch(() => []))).flat().map((m) => m.address);
  return Promise.all(
    wallets.map(async (o) => {
      const [pot, sent] = await Promise.all([potOf(chain, o.wallet, traded), withRetry(() => client.getTransactionCount({ address: o.wallet }), "getTransactionCount")]);
      if (!sent) return { own: o, chain, pot, markets: [], sure: true, won: false, apart: [] };
      // whatever is not known about the markets, the money that is in none of them can go back
      const [held, first] = await Promise.all([positions(chain, o.wallet, listed, pot), toCollect(client, chain, o.wallet)]);
      // what a proposal pays that the index does not name is asked for by its address
      const { found, missed } = held.nameless.length ? await toCollect(client, chain, o.wallet, held.nameless) : first;
      const won = found.filter((f) => !f.speck), apart = won.filter((f) => f.futarchy && !listed.some((e) => isAddressEqual(e.address, f.market))).map((f) => f.market);
      return {
        own: o, chain, pot, apart, sure: held.sure, won: won.length > apart.length || (missed.some((m) => m.later) ? undefined : false),
        // while nobody has recorded its answer a market is open by its contract, and what has won in it is collected and not sold
        markets: held.markets.filter((m) => !found.some((f) => isAddressEqual(f.market, m.address))),
      }; // prettier-ignore
    }),
  );
}

/** What is not in the wallet but in a market, and the command that gets it out of there. */
function stillIn({ own: o, chain, markets, sure, won, apart }: Holding): string[] {
  const on = " on " + CHAIN_SHORT[chain], who = " --chain " + chain + (o.id ? " --agent " + o.id : ""), MOST = 10;
  const unknown = [
    ...(sure ? [] : ["Whether " + o.name + " still holds something in " + (markets.length ? "another" : "a") + " market" + on + " could not be looked up now." + (o.key ? " The page of the last run on GitHub says it." : "")]),
    ...(won === undefined ? ["Whether " + o.name + " has won something" + on + " that is not collected yet could not be looked up now."] : []),
  ];
  if (o.key || o.away) {
    const app = o.key ? "with the same 12 words in a wallet app" : "with its key in a wallet app (npm run wallet -- export --other-folders)";
    return [
      ...(markets.length ? [o.name + " still holds something in " + count(markets.length, "market") + on + ". What that pays is known when the market is over. To sell it now, open the market " + app + ":"] : []),
      ...markets.map((m) => "  " + m.called + "   " + marketLink(chain, m.address, m.kind)),
      ...(won || apart.length ? [o.name + " has won something" + on + " that is not collected yet. The bot in " + (o.key ? "the cloud" : "its own folder") + " collects it in its next run. Or do it on Seer, " + app + "."] : []),
      ...unknown,
    ];
  }
  return [
    ...(markets.length ? [o.name + " still holds something in " + count(markets.length, "market") + on + ". What that pays is known when the market is over. To sell it now, if anybody buys it, do this before you withdraw, because selling can need some of that money:"] : []),
    ...markets.slice(0, MOST).map((m) => "  " + m.called + "   npm run unwind -- " + m.address + who + " --expect-account " + o.wallet + " --yes"),
    ...(markets.length > MOST ? ["  All of them: npm run portfolio --" + who] : []),
    ...(won ? [o.name + " has won something" + on + " that is not collected yet. To collect it: npm run queue -- redeem --yes" + who] : []),
    ...apart.map((p) => o.name + " has won something" + on + " in a market that is not on this folder's list. To collect it: npm run redeem -- " + p + who + " --expect-account " + o.wallet + " --yes"),
    ...unknown,
  ];
}

/** Where the money goes: an address of the person. */
function destination(text: string): Address {
  const to = walletAddress(text);
  if (own().some((o) => isAddressEqual(o.wallet, to))) throw new Error("That is the wallet of an agent. Give the address of your own wallet.");
  const token = (Object.keys(CHAINS).map(Number) as ChainId[]).flatMap((c) => [SAVINGS[c], COIN[c]]).find((t) => t.address && isAddressEqual(t.address, to));
  if (token) throw new Error("That is the address of " + token.symbol + " itself and not of a wallet. What is sent there is lost.");
  if (BigInt(to) < 65_536n) throw new Error("Nobody has the wallet " + to + ". What is sent there is lost.");
  return to;
}
/** A token says how much of it there is. A wallet that is a contract, such as a Safe, and the address that an exchange gives somebody do not. */
const isToken = (chain: ChainId, a: Address): Promise<boolean> => (getPublicClient(chain) as PublicClient).readContract({ address: a, abi, functionName: "totalSupply" }).then(() => true, () => false);
/**
 * Says when the address is a contract. An error when it is one on some of these chains only: money sent to it on the others could be lost.
 * And when it is a coin's own address, which people copy instead of theirs.
 * The chains on which nothing is sent are asked, too: a Safe on Ethereum, or the address that an exchange gave somebody for Ethereum, is
 * often nobody's on Gnosis.
 */
async function checkCode(to: Address, used: ChainId[]): Promise<void> {
  const others = (Object.keys(CHAINS).map(Number) as ChainId[]).filter((c) => !used.includes(c));
  // 0xef0100: an ordinary wallet with extra abilities (EIP-7702), the same on every chain
  const isContract = async (c: ChainId) => !/^0x($|ef0100)/.test((await withRetry(() => (getPublicClient(c) as PublicClient).getCode({ address: to }), "getCode")) ?? "0x");
  const [here, there] = await Promise.all([
    Promise.all(used.map(isContract)),
    // without their answer only a warning is missing, so nobody waits long for it
    Promise.all(others.map((c) => Promise.race([isContract(c).catch(() => false), new Promise<boolean>((r) => setTimeout(r, 8_000, false))]))),
  ]);
  const contracts = [...used.filter((_, i) => here[i]), ...others.filter((_, i) => there[i])];
  if ((await Promise.all(contracts.map((c) => isToken(c, to)))).includes(true)) throw new Error("That is the address of a token itself and not of a wallet. What is sent there is lost.");
  const names = (chains: ChainId[], which: boolean[], is: boolean) => list(chains.filter((_, i) => which[i] === is).map((c) => CHAIN_SHORT[c]));
  if (here.includes(true) && here.includes(false)) throw new Error(to + " is a wallet made of a contract on " + names(used, here, true) + ", but not on " + names(used, here, false) + ", where money sent to it could be lost. Withdraw on one chain at a time, with --chain, to an address that is yours there.");
  const where = names(used, here, false);
  if (here[0]) console.log("That address is not an ordinary wallet but a program on the network, a contract. Go on only if it is yours, a Safe for example.");
  else if (there.includes(true)) console.log("Careful: that address is a contract on " + names(others, there, true) + ", like those of exchanges and of a Safe, but not on " + where + ". On " + where + " it may belong to nobody, and what is sent to it is lost then. Go on only if you know that it is yours on " + where + ", too.");
}

/** Asks for the words of the wallets in the cloud. They are never an option of the command: every program on a PC can read those, and a terminal keeps them. */
async function fromWords(): Promise<Own[] | undefined> {
  if (!KEYBOARD) throw new Error("The 12 words of the wallets in the cloud are typed by a person at the keyboard, in a terminal.");
  console.log("Stop the bot in the cloud first: on GitHub, Actions > Seer bot > ... > Disable workflow. Otherwise it goes on trading with what it still finds.");
  const read = (text: string): Own[] => {
    try {
      return accountsOf(readWords(text)).filter(({ agent }) => !AGENT || agent.id === AGENT).map(({ agent, address, key }) => ({ id: agent.id, name: agent.name, wallet: address, key }));
    } catch (e) {
      // the name of the secret says nothing to somebody who types
      throw new Error((e as Error).message.replaceAll("BOT_WALLETS", "what you typed").replace(/^./, (c) => c.toUpperCase()));
    }
  };
  return askFor("The 12 words of the wallets in the cloud, on one line. Nothing is shown while you type or paste them, and they are kept nowhere", "", read, true);
}

async function withdraw(): Promise<number> {
  if (args["from-words"]) {
    if (!(instead = await fromWords())) return 2;
    recordsAreOnGitHub();
  }
  const wallets = withKeys();
  if (AWAY && !wallets.length) {
    console.error(instead?.length ? "Nothing can be sent from them here." : NONE_AWAY);
    return 2;
  }
  if (AWAY) console.log("If the bot in the other folder still runs, stop it there first: npm stop. Otherwise it goes on trading with what it still finds.");
  if (!wallets.length) {
    console.error((AGENT ? "This agent has" : "The agents have") + " no wallet whose key opens on this PC, so nothing can be sent." + (botMode() === "approve" ? " In approve mode the money is in your own wallet all the time." : "") + " " + CLOUDS);
    return 2;
  }
  const given = args.amount === undefined ? undefined : String(args.amount);
  if (given !== undefined && !(/^\d+(\.\d+)?$/.test(given) && Number(given) > 0)) throw new Error("--amount needs a number, such as 5 or 2.5.");
  if (given !== undefined && AWAY) throw new Error("With --other-folders all of it is sent: leave --amount out.");
  let to = args.to === undefined ? undefined : destination(String(args.to));
  if (!to && !KEYBOARD && !args["dry-run"]) throw new Error("Say where the money goes: npm run wallet -- withdraw --to <your address>");

  // ---------------------------------------------------------------- what there is
  const { all, unread } = await everywhere((chain) => holdings(chain, wallets));
  let from = all;
  if (given !== undefined) {
    // on Gnosis the coin pays the fees, too, so a little of it is in every wallet that has traded there
    from = all.filter(({ pot, chain }) => pot.savings || pot.coin || (!COIN[chain].address && pot.native));
    if (from.length > 1) throw new Error("--amount is for one wallet. Say which one, and on which chain: --agent opus --chain 100");
  }
  const wish = (h: Holding) => ({ to, keepFees: (h.markets.length > 0 || h.apart.length > 0 || !h.sure || h.won !== false) && !args.all, amount: given === undefined ? undefined : parseUnits(given, COIN[h.chain].decimals), asIs: !!args["as-is"] });
  const plans: Array<{ h: Holding; back: Back }> = [];
  await forEach(from, async (h) => {
    try {
      plans.push({ h, back: await planBack(h.pot, wish(h)) });
    } catch (e) {
      unread.push(h.own.name + " on " + CHAIN_SHORT[h.chain] + ": " + firstLine(e));
    }
  });
  for (const l of unread) console.log(l);
  if (noList) console.log(noList);
  const lines = wallets.map((o) => [o, plans.filter((p) => p.h.own === o).sort((a, b) => from.indexOf(a.h) - from.indexOf(b.h)).flatMap((p) => [...linesOf(p.back), ...p.back.stays])] as const).filter(([, l]) => l.length);
  const ready = plans.filter(({ back }) => !back.lacks && (back.coin || back.others.length || back.native));
  if (lines.length) console.log("\n" + (ready.length ? "What goes back to you" + (to ? ", to " + to : "") : "Nothing can go back to you now") + ":");
  for (const [o, l] of lines) console.log(row(o.name, ...l));
  const savings = savingsWords(lines.flatMap(([, l]) => l).join("\n"), true);
  if (savings) console.log("\n" + savings);
  const rest = all.flatMap(stillIn);
  if (botMode() === "approve" && all.some(({ own: o, markets, won, apart }) => o.id && !o.key && !o.away && (markets.length || won || apart.length))) rest.unshift("In approve mode the commands below do not reach the agents' own wallets. So first: " + byBudgetMode("those commands"));
  if (given === undefined && plans.some(({ h, back }) => wish(h).keepFees && !back.lacks && forFees(back))) rest.push("What stays for fees is needed to sell or collect that. To send it, too: add --all");
  const more = instead ? undefined : moreWallets();
  if (more) rest.push(...(rest.length ? [""] : []), more);
  if (rest.length) console.log("\n" + rest.join("\n"));
  if (!ready.length) {
    // where a wallet has something and it cannot go, its own line above says why
    if (!lines.length && plans.length === from.length) console.log("There is no money in " + (AWAY ? "those" : "the agents'") + " wallets to send" + (unread.length ? ", where they could be read" : "") + ".");
    return unread.length || plans.some(({ back }) => back.lacks || back.stays.length) ? 1 : 0;
  }
  if (args["dry-run"]) {
    if (to) await checkCode(to, [...new Set(ready.map((p) => p.h.chain))]);
    console.log("\nThis was only a look: nothing was sent.");
    return 0;
  }

  // ---------------------------------------------------------------- where it goes
  console.log("");
  // an exchange credits what it knows, on the network it knows it on, and nothing else
  const coins = [...new Set(ready.flatMap(({ back, h }) => [...(back.coin ? [COIN[h.chain].symbol] : []), ...back.others.map((t) => t.symbol), ...(back.native ? [NATIVE_SYMBOL[h.chain]] : [])].map((c) => c + " on " + CHAIN_SHORT[h.chain])))];
  if (!to) {
    console.log("Where should it go? To your own wallet: copy its address from Rabby or MetaMask. An address from an exchange is right only if the exchange takes " + list(coins) + " there. What it does not take is lost. To leave without sending anything, press Enter.");
    // somebody who is told above to sell first has to get out of here again
    const answer = await askFor("The address", "", (text) => (text ? destination(text) : "none"));
    if (answer === "none") {
      console.log("Stopped. Nothing was sent.");
      return 1;
    }
    to = answer;
  }
  if (!to) return 2;
  await checkCode(to, [...new Set(ready.map((p) => p.h.chain))]);
  if (!(await typed("SEND", "Sending money away"))) return 1;

  // ---------------------------------------------------------------- one wallet after the other
  console.log("Sending. This can take a few minutes.");
  const failed: string[] = [];
  let waits = false;
  for (const o of wallets.filter((w) => ready.some((p) => p.h.own === w))) {
    if ((!o.key && holdLock(path.join(recordsOf(o.id).queue, "execute.lock"), SENDING_MS)) || !takeTurn(o.wallet, 60_000)) {
      failed.push(o.name + " is sending something already, so its wallet was left alone. Try again in a few minutes, or stop the bot first: npm stop");
      continue;
    }
    let account: PrivateKeyAccount;
    try {
      account = privateKeyToAccount(o.key ?? loadBotKey(o.wallet));
    } catch (e) {
      failed.push(o.name + ": " + firstLine(e));
      continue;
    }
    for (const { h, back } of ready.filter((p) => p.h.own === o)) {
      try {
        await bringBack(back, { ...wish(h), to }, {
          account,
          agent: o.key ? undefined : o.id,
          // what every transaction says is in the line below; what is out of the ordinary is shown
          log: (l) => /^ {2}(submitted|tx|sent privately|accepted by) /.test(l) || console.log(l),
          done: (verb, what, tx) => {
            waits ||= verb === "waits";
            console.log("  " + verb.padEnd(9) + o.name.padEnd(9) + what + "   " + CHAINS[h.chain].blockExplorers?.default.url + "/tx/" + tx);
          },
          failed: (what, why) => failed.push(o.name + ", " + what + ": " + why),
        });
      } catch (e) {
        failed.push(o.name + " on " + CHAIN_SHORT[h.chain] + ": " + firstLine(e));
      }
    }
  }
  // the command that clears the way signs with a key of this folder, and a wallet of the cloud has none here
  for (const f of failed) console.log("  not sent: " + (instead ? f.replace(/ If (?:it does|they do) not move, clear (?:it|them): .*$/s, "") : f));
  if (failed.length) console.log("What was not sent is still in the wallet. The same command tries it again.");
  if (waits) console.log("What waits was sent, and the network has not taken it yet. It can still go through by itself. Type the same command again in an hour: it sends what is still in the wallet then.");
  // a wallet app shows one network at a time, and most begin with Ethereum
  if (!failed.length && !waits) console.log("Done. If your wallet app does not show it, choose the network there: " + list([...new Set(ready.map((p) => CHAIN_SHORT[p.h.chain]))]) + ".");
  return failed.length || waits ? 1 : 0;
}

async function showKeys(): Promise<number> {
  const wallets = withKeys();
  if (!wallets.length) {
    console.error(AWAY ? (instead?.length ? "There is no key among them that could be shown." : NONE_AWAY) : "There is no key on this PC that could be shown." + (botMode() === "approve" ? " Approve mode needs none: your own wallet signs." : " npm start makes a wallet for each agent."));
    return 2;
  }
  console.log("This shows the private key" + (wallets.length > 1 ? "s" : "") + " of " + list(wallets.map((o) => o.name)) + ". Whoever sees a key can take everything in its wallet. Nobody who helps you needs to see it.");
  if (!(await typed("SHOW", "Showing a key"))) return 1;
  for (const o of wallets) console.log("\n" + row(o.name, "address      " + o.wallet, "private key  " + loadBotKey(o.wallet)));
  console.log("\nKeep a copy where only you can read it, for example in a password manager. To open a wallet in Rabby or MetaMask: Import account, private key. Then close this window.");
  return 0;
}

async function newForCloud(): Promise<number> {
  // nothing is stored: the words exist only in this window until the person pastes them into the secret
  console.log("This makes the wallets for the bot in the cloud: 12 secret words, and from them a wallet for each agent.");
  console.log("The words are shown once and kept nowhere. Whoever has them can take what is in the wallets.");
  if (!(await typed("SHOW", "Showing new secret words"))) return 1;
  const words = newWords();
  console.log("\n  " + words + "\n");
  console.log("1. Keep a copy of these words where only you can read it, in a password manager for example. You need them to get your money back: npm run wallet -- withdraw --from-words asks for them. Any wallet app opens the wallets with them, too.");
  console.log("2. Paste them into your copy of the bot on GitHub: Settings > Secrets and variables > Actions > New repository secret. The name is BOT_WALLETS, and the secret is the 12 words.");
  console.log("3. Close this window.\n");
  console.log("The wallets behind them. The bot tells you what to send to which:");
  for (const { agent, address } of accountsOf(words)) console.log("  " + row(agent.name, address));
  return 0;
}

async function main(): Promise<number> {
  if (cmd !== "status") ownerOnly();
  if (!isSetUp() && !args["for-cloud"] && !args["from-words"] && !AWAY) {
    console.log([NOT_SET_UP, ...(cmd === "withdraw" ? [CLOUDS] : []), moreWallets()].filter(Boolean).join("\n"));
    return cmd === "status" ? 0 : 2;
  }
  if (cmd === "status") return status();
  if (cmd === "withdraw") return withdraw();
  if (cmd === "export") return showKeys();
  if (cmd === "new" && args["for-cloud"]) return newForCloud();
  throw new Error(cmd === "new" ? "npm start makes a wallet for every agent that has none. One for the cloud: npm run wallet -- new --for-cloud" : 'There is no "' + cmd + '". Use: npm run wallet, or npm run wallet -- withdraw, export or new --for-cloud.');
}

hurry(cmd === "withdraw");
finish(main());
