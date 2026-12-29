/**
 * The first job of a run on GitHub, in which no AI works: which markets there are, who can trade in them now, and what a person has
 * to do before anybody can. What it finds out is saved in the copy, and the jobs after it begin from there.
 *
 * It is made of three steps, so that each secret is only there where it is needed: `wallets` has the words of the wallets, `signIn`
 * the ChatGPT sign-in, and `prepare` neither. That one only learns which secrets there are. But a program that works for the user of
 * this job could read all of them, whichever step it is started in (cloud-rooms.ts). So nothing works here but the bot, with what its
 * package-lock.json names, and where Codex is needed, it gets a room of its own.
 *
 * What a person has to do makes the run red, because GitHub then writes to them. A copy without a market is nobody's business yet:
 * on its schedule it does nothing and says nothing.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Address } from "viem";
import { holdingOn } from "./agent-news.js";
import { walletAddress, walletOf } from "./agent-wallets.js";
import { AGENTS, enabledAgents, type AgentDef } from "./agents.js";
import { ended } from "./child.js";
import type { Renewal } from "./cloud-agent.js";
import { noteCloudCopy } from "./cloud-copy.js";
import { missing, namesOf, runBy, signIn as howToSignIn } from "./cloud-page.js";
import { makeRooms, plainEnv, type Building, type Rooms } from "./cloud-rooms.js";
import { branch, code, flag, github, give, hide, listen, page, placesText, tell, type Place } from "./cloud-run.js";
import { save } from "./cloud-save.js";
import { giveWallets, hasWalletSecret } from "./cloud-wallets.js";
import { endOf, isDue, isGood, locked, newest, readSignIn, secretsIn, type SignIn } from "./codex-sign-in.js";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { holdsKey, holdsSignIn, modeOf } from "./env.js";
import { noRoom } from "./limits.js";
import { addLinks, describe, removeMarkets, restsNow, shown, STAYS, titleOf } from "./market-list.js";
import { splitRefs } from "./market-ref.js";
import { CLOUD_FILE, inRepo, MARKETS_FILE, recordsOf, SIGN_IN_FILE, stateOf } from "./paths.js";
import { forEach, purseOf } from "./purse.js";
import { closedLimits, notNow, retireSettled, who, type NotNow } from "./ready.js";
import { notCollected, whatStays, whereItGoes, wonIn } from "./won.js";
import { freshenScope, readScope } from "./scope.js";
import { botMode } from "./settings.js";
import { count, list } from "./words.js";

const env = process.env;
const isThere = (name: string) => env[name] === "true";
/** Somebody has pressed the button, and looks at what comes of it. */
const pressed = () => env.GITHUB_EVENT_NAME === "workflow_dispatch";
/** What was typed into the box of "Run workflow", as one line. */
const box = () => (env.MARKET ?? "").replace(/\s+/g, " ").trim();

/** The agents that may work in this copy: the variable AGENTS can name fewer than four. `wrong`: it names one that there is not. */
function allowed(): { agents: readonly AgentDef[]; wrong?: string } {
  try {
    return { agents: enabledAgents().length ? enabledAgents() : AGENTS };
  } catch (e) {
    return { agents: [], wrong: (e as Error).message };
  }
}
/** Those of them that have an AI, by the secrets that are there. */
function agentsOn(): AgentDef[] {
  const has = { claude: isThere("HAS_CLAUDE"), codex: isThere("HAS_CODEX_KEY") || (isThere("HAS_CHATGPT") && env.CHATGPT !== "off") };
  return allowed().agents.filter((a) => has[a.cli]);
}

/** Who sends the trades. Undefined: nothing says so yet, and then it is the agents' own wallets that are missing. */
function modeNow(): "budget" | "approve" | undefined {
  if (env.WANTED_MODE?.trim()) return modeOf({ BOT_MODE: env.WANTED_MODE });
  const theirs = !!env.LIQUIDITY_WALLET?.trim();
  // a copy from the time when the bot asked unless told otherwise goes on asking
  if (isThere("HAS_WALLETS") || (isThere("HAS_KEY") && !theirs)) return "budget";
  return theirs ? "approve" : undefined;
}

