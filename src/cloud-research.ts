/**
 * The job of the AIs on GitHub: every agent that can trade makes its passes, all at the same time, because GitHub counts the minutes
 * of the job and not what is done in them.
 *
 * What an AI reads on the web may turn it against its owner. So this job has no key of a wallet and nothing that can change the
 * copy, and each agent works in a room of its own (cloud-rooms.ts), from which it can reach neither the others nor what this job
 * knows: not the sign-in of another AI, not what would get it a new one. It knows the sign-in it works with, which cannot be
 * helped. What leaves the job is a folder for each agent, with the trades it decided and its reports, and the next job believes
 * nothing of it (queue-import.ts).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentDef } from "./agents.js";
import { ended } from "./child.js";
import type { Task } from "./cloud-agent.js";
import { moreTime, namesOf, signIn } from "./cloud-page.js";
import { makeRooms, plainEnv, type Building } from "./cloud-rooms.js";
import { byAgent, flag, getProgram, hide, inLog, listen, placesIn, tell, type Place } from "./cloud-run.js";
import { forAgents, isGood, newest, readSignIn, secretsIn, type SignIn } from "./codex-sign-in.js";
import { CHAIN_SHORT } from "./config.js";
import { inRepo, recordsOf, SIGN_IN_FILE } from "./paths.js";
import { forEach } from "./purse.js";
import { isFolder, MOST, plainFile } from "./queue-import.js";
import { PASS_FOLDER } from "./records.js";

/** More passes at once than this do not fit into the memory of GitHub's computer. */
const AT_ONCE = 6;
/** After so many minutes no pass goes on, whatever is set: the job itself has 100 (seer-bot.yml), and it has to hand over what was decided. */
const MINUTES = 85;
/**
 * The most that one agent may take when the person has not said it (seer-bot.yml says the same). Real passes took 11 to 17 minutes, and the longest
 * of 22 took 29. With this the 2,000 free minutes of a private copy are enough for two runs a day, also when every run uses all of its time.
 */
const PASS_MINUTES = 25;

/** The settings a pass needs to know. Nothing else that this job knows gets into a room. */
const SETTINGS = /^(BOT_MODE|LIQUIDITY_WALLET|BANKROLL_MAX|MAX_TRADE|MAX_DAILY|MIN_TRADE|CHAIN_ID|RPC_URL(_\d+)?|GITHUB_ACTIONS)$/i;

export interface SignIns {
  claude?: Record<string, string>;
  codex?: { env?: Record<string, string>; signIn?: SignIn; accessToken?: string };
  /** everything that nobody may read in a log or a report */
  secrets: string[];
}
/** Which AI can be used, and with what. Of two ways to pay for one AI the plan comes first: that is paid for already. */
export function signIns(env: NodeJS.ProcessEnv = process.env): SignIns {
  // No token and no key has a space in it. `claude setup-token` breaks its long text over two lines, and the break is copied along with it.
  const of = (name: string) => (name === "CODEX_AUTH_JSON" ? env[name]?.trim() : env[name]?.replace(/\s+/g, "")) || undefined;
  const [plan, key, chatgpt, access, codexKey] = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "CODEX_AUTH_JSON", "CODEX_ACCESS_TOKEN", "CODEX_API_KEY"].map(of);
  const out: SignIns = { secrets: [plan, key, access, codexKey].filter((s): s is string => !!s) };
  // an empty one of these two would hide the other
  if (plan ?? key) out.claude = plan ? { CLAUDE_CODE_OAUTH_TOKEN: plan } : { ANTHROPIC_API_KEY: key! };
  if (chatgpt) {
    try {
      const now = newest(chatgpt, existsSync(SIGN_IN_FILE) ? readFileSync(SIGN_IN_FILE, "utf8") : undefined);
      out.secrets.push(...new Set([...secretsIn(readSignIn(chatgpt)), ...secretsIn(now)]));
      if (isGood(now)) out.codex = { signIn: forAgents(now) };
    } catch {
      // The job before this one has said what is wrong with it. To somebody else it may still be good for something.
      out.secrets.push(chatgpt);
    }
  }
  out.codex ??= access ? { accessToken: access } : codexKey ? { env: { CODEX_API_KEY: codexKey } } : undefined;
  return out;
}

