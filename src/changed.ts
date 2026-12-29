/**
 * What only the person changes: the settings, the list of markets, the wallets of the agents, the bot's own program, and the texts that every AI reads before it
 * works. An AI that trades can write into every file that they can. A confused one may raise a limit that is in its way or repair what it takes for a fault, and
 * one that a web page has fooled may add a market. That is noticed here. A program that sets out to get round this is not held up by it.
 *
 * Three looks, each at what is different from how it was before:
 *  - After an AI was at work (beforeAi, afterAi): a change stops the bot, and nothing that this AI has decided is sent.
 *  - The same for an AI that was cut off, by npm stop, by a power cut or because it has ended its own runner, so that nobody has looked (afterCutOff). It is made
 *    up for before anything goes on: a round, the next AI, a trade, npm start, and at the end of npm stop, after which people update the bot.
 *  - When a round begins, and at npm start (whatChanged): the person is told what has changed in between, once.
 * What counts as a change is the same for all three, and stands in one place: changes().
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AGENTS } from "./agents.js";
import { AGENT, writtenInEnv } from "./env.js";
import { alive, replaceFile, withLock } from "./lock.js";
import { notify } from "./notify.js";
import { inRepo, recordsOf, ROOT, STOP_FILE } from "./paths.js";
import { queueOf, unsent } from "./queue-file.js";
import { noteResult, RUN_LIMIT_MS } from "./records.js";
import { list } from "./words.js";

// ---------------------------------------------------------------- what is looked at
const LIMITS = ["MAX_TRADE", "MAX_DAILY", "BANKROLL_MAX", "MIN_TRADE"], PROGRAM = "the bot's own program";
/** tsconfig.json can name another file for a package, and .npmrc one that npm loads into every command. */
const FOLDERS = ["src", "scripts"], CODE = ["package.json", "tsconfig.json", ".npmrc", ...FOLDERS];
/** What one AI has written there would be told to all of them, round after round. */
const TEXTS = ["PASS.md", "AGENTS.md", "skills", ".claude/skills"];
/**
 * What Claude Code and Codex read by themselves where they find it, hooks included. The bot comes with none of these, so each is told by its own name.
 * Not .claude/settings.local.json: Claude Code itself writes into that one when its person allows it something in this folder.
 */
const READ_TOO = ["CLAUDE.md", "CLAUDE.local.md", ".mcp.json", ...["CLAUDE.md", "AGENTS.md", "rules", "agents", "commands", "settings.json"].map((f) => ".claude/" + f), "AGENTS.override.md", ".agents", ".codex"];
const PLACES = ["markets.json", ...AGENTS.map((a) => "agents/" + a.id + "/agent.json"), ...CODE, ...TEXTS, ...READ_TOO];
const isIn = (places: string[], name: string): boolean => places.some((p) => name === p || name.startsWith(p + "/"));
const isLimit = (name: string): boolean => LIMITS.includes(name);
const isFile = (name: string): boolean => /[./]/.test(name);

/** How all of it was at a moment: each setting and each file by its name. The limits stand there as they are, everything else as a fingerprint, because an endpoint may have a password in it. */
interface Look {
  at: number;
  all: Record<string, string>;
}
/** Git changes the ends of the lines when it puts a file back, and the text is still the same. */
const kept = (name: string, value: string): string => (isLimit(name) ? value : createHash("sha256").update(value.replaceAll("\r\n", "\n")).digest("hex").slice(0, 16));
/** Another program has it open, or this Windows account may not read it. */
const UNREAD = "?";
/** A file, or all that are in a folder. A link is not followed: it can lead to nowhere, in a circle or through the whole disk. */
function readInto(all: Look["all"], name: string): void {
  const at = path.join(ROOT, name);
  try {
    const is = lstatSync(at, { throwIfNoEntry: false });
    if (is?.isSymbolicLink()) all[name] = kept(name, "a link to " + readlinkSync(at));
    else if (is?.isDirectory() && path.basename(name) !== "node_modules") for (const inside of readdirSync(at)) readInto(all, name + "/" + inside);
    else if (is) all[name] = kept(name, is.isFile() && is.size < 5e6 ? readFileSync(at, "utf8") : is.size + " " + is.mtimeMs);
  } catch {
    all[name] = UNREAD;
  }
}
/**
 * Undefined when the settings cannot be read. `env`: a limit that Windows sets for every program counts instead of the one in .env. Without it only the files
 * count, because a program that has read .env at its beginning still has the old values in its own environment.
 */