/** Whether a secret stands among the variables by mistake. On GitHub the two lists are on one page, behind two tabs. */
const AMONG_VARIABLES = ["NOT_HIDDEN_BOT_WALLETS", "NOT_HIDDEN_BOT_PRIVATE_KEY", "NOT_HIDDEN_CLAUDE_CODE_OAUTH_TOKEN", "NOT_HIDDEN_ANTHROPIC_API_KEY", "NOT_HIDDEN_CODEX_AUTH_JSON", "NOT_HIDDEN_CODEX_API_KEY", "NOT_HIDDEN_CODEX_ACCESS_TOKEN"];

/** Whether there is anything to trade, or to become a market to trade. */
const forNothing = () => !box() && !readScope().length && !env.PASS_MARKET_LIST?.trim();

// ---------------------------------------------------------------- the words of the wallets
/** Writes down the address of each agent's wallet. The only step of this job that has the secret they come from. */
export async function wallets(): Promise<number> {
  if (modeNow() !== "budget" || !hasWalletSecret() || forNothing()) return 0;
  try {
    const given = giveWallets(agentsOn());
    const lines = given.filter((g) => g.before).map((g) => "- **" + g.agent.name + "** " + (g.wallet ? "has a new wallet: " + code(g.wallet) : "has no wallet any more") + ". What is in its old one, " + code(g.before!) + ", can only be moved with the words or the key it came from.");
    if (lines.length) tell("### New wallets\n\n" + lines.join("\n"));
    give("wallets", given.filter((g) => g.wallet).map((g) => g.agent.id).join(" "));
  } catch (e) {
    give("problem", (e as Error).message.split("\n")[0]);
  }
  return 0;
}

// ---------------------------------------------------------------- the ChatGPT sign-in
/** What GitHub says of this copy. A run by the clock does not bring it along. */
async function aboutCopy(): Promise<{ isPrivate?: boolean; isFork?: boolean; branch?: string }> {
  const of = (r: { private?: unknown; fork?: unknown; default_branch?: unknown } | undefined) => ({ isPrivate: typeof r?.private === "boolean" ? r.private : undefined, isFork: r?.fork === true, branch: typeof r?.default_branch === "string" ? r.default_branch : undefined });
  try {
    const told = of((JSON.parse(readFileSync(env.GITHUB_EVENT_PATH!, "utf8")) as { repository?: object }).repository);
    if (told.isPrivate !== undefined) return told;
  } catch {
    /* asked below */
  }
  return of((await github<object>("")).told);
}

/** Whoever has pressed "Fork" instead of "Use this template" looks in vain for a way to make the copy private. */
const newCopy = () => "It is a fork, and GitHub does not let anybody make a fork private. Make a copy with **Use this template** instead: [this is how](" + page.file("CLOUD.md") + "#1-make-your-own-copy). Before you start the new one, delete this one: otherwise both trade from the same wallets.";

const day = (d: Date | undefined) => (d ? d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) + " at " + d.toISOString().slice(11, 16) + " UTC" : "in a few days");

/** Has Codex renew it (codex-sign-in.ts), the newest one that npm has now, in its room. It gets to know this sign-in and nothing else. */
async function renewedIn(room: Rooms, now: SignIn): Promise<SignIn | "refused" | "no answer"> {
  const home = room.dir("codex").replaceAll("\\", "/") + "/home";
  const job: Renewal = { env: { ...plainEnv(), HOME: home, USERPROFILE: home, npm_config_prefix: home, PATH: home + "/bin" + path.delimiter + env.PATH }, renew: now };
  // npm may take a quarter of an hour until it gives up, and to be cut off while OpenAI answers would lose the new one
  const child = room.start("codex", "renew", JSON.stringify(job), 22);
  let told = "";
  child.stdout!.setEncoding("utf8").on("data", (d: string) => (told = (told + d).slice(0, 65_536))); // more than fits into a secret
  listen({ stdout: null, stderr: child.stderr }, "Codex", secretsIn(now));
  await ended(child);
  const last = told.trim().split("\n").at(-1)!;
  if (last === JSON.stringify("refused")) return "refused";
  try {
    return readSignIn(last);
  } catch {
    return "no answer";
  }
}