const passesOf = (id: string) => (existsSync(recordsOf(id).passes) ? readdirSync(recordsOf(id).passes) : []);

/** Takes out of a room what the next job looks at, by name: a link that an AI put there leads nowhere. `before`: the passes that were there already. */
function collect(room: string, id: string, to: string, secrets: readonly string[], before = new Set(passesOf(id))): void {
  const clean = (text: string) => secrets.reduce((t, s) => t.replaceAll(s, "(a sign-in, left out)"), text);
  const { state, queue, passes } = Object.fromEntries(Object.entries(recordsOf(id)).map(([what, dir]) => [what, path.join(room, inRepo(dir))]));
  if (![room, path.dirname(state), state].every(isFolder)) return;
  const take = (dir: string, name: string, most: number, as: string) => {
    if (!isFolder(dir)) return;
    const file = plainFile(path.join(dir, name), most);
    if ("why" in file) return void (file.why === "is not there" || console.log(id + ": " + name + " " + file.why + ", so it is left behind"));
    mkdirSync(path.dirname(path.join(to, as)), { recursive: true });
    writeFileSync(path.join(to, as), clean(file.text));
  };
  take(queue, "pending.jsonl", MOST.queue, "pending.jsonl");
  if (!isFolder(passes)) return;
  for (const name of readdirSync(passes).filter((n) => PASS_FOLDER.test(n) && !before.has(n)).slice(0, MOST.passes)) {
    mkdirSync(path.join(to, "passes", name), { recursive: true });
    take(path.join(passes, name), "report.md", MOST.report, "passes/" + name + "/report.md");
    take(path.join(passes, name), "result.json", MOST.result, "passes/" + name + "/result.json");
  }
}

/** How a pass ended, in words of ours. What its files and its program say is only compared with something. */
type End = "decided" | "undecided" | "usage limit" | "signed out" | "out of time" | "not begun";
export interface Ended extends Place {
  end: End;
  /** the minutes it had, and whether those were fewer than it may have, because the job had no more */
  minutes?: number;
  short?: boolean;
}
export function endOf(place: Place, dir: string, exit: number, said: string): End {
  const passes = path.join(dir, "passes");
  const names = isFolder(passes) ? readdirSync(passes).filter((n) => n.endsWith("-chain" + place.chain)) : [];
  if (names.some((n) => existsSync(path.join(passes, n, "report.md")))) return "decided";
  const status = names.map((n) => {
    try {
      return (JSON.parse(readFileSync(path.join(passes, n, "result.json"), "utf8")) as { status?: unknown } | null)?.status;
    } catch {
      return undefined;
    }
  });
  if (status.includes("signed out") || (!names.length && exit === 75 && /\bis signed out\b/.test(said))) return "signed out";
  if (status.includes("usage limit")) return "usage limit";
  if (status.includes("out of time")) return "out of time";
  return names.length ? "undecided" : "not begun";
}