function look(env: NodeJS.ProcessEnv = {}): Look | undefined {
  const at = Date.now(), all: Look["all"] = {};
  try {
    const set = { ...(existsSync(path.join(ROOT, ".env")) ? writtenInEnv() : {}), ...Object.fromEntries(LIMITS.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]!]]))) };
    for (const [name, value] of Object.entries(set)) all[name] = kept(name, value);
  } catch {
    return undefined;
  }
  for (const name of PLACES) readInto(all, name);
  return { at, all };
}
/** For a pass, which can wait a little: a virus scanner or an editor can have a file open just then. */
export async function asItIs(patienceMs = 20_000): Promise<Look | undefined> {
  for (const since = Date.now(); ; await new Promise((r) => setTimeout(r, 1_000))) {
    const now = look();
    if ((now && !Object.values(now.all).includes(UNREAD)) || Date.now() - since > patienceMs) return now;
  }
}

// ---------------------------------------------------------------- the record
/** An AI that is at work, and how everything was before it began. */
interface Pass extends Look {
  agent?: string;
  name: string;
  pid: number;
}
/** How everything was when a round or npm start looked the last time, and what has to be known besides. */
interface Seen extends Look {
  /** the files in FOLDERS that came with the bot, also those that are gone by now */
  own: string[];
  /** what the person's own commands have written, and when */
  written: Record<string, { at: number; value: string }>;
  /** the passes that nobody has looked at yet since their AI began, by their folders */
  passes: Record<string, Pass>;
}
const SEEN = path.join(recordsOf(undefined).passes, "seen.json");
function seen(): Seen | undefined {
  try {
    const s = JSON.parse(readFileSync(SEEN, "utf8")) as Seen;
    return Array.isArray(s.own) && s.all && s.written && s.passes ? s : undefined;
  } catch {
    return undefined; // nobody has looked yet
  }
}
/** Changes the record. Without one nothing happens, unless `first` says how everything is now. False when it cannot be written. */
function note(change: (s: Seen) => void, first?: Look): boolean {
  try {
    const begun = first && !seen() ? firstLook(first) : undefined;
    withLock(SEEN, () => {
      const s = seen() ?? begun;
      if (!s) return;
      change(s);
      replaceFile(SEEN, JSON.stringify(s, null, 2) + "\n");
    });
    return true;
  } catch {
    return false;
  }
}
/**
 * What lies there at the first look came with the bot. Only what is new to Git did not, as long as Git finds nothing else changed: an AI has left it there under a
 * version that did not look yet. Where there is no Git, all of it is taken for the bot's own.
 */
function firstLook(now: Look): Seen {
  const git = spawnSync("git", ["status", "--porcelain", "-z", "--untracked-files=all", "--", ...CODE], { cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: 10_000 });
  const found = (git.stdout ?? "").split("\0").filter(Boolean), helpers = found.every((line) => line.startsWith("?? ")) ? found.map((line) => line.slice(3)) : [];
  return { ...now, own: Object.keys(now.all).filter((name) => isIn(FOLDERS, name) && !helpers.includes(name)), written: {}, passes: {} };
}

/**
 * For the person's own commands: does `write`, and notes that these new texts are from them. `was`: what stands there now. What is the same is not theirs: npm
 * start writes down every setting as it finds it, also a limit that an AI has just raised. Nor is a file into which somebody else has written since the last look:
 * their market is added to the list, and what the other one did there is still told.
 */