/**
 * Renews the sign-in when it is due, before any AI works with it, and saves the new one at once: from the moment OpenAI has given
 * it out, the old one cannot be renewed again. Gives "off" when Astra and Sol have none to work with in this run.
 */
export async function signIn(temp: string, how: Building = {}): Promise<number> {
  const secret = env.CODEX_AUTH_JSON;
  if (!secret?.trim() || forNothing() || !allowed().agents.some((a) => a.cli === "codex")) return 0;
  const copy = await aboutCopy();
  // On another branch prepare() does nothing. A sign-in renewed there would be kept there, and the main branch would have one that is used up.
  if (copy.branch && copy.branch !== branch()) return 0;
  const them = "**" + runBy("codex") + "**";
  /** `off`: they cannot work now. `short`: for the top of the page, and it makes the run red at its end. */
  const say = (short: string, more: string, off: boolean) => {
    tell("### The ChatGPT sign-in\n\n" + more);
    give("trouble", short);
    give("chatgpt", off ? "off" : "on");
    return 0;
  };
  let now: SignIn;
  try {
    now = newest(secret, existsSync(SIGN_IN_FILE) ? readFileSync(SIGN_IN_FILE, "utf8") : undefined);
  } catch (e) {
    return say("The secret CODEX_AUTH_JSON cannot be used.", them + " rest: the secret `CODEX_AUTH_JSON` " + (e as Error).message + ". " + howToSignIn.codex(true), true);
  }
  secretsIn(now).forEach(hide);
  if (copy.isPrivate === false) return say("A ChatGPT sign-in must not be in a public copy.", them + " rest: everybody can read this copy, and a ChatGPT sign-in must not be in a public one. " + (copy.isFork ? newCopy() : "Make the copy private: [Settings](" + page.settings() + "), at the bottom, under Danger Zone."), true);
  if (isDue(now)) {
    const old = now;
    const again = "Sign in again before then. " + howToSignIn.codex(true);
    const saved = (s: SignIn) => {
      writeFileSync(SIGN_IN_FILE, locked(s, secret));
      return save("Seer bot: the ChatGPT sign-in, locked", [inRepo(SIGN_IN_FILE)], { branch: branch() }).why;
    };
    const room = copy.isPrivate === undefined ? undefined : makeRooms(["codex"], temp, how);
    // The way back into the copy is tried first. Without it the new sign-in would be lost, and the old one is worth nothing by then.
    const why = !room ? "GitHub did not say whether this copy is private" : room.open !== undefined ? "GitHub's computer could not keep Codex apart from this job (" + room.open + ")" : saved(now);
    if (!room || why) console.log("The ChatGPT sign-in is not renewed now: " + why);
    else {
      const got = await renewedIn(room, now);
      if (got === "refused" && isGood(old)) return say("ChatGPT asks for a new sign-in.", them + " can work until " + day(endOf(old)) + ". Then ChatGPT does not accept this sign-in any more. " + again, false);
      if (typeof got !== "string") {
        secretsIn(got).forEach(hide);
        const lost = saved(got);
        if (lost) return say("The new ChatGPT sign-in could not be saved.", "GitHub did not take the new sign-in (" + code(lost) + "). " + them + (isGood(old) ? " can work until " + day(endOf(old)) + ". " + again : " rest. " + howToSignIn.codex(true)), !isGood(old));
        console.log("The ChatGPT sign-in was renewed, and is good until " + day(endOf(got)) + ".");
        now = got;
      } else console.log("The ChatGPT sign-in was not renewed: " + (got === "refused" ? "OpenAI does not take it any more." : "OpenAI gave no new one."));
      if (got === "refused") return say("The ChatGPT sign-in has run out.", them + " rest: ChatGPT does not accept the sign-in any more. " + howToSignIn.codex(true), true);
    }
  }
  if (!isGood(now)) return say("The ChatGPT sign-in has run out.", them + " rest in this run: the ChatGPT sign-in has run out, and there is no new one yet. The next run tries again. If it stays like this, sign in again. " + howToSignIn.codex(true), true);
  give("chatgpt", "on");
  return 0;
}