/** Says on the page who could not work and why. Nothing here is text of an AI. */
export function report(all: readonly Ended[], closed: string | undefined): void {
  const of = (end: End, cli?: AgentDef["cli"]) => all.filter((e) => e.end === end && (!cli || e.agent.cli === cli));
  const names = (these: readonly Ended[]) => "**" + namesOf(these.map((e) => e.agent)) + "**";
  const lines: string[] = closed ? [closed] : [];
  for (const cli of ["claude", "codex"] as const) {
    const out = of("signed out", cli);
    if (out.length) lines.push(names(out) + " could not work: " + (cli === "claude" ? "Claude does not accept the sign-in. It has run out, or not all of it is in the secret. " : "ChatGPT does not accept the sign-in any more. ") + signIn[cli](true));
  }
  if (of("usage limit").length) lines.push(names(of("usage limit")) + " could not work: the AI plan has reached its limit for now. The next run tries again.");
  const late = of("out of time");
  for (const e of late) lines.push(names([e]) + " was not done on " + CHAIN_SHORT[e.chain] + " after " + e.minutes + " minutes" + (e.short ? ", and this run had no more time for it" : ", which is all that an agent may take") + ". So nothing is traded for it there. The next run tries again.");
  if (late.some((e) => !e.short)) lines.push(moreTime());
  for (const e of of("undecided")) lines.push(names([e]) + " did not come to a decision on " + CHAIN_SHORT[e.chain] + ", so nothing is traded for it there. The next run tries again.");
  for (const e of of("not begun")) lines.push(names([e]) + " could not begin on " + CHAIN_SHORT[e.chain] + ". The log of this job says why. The next run tries again.");
  if (lines.length) tell("### Not every agent could work\n\n" + lines.map((l) => "- " + l).join("\n"));
}

/** Puts the programs of the AIs that work in this run on GitHub's computer. What is not there afterwards, a pass says by itself. */
export async function tools(): Promise<number> {
  for (const cli of new Set(placesIn(process.env.PASSES).map((p) => p.agent.cli))) await getProgram(cli);
  return 0;
}