export function known(values: Record<string, string>, was: Record<string, string | undefined>, write: () => void): void {
  const s = seen();
  if (!s) return write();
  const theirs = Object.entries(values).filter(([name, value]) => {
    const found = was[name], by = s.written[name], last = by && by.at > s.at ? by.value : s.all[name];
    return value !== found && (!isFile(name) || last === (found === undefined ? undefined : kept(name, found)));
  });
  const noteIt = () => theirs.length && note((s) => theirs.forEach(([name, value]) => (s.written[name] = { at: Date.now(), value: kept(name, value) })));
  // before and after, so that a look that falls in between does not take it for somebody else's
  noteIt();
  write();
  noteIt();
}

// ---------------------------------------------------------------- the rule
/**
 * These work without being asked for. Node looks for packages in the folder beside the program first, and a package.json there says how it takes the files around it.
 * Claude Code and Codex read such texts when they look into the folder.
 */
const LOADED_BY_ITSELF = /^src\/(package\.json|node_modules)$|\/(CLAUDE|AGENTS)(\.\w+)?\.md$|\/\.claude\//;
/** In a folder of the bot's program, and did not come with it. */
const isHelper = (name: string, own: string[]): boolean => isIn(FOLDERS, name) && !own.includes(name) && !LOADED_BY_ITSELF.test(name);
/**
 * THE RULE. Everything counts that is not as it was before, except:
 *  - What the person has changed since then with a command of the bot (known). A change by hand while an AI is at work cannot be told apart from one of the AI.
 *  - A helper: a file that somebody has put beside the bot's program. AIs do that, and improve it the next day. Nobody loads it as long as the bot's own files are
 *    as they were, and when one of those is not, that one counts.
 * What came with the bot is its own for good, also when it is deleted and put back. A newer version brings new files, and these are told from helpers by coming
 * together with a change of the bot's own (whatChanged).
 */
function changes(before: Look, now: Look, { own, written }: Seen): string[] {
  return differing(before, now).filter((name) => {
    const by = written[name], theirs = !!by && by.at >= before.at && by.value === now.all[name];
    return before.all[name] !== UNREAD && !theirs && !isHelper(name, own);
  });
}
const differing = (before: Look, now: Look): string[] => [...new Set([...Object.keys(before.all), ...Object.keys(now.all)])].filter((name) => before.all[name] !== now.all[name]);

// ---------------------------------------------------------------- how it is said
/** The limits first and with their figures, then the files. */
const rank = (name: string): number => (isLimit(name) ? 0 : isFile(name) || name === PROGRAM ? 1 : 2);
function inWords(names: string[], before: Look, now: Look): string {
  const said = [...new Set(names.map((name) => (now.all[name] === UNREAD ? name + ", which cannot be read now" : isIn([...CODE, ...TEXTS], name) ? PROGRAM : name)))].sort((a, b) => rank(a) - rank(b)).map((name) => name + (isLimit(name) ? " from " + (before.all[name] || "nothing") + " to " + (now.all[name] || "nothing") : ""));
  return list(said.length > 5 ? [...said.slice(0, 5), said.length - 5 + " more"] : said);
}
/** How a person puts something back that they have not changed. Without its -u git stash leaves a new file where it is. The settings, the wallets and the records are not in git, so it leaves them alone. npm run setup has no question for the smallest trade. */
const BACK: Array<[RegExp, string]> = [[/MAX_TRADE|MAX_DAILY|BANKROLL_MAX/, "The limits: npm run setup"], [/MIN_TRADE/, "MIN_TRADE: change its line in the file .env"], [/markets\.json/, "The list of markets: npm run markets"], [new RegExp(PROGRAM), "The program: git stash -u"], [new RegExp(READ_TOO.join("|").replaceAll(".", "\\.")), "A file that you do not know: delete it"]];
const wayBack = (change: string): string[] => BACK.flatMap(([what, how]) => (what.test(change) ? [how] : []));

/**
 * Stops the bot for such a change, and returns what the person has to know. Every program that is started next would go by it, the one that sends the trades
 * first of all. The reason stands in the sign as well, because a notification is easily missed.
 */