// ---------------------------------------------------------------- the markets, and who can trade
const sorry = (e: unknown) => (e as Error).message.split("\n")[0].slice(0, 200);
/** A sentence with the address or the link in it as text. */
const said = (text: string) => code(text, 400);
/** Why a link was not taken, without the option that a command has for it: the box takes links and nothing else. */
const inBox = (why: string) => why.replace(/,? or (?:use|add) --chain [^.,]+/, "");

/** Does what the box says: puts what its links stand for into the list, or takes it off. Returns what could not be done. */
async function readBox(text: string): Promise<string[]> {
  const off = /^\s*(?:remove|stop)\s+(.+)$/i.exec(text)?.[1];
  if (off) {
    // "Re-run all jobs" brings along what the box said then. That was done once, maybe, and then the number is that of the next market.
    if (Number(env.GITHUB_RUN_ATTEMPT) > 1 && /(^|[\s,;])\d+([\s,;]|$)/.test(off))
      return ["This run was started again, and its box says " + said(text) + ". By now that can be the number of another market, so nothing was taken off the list. To take one off, press [Run workflow](" + page.run() + ") and type the number that it has in the list now."];
    const { removed, unknown } = await removeMarkets(off);
    if (removed.length) tell("### No new trades in\n\n" + removed.map((l) => "- " + code(l.name) + " on " + CHAIN_SHORT[l.chain]).join("\n") + "\n\n" + whatStays(STAYS));
    return unknown.map((u) => "The bot does not trade " + said(u) + ", so nothing was changed for it.");
  }
  if (/^(?:remove|stop)$/i.test(text)) return ["To take a market off the list, put its number behind the word, for example " + code("remove 1") + ". Each market has its number in the list on this page."];
  const refs = splitRefs(text);
  if (!refs.length) return ["This is not the link of a market: " + said(text) + ". Open the page of the market in your browser, copy its address, and press [Run workflow](" + page.run() + ") again."];
  const { added, failed } = await addLinks(refs);
  const notes = added.flatMap((a) => a.notes);
  if (notes.length) tell(notes.map((n) => "- " + said(n)).join("\n"));
  return failed.map((f) => said(f.ref) + ": " + said(inBox(f.why)) + (f.later ? " Run it again in a few minutes." : ""));
}

/** What an agent has won on this chain and nobody has collected yet: "yes" when it can do that itself, and otherwise what a person sends it for the fee. What does not answer is asked again by the next run. */
async function hasWon(chain: ChainId, wallet: Address, name: string): Promise<string | undefined> {
  try {
    const purse = await purseOf(chain, wallet, []);
    if (!purse.used) return undefined; // it holds nothing of its own
    return purse.gas ? ((await wonIn(chain, wallet)) ? "yes" : undefined) : await notCollected(chain, wallet, name);
  } catch {
    return undefined;
  }
}

/** What lies in a wallet on the networks of the bot's markets, in words; nothing when it is no more than a little for fees. `only`: bets, and not the money beside them. */
async function inIt(wallet: Address, only?: "bets"): Promise<string> {
  const each = await forEach([...new Set(readScope().map((e) => e.chain))], async (chain) => {
    // the coin in an agent's wallet is money to trade with, whoever sends the trades now
    const { has } = await holdingOn(chain, wallet, undefined, "budget"), won = await wonIn(chain, wallet);
    const all = [...has.filter((h) => !only || h.startsWith("something in ")), ...(won ? ["something won in " + count(won, "settled market")] : [])];
    return all.some((h) => !h.endsWith(" for fees")) ? CHAIN_SHORT[chain] + ": " + list(all) : "";
  });
  return each.filter(Boolean).join("; ");
}
/** The person's wallet, when it is they who have sent the trades up to now. */
function senderSoFar(): Address | undefined {
  try {
    return walletAddress(String((JSON.parse(readFileSync(CLOUD_FILE, "utf8")) as { wallet?: unknown }).wallet));
  } catch {
    return undefined;
  }
}
/**
 * Where there is something that nobody looks after: in the wallets of agents that no longer work, or of all of them once the person sends the
 * trades, and in the person's own once the agents do (`before`). Nothing is sold there and nothing collected, and no other part of the page names them.
 */
