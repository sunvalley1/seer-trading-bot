/**
 * What the page of a run on GitHub says to the person who owns the copy, when something is missing. They are no programmer: each
 * piece says what to do, where, and how to get what goes there. GitHub shows it as Markdown.
 */
import type { AgentDef } from "./agents.js";
import { code, page } from "./cloud-run.js";
import { AGENTS } from "./agents.js";
import { list } from "./words.js";

const link = (text: string, url: string) => "[" + text + "](" + url + ")";
/** Where the value goes: a new one has its own page, and one that is there already is changed in the list. */
const secret = (name: string, again: boolean) => "into the secret " + code(name) + ": " + (again ? link("change it here", page.secrets()) : link("add it here", page.newSecret()));

/** "Opus and Fable" */
export const namesOf = (agents: readonly Pick<AgentDef, "name">[]): string => list([...new Set(agents.map((a) => a.name))]);
export const runBy = (cli: AgentDef["cli"]): string => namesOf(AGENTS.filter((a) => a.cli === cli));

/** Whoever has only used GitHub's pages has no such folder yet: CLOUD.md says how to get it. */
export const folder = () => link("the folder of your copy", page.file("CLOUD.md") + "#the-folder-of-your-copy-on-your-computer");

/** How an AI is signed in for the bot on GitHub. `again`: there is a sign-in already, and it is of no use any more. */
export const signIn: Record<AgentDef["cli"], (again?: boolean) => string> = {
  claude: (again = false) => "On a computer with " + link("Claude Code", "https://code.claude.com/docs/en/quickstart") + ", type `claude setup-token` in a terminal and sign in. It shows a long text, often on two lines. Put all of it " + secret("CLAUDE_CODE_OAUTH_TOKEN", again) + ".",
  codex: (again = false) => "On your computer, in " + folder() + ", type `npm run cloud -- chatgpt` and sign in. It copies a long text for you. Put that " + secret("CODEX_AUTH_JSON", again) + ".",
};

/** For an agent that was ended before it was done. More minutes are a choice of the person: a private copy has a number of free ones. */
export const moreTime = (): string => "To give every agent more time, put a higher number of minutes into the variable `PASS_TIMEOUT_MIN`: " + link("the variables are here", page.variables()) + ". In a private copy that uses up more of " + link("GitHub's free minutes", page.file("CLOUD.md") + "#what-it-costs") + ".";

/** The things without which nothing can be traded. */
export const missing = {
  market: () => "**A market.** Paste a Seer market link into the box: " + link("Run workflow", page.run()) + ".",
  ai: () => "**A sign-in for the AI.** One of these is enough, and with both all four agents work:\n   - " + runBy("claude") + ", on your Claude plan. " + signIn.claude() + "\n   - " + runBy("codex") + ", on your ChatGPT plan. " + signIn.codex(),
  /** `why` is the sentence of agentDef() */
  agents: (why: string) => "**The agents.** " + why + " It is in the variable `AGENTS`: " + link("change it here", page.variables()) + ".",
  /** `again`: the agents have wallets already, with money in them maybe, and what these come from is no longer among the secrets */
  wallets: (again = false) =>
    "**The wallets of the agents.** " +
    (again
      ? "The agents have wallets, but the secret that these come from is not there any more. Put the same 12 words, all on one line, " + secret("BOT_WALLETS", false) + ". With other words they would begin with new and empty wallets, and what is in the old ones can only be moved with the old words."
      : "They come from the 12 secret words of a new wallet. Make one in a wallet app, such as Rabby or MetaMask, or type `npm run wallet -- new --for-cloud` in " + folder() + " on your computer. Put the 12 words, all on one line, " + secret("BOT_WALLETS", false) + ". Do not use the wallet you have. A second account in it is no new wallet: it has the same words. Keep a copy of the words where only you can read it: with them you get the money back."),
  /** GitHub takes any name for a secret, and one with a slip in it is a secret that the bot never hears of. */
  misnamed: () => "Is it among " + link("the secrets of your copy", page.secrets()) + " already? Then its name is not written as above. Delete it there, and add it again with the right name.",
  /** `why` is a sentence of cloud-wallets.ts, which says nothing of the secret itself */
  badWallets: (why: string) => "**The wallets of the agents.** " + why + " " + link("Change it here", page.secrets()) + ".",
  /** `why`: what is wrong with the one that is there */
  address: (why?: string) => "**Your wallet.** The bot is set to ask you about each trade, and you send it from a wallet of your own. " + (why ? why + " It is in" : "Put the address of that wallet into") + " the variable `LIQUIDITY_WALLET`: " + (why ? link("change it here", page.variables()) : link("add it here", page.newVariable())) + ".",
  limits: (names: readonly string[]) => "**The limits.** " + list(names.map((n) => code(n))) + (names.length > 1 ? " have" : " has") + " to be a number of dollars above 0: " + link("change it here", page.variables()) + ".",
};