export function stopFor(change: string, name: string): string {
  const says = ["While " + name + " was at work this has changed: " + change, "So nothing of what it decided is sent, and the bot is stopped", "If that was you, type: npm start", "If not, put it back before that", ...wayBack(change)].join(". ");
  try {
    writeFileSync(STOP_FILE, new Date().toISOString() + "\n" + says + "\n");
  } catch {
    /* on a full disk the file is there all the same, without its text */
  }
  return says;
}
/** Why the bot has stopped itself; undefined when a person has stopped it. */
export function whyStopped(): string | undefined {
  try {
    // only what the bot writes there itself: other programs can write into this file as well
    return /^While [^\p{Cc}]+ was at work this has changed: [^\p{Cc}]+$/mu.exec(readFileSync(STOP_FILE, "utf8"))?.[0];
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- the three looks
/** For a pass, right before its AI begins. Undefined when it must not: then nobody could say afterwards what that has changed. `dir`: the folder of the pass. */
export async function beforeAi(dir: string, name: string): Promise<Pass | undefined> {
  const now = await asItIs(), pass = now && { agent: AGENT, name, pid: process.pid, ...now };
  return pass && note((s) => void (s.passes[inRepo(dir)] = pass), now) ? pass : undefined;
}

/**
 * When that AI has ended, however it did. When it has changed something the bot is stopped, what it had queued is filed unsent, and its pass is set aside, so
 * that it runs again when the person has started the bot again within the same round. Returns what the person has to know; undefined when all is as it was.
 */
export async function afterAi(dir: string, pass: Pass): Promise<string | undefined> {
  const now = await asItIs(), names = now ? changes(pass, now, seen() ?? firstLook(pass)) : [];
  const looked = (more?: (s: Seen) => void) => note((s) => (delete s.passes[inRepo(dir)], more?.(s)));
  if (now && !names.length) {
    // helpers stay helpers when a newer version of the bot comes: only what has changed together with it is its own then
    looked((s) => differing(pass, now).filter((name) => isHelper(name, s.own)).forEach((name) => (s.all[name] = now.all[name])));
    return undefined;
  }
  const change = now ? inWords(names, pass, now) : ".env, which cannot be read now", says = stopFor(change, pass.name);
  queueOf(pass.agent).settle((q) => (q.pass === path.basename(dir) ? unsent(q, "stale", "changed while this pass was at work: " + change) : undefined));
  if (existsSync(dir)) noteResult(dir, { setAsideAt: new Date().toISOString(), setAsideBecause: change });
  looked();
  notify("Seer bot: stopped", says);
  return says;
}

/** The same for every pass whose runner is gone and that nobody has looked at. */
export async function afterCutOff(): Promise<string | undefined> {
  let says: string | undefined;
  for (const [dir, pass] of Object.entries(seen()?.passes ?? {})) if (!alive(pass.pid) || Date.now() - pass.at > RUN_LIMIT_MS) says = (await afterAi(path.join(ROOT, dir), pass)) ?? says;
  return says;
}

/** What is different since a round or npm start has looked the last time, for the person; undefined when nothing is. */
export function whatChanged(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const now = look(env);
  if (!now) return undefined; // another program has the settings open: the next round looks again
  let says: string | undefined;
  note((s) => {
    for (const name of Object.keys(now.all)) if (now.all[name] === UNREAD && s.all[name]) now.all[name] = s.all[name]; // so does it for these
    const names = changes(s, now, s), change = inWords(names, s, now);
    if (names.length) says = ["Since the last round this has changed: " + change, "If that was not you, type: npm stop", "Then put it back", ...wayBack(change)].join(". ");
    // a newer version of the bot, or something that was built into it: what has come along with that is its own from now on
    if (names.some((name) => isIn(CODE, name))) s.own = [...new Set([...s.own, ...differing(s, now).filter((name) => isIn(FOLDERS, name))])];
    Object.assign(s, now);
  }, now);
  return says;
}