async function leftAlone(mode: "budget" | "approve", before?: Address): Promise<void> {
  const on = agentsOn();
  /** Undefined when somebody does, or will again as soon as they have done what this page says of a sign-in that has run out. */
  const why = (a: AgentDef): string | undefined => {
    if (mode === "approve") return "";
    if (!allowed().agents.includes(a)) return " The variable `AGENTS` leaves it out.";
    return on.includes(a) || (a.cli === "codex" && env.CHATGPT === "off") ? undefined : " There is no sign-in for " + (a.cli === "claude" ? "Claude" : "ChatGPT") + " any more.";
  };
  // a network that does not answer now is asked again by the next run
  const rows = (await forEach(AGENTS.filter((a) => why(a) !== undefined), async (a) => {
    try {
      const wallet = walletOf(a.id), has = wallet && (await inIt(wallet));
      return has ? "- **" + a.name + "**, " + code(wallet!) + ": " + code(has, 400) + "." + why(a) : "";
    } catch {
      return "";
    }
  })).filter(Boolean); // prettier-ignore
  if (rows.length) tell("### Nobody looks after " + (rows.length > 1 ? "these wallets" : "this wallet") + "\n\n" + rows.join("\n") + "\n\n" + (mode === "approve" ? "You send the trades from your own wallet now, so nothing" : "Nothing") + " is sold there, and what wins is not collected. [This is how you take it out](" + page.file("CLOUD.md") + "#get-your-money-back).");
  const yours = mode === "budget" && before ? await inIt(before, "bets").catch(() => "") : "";
  if (yours) tell("### What you hold yourself\n\nUp to now you have sent the trades, so what they brought is in your own wallet " + code(before!) + ": " + code(yours, 400) + ". It stays yours, and the bot does not look after it any more. To sell it, or to collect what it wins, open the page of its market on Seer's website with that wallet.");
}

/** The markets as a numbered list, in the order in which the box takes their numbers. */
async function marketList(): Promise<string> {
  const lines = shown().filter((l) => l.active.length);
  const words = await forEach(lines, async (l) => ({ is: (await describe(l)).slice(titleOf(l).length).trim(), rests: await restsNow(l) }));
  return lines.map((l, i) => i + 1 + ". " + code(l.name) + ", " + words[i].is + (words[i].rests ? ". " + code(words[i].rests!, 400) : "")).join("\n");
}

interface Waiting extends Place {
  no: NotNow;
}
/** What the wallets that are too empty need. */
function moneyTable(waiting: readonly Waiting[]): string {
  const rows = waiting.filter((w) => w.no.lacks).map((w) => ({ who: botMode() === "approve" ? "Your wallet" : w.agent.name, ...w.no.lacks! }));
  const once = rows.filter((r, i) => rows.findIndex((o) => o.wallet === r.wallet && o.send === r.send) === i);
  return "| Wallet of | Send | To |\n|---|---|---|\n" + once.map((r) => "| " + [r.who, code(r.send, 300).replaceAll("|", "/"), code(r.wallet)].join(" | ") + " |").join("\n");
}