/** Runs the passes and puts what the agents decided into the folder `to`, a folder for each. Returns the exit code of the job. */
export async function research(to: string, temp: string, how: Building = {}): Promise<number> {
  // GitHub hands over no empty folder, and the next job would say in red at the top of the page that it is not there. Nobody reads this file.
  mkdirSync(to, { recursive: true });
  writeFileSync(path.join(to, "about.txt"), "What the agents of this run decided, a folder for each. The next job of the run takes from it what is in order.\n");
  const places = placesIn(process.env.PASSES);
  const until = Date.now() + MINUTES * 60_000;
  const having = signIns();
  having.secrets.forEach(hide);
  const ends: Ended[] = places.filter((p) => !having[p.agent.cli]).map((p) => ({ ...p, end: "signed out" }));
  let work = places.filter((p) => having[p.agent.cli]);
  let closed: string | undefined;
  if (work.length) {
    const rooms = makeRooms(byAgent(work).map((a) => a.agent.id), temp, how);
    // on a person's PC, where this is only tried, there are never any
    if (rooms.open !== undefined && (how.platform ?? process.platform) !== "win32") {
      console.log("The agents cannot be kept apart here: " + rooms.open + ".");
      flag("error", "GitHub's computer could not keep the agents apart. The log of this job says why.");
      // Without walls an AI can change what the others decide, and read all that this job knows. So only one of them may work,
      // and only where there is nothing to know but what it works with anyway.
      const alone = having.secrets.length === 1;
      work = alone ? work.filter((p) => p.agent === work[0].agent) : [];
      closed = alone
        ? "Only **" + work[0].agent.name + "** worked. GitHub's computer could not keep the agents apart, and then one could change what another decides."
        : "**No agent worked.** GitHub's computer could not keep the agents apart, and then one AI could read the sign-in of another. Until that is repaired, one agent can work alone, when there is only one sign-in among the secrets, and it is not `CODEX_AUTH_JSON`.";
      closed += " Tell whoever looks after the bot: the log of this job says why.";
    }
    const said = new Map<Place, { exit: number; text: string; minutes?: number; short?: boolean }>();
    await forEach(
      work,
      async (p) => {
        const set = Number(process.env.PASS_TIMEOUT_MIN) || PASS_MINUTES, minutes = Math.floor(Math.min(set, (until - Date.now()) / 60_000 - 5));
        const who = p.agent.name + " on " + CHAIN_SHORT[p.chain];
        if (minutes < 5) return void (console.log(who + ": not started, because there is no time left in this run"), said.set(p, { exit: 75, text: "" }));
        const dir = rooms.dir(p.agent.id).replaceAll("\\", "/");
        const task: Task = {
          env: {
            ...plainEnv(),
            ...(Object.fromEntries(Object.entries(process.env).filter(([k]) => SETTINGS.test(k))) as Record<string, string>),
            HOME: dir + "/home",
            USERPROFILE: dir + "/home",
            SEER_AGENT: p.agent.id,
            PASS_TIMEOUT_MIN: String(minutes),
            CYCLE_UNTIL: String(until), // the job before this one has looked after the list of markets
            // the program is the one of this job, and nobody in a room could put a newer one in its place
            ...(p.agent.cli === "claude" ? { ...having.claude, DISABLE_AUTOUPDATER: "1" } : { ...having.codex!.env, CODEX_HOME: dir + "/home/codex-" + p.chain }),
          },
          args: ["--agent", p.agent.id, "--chain", String(p.chain)],
          ...(p.agent.cli === "codex" ? { signIn: having.codex!.signIn, accessToken: having.codex!.accessToken } : {}),
        };
        console.log(who + " begins, and has " + minutes + " minutes");
        const child = rooms.start(p.agent.id, String(p.chain), JSON.stringify(task), minutes + 4);
        const heard = listen(child, who, having.secrets);
        const exit = (await ended(child)) ?? 1;
        console.log(who + " has ended (exit " + exit + ")");
        said.set(p, { exit, text: heard.end(), minutes, short: minutes < Math.floor(set) });
      },
      AT_ONCE,
    );
    for (const { agent } of byAgent(work)) {
      // One that has been turned against its owner can take away the rights on its folders. What the others decided is taken all the same.
      try {
        rooms.leave(agent.id);
        collect(rooms.dir(agent.id), agent.id, path.join(to, agent.id), having.secrets);
      } catch (e) {
        console.log(agent.name + ": what it left behind cannot be opened, so nothing of it is taken: " + inLog((e as Error).message));
      }
    }
    for (const p of work) {
      const { exit, text, minutes, short } = said.get(p)!;
      ends.push({ ...p, end: endOf(p, path.join(to, p.agent.id), exit, text), minutes, short });
    }
  }
  // All agents of one AI work with the same sign-in. Where one of them has come to a decision with it, it is accepted: another one that says
  // the opposite has some other trouble, or a web page has turned it, so that the person makes a new sign-in for nothing.
  const accepted = new Set(ends.filter((e) => e.end === "decided").map((e) => e.agent.cli));
  for (const e of ends) if (e.end === "signed out" && accepted.has(e.agent.cli)) e.end = "undecided";
  report(ends, closed);
  for (const e of ends) console.log(e.agent.name + " on " + CHAIN_SHORT[e.chain] + ": " + e.end);
  // Red, and GitHub writes to the person: when somebody has to do something, and when it is not known why nobody decided. A plan that
  // has reached its limit comes back by itself. What made it red stands at the top of the page.
  const out = (cli: AgentDef["cli"]) => ends.filter((e) => e.end === "signed out" && e.agent.cli === cli);
  for (const [cli, name] of [["claude", "Claude"], ["codex", "ChatGPT"]] as const) if (out(cli).length) flag("error", namesOf(out(cli).map((e) => e.agent)) + " could not work, because " + name + " does not accept the sign-in. This page says how to give the bot a new one.");
  if (closed || ends.some((e) => e.end === "signed out")) return 1;
  if (ends.some((e) => e.end === "decided") || ends.every((e) => e.end === "usage limit")) return 0;
  if (ends.every((e) => e.end === "out of time" || e.end === "usage limit")) flag("error", "No agent was done in time. The next run tries again. This page says how to give them more time.");
  else flag("error", "No agent came to a decision. The next run tries again. If that happens again, tell whoever looks after the bot.");
  return 1;
}