export async function prepare(): Promise<number> {
  const began = new Date().toISOString();
  const copy = await aboutCopy();
  if (copy.branch && copy.branch !== branch()) {
    flag("error", "Choose the branch " + copy.branch + " when you press Run workflow.");
    tell("### Nothing was done\n\nThis was run on the branch " + code(branch()) + ". The bot keeps its record on " + code(copy.branch) + ", and with two records it would spend twice. Press [Run workflow](" + page.run() + ") again and choose " + code(copy.branch) + ".");
    return 1;
  }
  if (holdsKey(box())) {
    flag("error", "What was pasted into the box looks like the secret of a wallet.");
    tell("### That looks like the secret of a wallet\n\nThe box is for the link of a market, and what is typed there can be read in the log of this run. If it was a key or the words of a wallet, move everything out of that wallet now.\n\nDo not give that wallet to the bot either. Make a new one, and put its 12 words into the secret `BOT_WALLETS`: [the secrets are here](" + page.secrets() + "). Then press [Run workflow](" + page.run() + ") again, with the link of a market.");
    return 1;
  }
  if (holdsSignIn(box())) {
    flag("error", "What was pasted into the box looks like the sign-in of an AI.");
    tell("### That looks like the sign-in of an AI\n\nThe box is for the link of a market, and what is typed there can be read in the log of this run. A sign-in goes into a secret: [the secrets are here](" + page.secrets() + "). Then press [Run workflow](" + page.run() + ") again, with the link.\n\nIf others can read this copy, make a new sign-in and put that into the secret.");
    return 1;
  }

  // before anything is said of a market: what happens to the money in one that is over, or was taken off, depends on who signs
  const mode = modeNow();
  env.BOT_MODE = mode ?? "budget";

  // ---------------------------------------------------------------- the list of markets
  /** What a person has to look at although the run goes on. It is said at the top of the page, and the run ends red, so that GitHub writes to them. */
  const trouble = [env.TROUBLE?.trim() ?? ""];
  const open = AMONG_VARIABLES.filter(isThere).map((n) => n.replace("NOT_HIDDEN_", "")), [stand, them] = open.length > 1 ? ["stand", "them"] : ["stands", "it"];
  if (open.length) {
    trouble.push(list(open) + " " + stand + " among the variables, where nothing is hidden. This page says what to do.");
    tell("### A secret stands in the wrong place\n\n" + list(open.map((n) => code(n))) + " " + stand + " among the variables of this copy, and nothing is hidden there. Delete " + them + " there: [the variables are here](" + page.variables() + "). Then add " + them + " to the secrets: [add " + them + " here](" + page.newSecret() + ").\n\nCan other people open this copy? Then they may have read " + them + ": make " + (open.length > 1 ? "new ones" : "a new one") + " first.");
  }
  const failed = box() ? await readBox(box()) : [];
  if (failed.length) {
    trouble.push("What was typed into the box could not be done" + (failed.length > 1 || readScope().length ? ", or not all of it" : "") + ". This page says why.");
    tell("### This could not be done\n\n" + failed.map((f) => "- " + f).join("\n"));
  }
  const news: string[] = [];
  await freshenScope({ say: (l) => news.push(l.replace(/^MARKETS\s+/, "")) });
  const active = () => readScope().filter((e) => e.active);
  const silent = new Map<ChainId, string>();
  for (const chain of new Set(active().map((e) => e.chain))) {
    try {
      for (const line of await retireSettled(chain)) news.push(line + ": no more trades there. " + whereItGoes());
    } catch (e) {
      silent.set(chain, sorry(e));
    }
  }
  if (news.length) tell("### News of the markets\n\n" + news.map((n) => "- " + said(n)).join("\n"));
  if (!readScope().length && !pressed()) {
    console.log("This copy has no market yet, so there is nothing to do.");
    return 0;
  }

  // ---------------------------------------------------------------- what is missing
  const on = agentsOn();
  // without a word on the mode it is the agents' own wallets that are missing (modeNow)
  const able = mode === "approve" ? on : on.filter((a) => (env.WALLETS ?? "").split(" ").includes(a.id));
  const lacks: string[] = [];
  // whoever has lost the secret must not think that a new wallet takes the place of the one with the money
  const noWallets = missing.wallets(AGENTS.some((a) => existsSync(path.join(stateOf(a.id), "agent.json"))));
  if (!readScope().length) lacks.push(missing.market());
  if (allowed().wrong) lacks.push(missing.agents(allowed().wrong!));
  else if (!on.length && env.CHATGPT !== "off") lacks.push(missing.ai());
  if (mode === "approve") {
    try {
      walletAddress(env.LIQUIDITY_WALLET ?? "");
    } catch (e) {
      lacks.push(missing.address(env.LIQUIDITY_WALLET?.trim() ? sorry(e) : undefined));
    }
  } else if (env.WALLETS_PROBLEM?.trim()) lacks.push(missing.badWallets(env.WALLETS_PROBLEM));
  else if (on.length && readScope().length ? !able.length : !isThere("HAS_WALLETS") && !isThere("HAS_KEY")) lacks.push(noWallets);
  if (mode && closedLimits().length) lacks.push(missing.limits(closedLimits()));

  // ---------------------------------------------------------------- who can trade now
  const passes: Place[] = [];
  const collect: Place[] = [];
  const waiting: Waiting[] = [];
  const poorWinners: string[] = [];
  if (!lacks.length) {
    const chains = [...new Set(readScope().map((e) => e.chain))];
    await forEach(chains.flatMap((chain) => able.map((agent) => ({ agent, chain }))), async (p) => {
      const no = await notNow(p.chain, who(p.agent.id), { ai: false });
      if (!no) return void passes.push(p);
      waiting.push({ ...p, no });
      const wallet = botMode() === "budget" ? walletOf(p.agent.id) : undefined, won = wallet && !silent.has(p.chain) ? await hasWon(p.chain, wallet, p.agent.name) : undefined;
      if (won === "yes") collect.push(p);
      else if (won) poorWinners.push(won);
    });
    // where the person signs, the agents have one wallet together, theirs, and the last job tells them (cloud-finish.ts, `ask`), also when no agent can work now
    if (mode === "approve") await forEach(chains, async (chain) => void ((await wonIn(chain, walletAddress(env.LIQUIDITY_WALLET!)).catch(() => 0)) && collect.push({ agent: on[0] ?? AGENTS[0], chain })));
  }
  // in the order of the agents, whoever has answered first
  const order = (a: Place, b: Place) => AGENTS.indexOf(a.agent) - AGENTS.indexOf(b.agent) || a.chain - b.chain;
  for (const l of [passes, collect, waiting]) l.sort(order);

  // ---------------------------------------------------------------- saved, before anything else happens
  // While something is missing it stays as it was: what the agents decided before can still wait for a yes.
  const before = senderSoFar();
  if (!lacks.length) noteCloudCopy(mode === "approve" ? { wallet: walletAddress(env.LIQUIDITY_WALLET!), maxTrade: env.MAX_TRADE?.trim() || undefined } : undefined);
  // the records too: an agent that takes over the wallet of the one bot there was before takes over what that has spent today
  const theirs = AGENTS.flatMap((a) => [path.join(stateOf(a.id), "agent.json"), ...["spend.jsonl", "executed.jsonl"].map((f) => path.join(recordsOf(a.id).queue, f))]);
  const kept = save("Seer bot: markets and wallets", [MARKETS_FILE, CLOUD_FILE, ...theirs].map(inRepo), { branch: branch() });
  if (kept.why) {
    flag("error", "GitHub did not let the bot save its record in this copy.");
    tell("### The bot cannot save its record\n\nGitHub said: " + said(kept.why) + "\n\nWithout its record the bot would not know what it has spent, so nothing was done. If the copy has rules for its branches ([Settings](" + page.settings() + "), under Rules and Branches), they must let GitHub Actions write to " + code(branch()) + ". Otherwise run it again in a few minutes.");
    return 1;
  }
  if (lacks.length) {
    trouble.filter(Boolean).forEach((t) => flag("error", t));
    const more = lacks.length - (readScope().length ? 0 : 1);
    flag("error", [readScope().length ? "" : "There is no market yet: paste a Seer market link into the box.", more ? (more === 1 ? "One thing is" : more + " things are") + " missing before the bot can start. This page says how to get " + (more === 1 ? "it." : "them.") : ""].filter(Boolean).join(" "));
    tell("### The bot cannot start yet\n\n" + lacks.map((l, i) => i + 1 + ". " + l).join("\n") + "\n\n" + (lacks.some((l) => [missing.ai(), noWallets].includes(l)) ? missing.misnamed() + "\n\n" : "") + (readScope().length ? "Then press [Run workflow](" + page.run() + ") again. The bot knows your market already, so leave the box empty. " : "") + "Every step is explained [here](" + page.file("CLOUD.md") + ").");
    return 1;
  }

  // ---------------------------------------------------------------- the page
  if (copy.isPrivate === false) flag("warning", "Everybody can read this copy, and with it what your agents hold and trade. " + (copy.isFork ? "It is a fork, and a fork cannot be made private. This page says what to do." : "To make it private: Settings, at the bottom, under Danger Zone."));
  if (copy.isPrivate === false && copy.isFork) tell("### Everybody can read this copy\n\n" + newCopy());
  if (active().length) tell("### Markets\n\n" + (await marketList()) + (pressed() ? "\n\nTo end new trades in one, press [Run workflow](" + page.run() + ") and type " + code("remove 1") + ", with its number, into the box." : ""));
  else {
    flag("notice", "The bot has no market to trade now. To give it one, paste a Seer market link into the box.");
    // The list does not say which of the two it was, and whoever waits for their money must not think that a market is over when it is not.
    tell("### No market to trade\n\nThe bot makes no new trades: each of its markets is over, or was taken off its list. " + (mode === "approve" ? "What you still hold in one stays yours, and what wins you collect with `npm run approve`." : "What the agents still hold in one stays theirs, and what wins is collected when it settles.") + " To give the bot another market, paste its Seer link into the box: [Run workflow](" + page.run() + ").");
  }
  await leftAlone(mode ?? "budget", before);
  if (poorWinners.length) tell("### Something was won and cannot be collected\n\n" + poorWinners.map((w) => "- " + said(w)).join("\n"));
  const small = noRoom();
  if (small) tell("### The limits are too small\n\n" + small + " [Change it here](" + page.variables() + ").");
  const poor = waiting.filter((w) => w.no.because === "money");
  if (poor.length) {
    if (!passes.length) flag("notice", "The agents need money before they can trade. This page says how much, and where to send it.");
    tell("### Money is needed\n\n" + moneyTable(poor) + "\n\nSend it on the network that is named: on another one the bot cannot use it. The bot looks again at every run, and starts by itself when the money is there.");
  }
  const others = waiting.filter((w) => !["money", "no market"].includes(w.no.because)).map((w) => w.no.say + (w.no.because === "rests" ? " The bot looks again at every run." : ""));
  if (others.length) tell("### Waiting\n\n" + [...new Set(others)].map((o) => "- " + said(o)).join("\n"));
  const bare = mode === "budget" ? on.filter((a) => !able.includes(a)) : [];
  if (bare.length && pressed()) tell("**" + namesOf(bare) + "** " + (bare.length > 1 ? "have" : "has") + " no wallet, because `BOT_PRIVATE_KEY` is the key of a single one. With the 12 words of a new wallet in the secret `BOT_WALLETS` every agent gets its own.");
  const off = AGENTS.filter((a) => !agentsOn().includes(a) && !enabledAgents().length && (a.cli !== "codex" || env.CHATGPT !== "off"));
  if (off.length && pressed()) tell("**" + namesOf(off) + "** " + (off.length > 1 ? "are" : "is") + " off, because there is no sign-in for " + (off[0].cli === "claude" ? "Claude" : "ChatGPT") + ". To turn them on: " + howToSignIn[off[0].cli]());

  if (pressed()) tell("From now on this runs by itself, twice a day. [What it costs](" + page.file("CLOUD.md") + "#what-it-costs)");

  const go = passes.length + collect.length > 0;
  give("mode", botMode());
  give("started", began);
  give("commit", kept.commit!);
  give("passes", placesText(passes));
  give("collect", placesText(collect));
  give("go", go ? "yes" : "no");
  const todo = trouble.filter(Boolean).join(" ");
  give("trouble", todo);
  // the last job says it when everything else is done; when there is no more to do, this one does
  return !go && todo ? (flag("error", todo), 1) : 0;
}
