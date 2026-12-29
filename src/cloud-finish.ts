/**
 * The last job of a run on GitHub, in which no AI works: it takes over what the agents decided (`take`), sends it from their wallets
 * within the limits (`send`) or asks the person (`ask`), saves the record in the copy and says on the page what was done.
 *
 * GitHub's computer is gone after the run, and so is everything that was not saved. A trade that nobody remembers would be spent
 * once more tomorrow, so the record goes out twice. Before anything is sent (`hold`) the copy gets the trades marked as begun, and
 * the most that they can spend counted as spent. Without that nothing is sent. Afterwards (`keep`) it gets what really happened
 * instead. If that fails, the first one stands: the next run spends less than it could, and sends nothing a second time.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { foundOut, holdingOn, sentBy, tradesOf } from "./agent-news.js";
import { walletAddress, walletOf } from "./agent-wallets.js";
import { AGENTS, type AgentDef } from "./agents.js";
import { ended } from "./child.js";
import { folder } from "./cloud-page.js";
import { branch, byAgent, code, flag, github, inLog, listen, page, placesIn, tell, type Place } from "./cloud-run.js";
import { save, type Saved } from "./cloud-save.js";
import { keyFor } from "./cloud-wallets.js";
import { CHAIN_SHORT, type ChainId } from "./config.js";
import { conversionsOf } from "./convert.js";
import { withoutKeys } from "./env.js";
import { direct } from "./launch.js";
import { dollars, spentLastDay, spentText } from "./limits.js";
import { holderOf, pause } from "./lock.js";
import { inRepo, recordsOf, ROOT, STOP_FILE } from "./paths.js";
import { queueOf, unsent, YES_HOURS, type Item } from "./queue-file.js";
import { savingsWords } from "./purse.js";
import { passesOf, RUN_LIMIT_MS } from "./records.js";
import { inScope, readScope } from "./scope.js";
import { botMode, limits } from "./settings.js";
import { notCollected, winnings } from "./won.js";
import { count, list } from "./words.js";

const env = process.env;
const passes = () => placesIn(env.PASSES);
const started = () => env.STARTED ?? "";
/** So many minutes after this job has begun to take over the trades, none is begun any more: the job itself has 75 (seer-bot.yml), one trade can take a quarter of an hour, and then the record has to be saved. */
const MINUTES = 45;

/** What the steps of this job tell those after them: when it began, and for the last one, which writes the page, how a program ended, by what it was. */
const NOTES = "finish.json";
function notes(temp: string): Record<string, number> {
  try {
    return JSON.parse(readFileSync(path.join(temp, NOTES), "utf8")) as Record<string, number>;
  } catch {
    return {}; // nothing was noted yet
  }
}
const note = (temp: string, what: string, code: number) => writeFileSync(path.join(temp, NOTES), JSON.stringify({ ...notes(temp), [what]: code }));

/** Runs one of this repository's commands for an agent. What it prints is in the log behind the agent's name. */
async function run(agent: AgentDef, args: string[], own: NodeJS.ProcessEnv, secrets: readonly string[] = [], about = ""): Promise<{ code: number; said: string }> {
  const [node, line] = direct(["run", "queue", "--", ...args]);
  const child = spawn(node, line, { cwd: ROOT, env: { ...own, SEER_AGENT: agent.id }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const heard = listen(child, agent.name + about, secrets);
  return { code: (await ended(child)) ?? 1, said: heard.end() };
}

// ---------------------------------------------------------------- what comes from the job of the AIs
/** Lets through the gate what the agents handed over (queue-import.ts). `folder`: what was downloaded, with a folder for each. */
export async function take(folder: string, temp: string): Promise<number> {
  // what a job tells the next is dropped without a word when GitHub finds a part of a secret in it
  if (!env.BOT_MODE || !(env.PASSES || env.COLLECT)) throw new Error("GitHub did not pass on what the first job of this run found out, so nothing was done. Tell whoever looks after the bot.");
  note(temp, "began", Date.now());
  // the job of the AIs always hands over a file that says what this is. Without it nothing has arrived, whatever they decided
  note(temp, "arrived", Number(existsSync(path.join(folder, "about.txt"))));
  // of these nobody has seen the end. This run finds out, and its page says it
  for (const { id } of AGENTS) for (const i of queueOf(id).pending()) if (i.startedAt) note(temp, "begun " + i.id, 1);
  // side by side: what one of them has handed over can take long to look at, and the others do not have to wait for it
  await Promise.all(
    byAgent(passes()).map(async ({ agent, chains }) => {
      const { code, said } = await run(agent, ["import", path.join(folder, agent.id), "--queued-since", started(), "--chains", chains.join(",")], withoutKeys(env));
      note(temp, "take " + agent.id, code);
      note(temp, "left out " + agent.id, Number(/^IMPORT .* (\d+) things? left out$/m.exec(said)?.[1] ?? 0));
    }),
  );
  // A trade waits for the person until its agent has decided again. When that one does not get so far, or rests, it is over all the same.
  // So is one in a market that has settled since, or was taken off the list: a yes to it would change nothing.
  const over = (i: Item): string => (!(Date.now() - Date.parse(i.createdAt) < YES_HOURS * 3600_000) ? "nobody answered it within " + YES_HOURS + " hours" : i.kind !== "unwind" && !inScope(i.chain, i.market)?.active ? "its market takes no new trades any more" : "");
  if (botMode() === "approve") for (const { id } of AGENTS) if (queueOf(id).pending().some(over)) queueOf(id).settle((i) => (over(i) ? unsent(i, "stale", over(i)) : undefined));
  return 0; // what the others decided is carried out all the same, and the last step says what was wrong
}

// ---------------------------------------------------------------- the record
const files = (id: string) => {
  const { queue } = recordsOf(id);
  return { ...queueOf(id), spent: path.join(queue, "spend.jsonl") };
};
/** What this run has written down, for all agents: their queues, what they spent, what they changed into the savings dollar, and the reports of this run. */
function record(): string[] {
  return AGENTS.flatMap(({ id }) => {
    const { pendingFile, executedFile, spent } = files(id);
    const now = passesOf(id, Date.parse(started()) || Date.now()).flatMap((p) => ["report.md", "result.json"].map((f) => path.join(p.dir, f)));
    return [pendingFile, executedFile, spent, conversionsOf(id), ...now].filter((f) => existsSync(f));
  }).map(inRepo);
}
const toCopy = (what: string): Saved => save("Seer bot: " + what + " (run of " + started().slice(0, 16).replace("T", " ") + " UTC)", record(), { branch: branch() });

/** Changes lines of a file: each that is in `by` becomes what it says there, or goes. What a save took in from GitHub meanwhile stays. */
function change(file: string, by: ReadonlyMap<string, string>): void {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  writeFileSync(file, lines.map((l) => by.get(l) ?? l).filter((l) => l.trim()).map((l) => l + "\n").join(""));
}

/** Saves, before anything is sent, that it may have been. Returns 1 when that did not work, and then nothing may be sent. */
export function hold(temp: string): number {
  const { maxTrade = 0, maxDaily = 0 } = limits();
  const at = new Date().toISOString();
  const undo: Array<() => void> = [];
  for (const { agent } of byAgent(passes())) {
    const { pending, pendingFile, spent } = files(agent.id);
    const now = pending().filter((i) => !i.startedAt && Date.parse(i.createdAt) >= Date.parse(started()));
    if (!now.length) continue;
    const begun = new Map(now.map((i) => [JSON.stringify(i), JSON.stringify({ ...i, startedAt: at })]));
    change(pendingFile, begun);
    undo.push(() => change(pendingFile, new Map([...begun].map(([before, after]) => [after, before]))));
    const most = Math.max(0, Math.min(now.filter((i) => i.kind !== "unwind").length * maxTrade, maxDaily - spentLastDay(Date.now(), agent.id)));
    if (!most) continue;
    const held = JSON.stringify({ at, chain: 0, market: "", route: "held for the trades of this run until they are written down", size: 0, usd: most });
    change(spent, new Map()); // a line that was cut off gets its end
    appendFileSync(spent, held + "\n");
    undo.push(() => change(spent, new Map([[held, ""]])));
  }
  const { why } = toCopy("what the agents decided");
  // here, and for the trades that go out now, only what really happened counts
  for (const back of undo) back();
  if (!why) return 0;
  note(temp, "hold", 1);
  flag("error", "GitHub did not take the bot's record, so nothing was sent.");
  tell("### Nothing was sent\n\nGitHub did not take the bot's record: " + code(why, 300) + ". Without it the next run would not know what this one has spent. The next run decides again.");
  return 1;
}

/**
 * When somebody presses "Cancel workflow" in the middle of a trade, GitHub ends the step that sends after ten seconds. What that has
 * started can work on until the job is over: each agent's program finishes the trade it is at, and how it ended belongs in the record.
 * Where it was ended as well, the record has the trade as begun, and no run sends it again.
 */
function untilNobodySends(): void {
  const sends = () => AGENTS.some(({ id }) => holderOf(path.join(recordsOf(id).queue, "execute.lock"), RUN_LIMIT_MS));
  // GitHub gives a cancelled job five minutes for all that is left to do
  for (let s = 0; s < 150 && sends(); s += 2) {
    if (!s) console.log("A trade is still under way. Waiting until it is done ...");
    writeFileSync(STOP_FILE, "");
    pause(2_000);
  }
}

/** Saves what really happened. */
export function keep(temp: string): number {
  untilNobodySends();
  const { why } = toCopy(botMode() === "approve" ? "what the agents decided" : "what the agents did");
  if (!why) return 0;
  flag("error", "The record of this run could not be saved in the copy.");
  tell("### The record could not be saved\n\nGitHub said: " + code(why, 300) + ". " + (botMode() === "approve" ? "So nobody can answer the trades of this run. The next run decides again." : notes(temp).hold ? "Nothing was sent, so only the reports of this run are missing, and the links to them lead nowhere." : "What was sent stands in the log of this job. To be on the safe side, the next run counts the most that these trades can have cost, and sends none of them again."));
  return 1;
}

// ---------------------------------------------------------------- sending
/** All that one agent does with its wallet on one chain. `own` has the key of that wallet. Returns how it ended (queue.ts, `execute`). */
async function trade(agent: AgentDef, chain: ChainId, looked: boolean, own: NodeJS.ProcessEnv, key: string): Promise<number> {
  const args = looked ? ["execute", "--yes", "--chain", String(chain), "--queued-since", started(), "--max-age-min", "150"] : ["redeem", "--yes", "--chain", String(chain)];
  return (await run(agent, args, own, [key, key.slice(2)], " on " + CHAIN_SHORT[chain])).code;
}
/** What to say of an end that is not a good one. */
const ENDS: Record<number, string> = {
  2: "Its wallet could not be used. The log of this job says why",
  3: "An older transaction of its wallet is still waiting on the network, and nothing new can be sent before that is through. The next run looks again. If it stays like this, open that wallet in a wallet app and cancel the transaction there",
  // the trade that was under way then may have been the last one
  5: "This run was stopped, or its time was up, before it was done. What it had not sent by then the next run decides again",
  8: "Something could not be read or sent just now. The next run tries again",
};
/** After these nobody has to do anything. */
const BY_ITSELF = [0, 5, 8];

/**
 * On one chain one agent after the other, as on a PC: they trade the same few markets, and these are thin. Of two that buy there at the same
 * moment the second is stopped in the middle, with complete sets and no bet, because the first has moved the price since it looked. Who has
 * queued least comes first, so that nobody's long queue keeps the others from leaving a position before the time is up. An agent works on one
 * chain at a time too, since it has one queue. Those that are not in each other's way work at the same time, also who has nothing to trade
 * there and only collects: GitHub counts the minutes.
 */
async function inTurn(places: readonly Place[], act: (p: Place) => Promise<void>): Promise<void> {
  const waiting = [...places], busy = new Set<AgentDef | ChainId>();
  const queued = ({ agent, chain }: Place) => queueOf(agent.id).pending().filter((i) => Number(i.chain) === chain).length;
  const needs = (p: Place) => (queued(p) ? [p.agent, p.chain] : [p.agent]);
  const next = async (): Promise<void> => {
    const [p] = waiting.filter((w) => !needs(w).some((x) => busy.has(x))).sort((a, b) => queued(a) - queued(b));
    if (!p) return;
    waiting.splice(waiting.indexOf(p), 1);
    const mine = needs(p);
    for (const x of mine) busy.add(x);
    const done = act(p).finally(() => {
      for (const x of mine) busy.delete(x);
      return next();
    });
    await Promise.all([done, next()]);
  };
  await next();
}

/** Sends the trades, and collects what was won. Each agent has the key of its own wallet, and no program the others' or the words they come from. */
export async function send(temp: string): Promise<number> {
  const stop = () => writeFileSync(STOP_FILE, ""); // each one finishes the trade it is at
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, stop); // somebody pressed "Cancel workflow"
  setTimeout(stop, Math.max(0, (notes(temp).began ?? Date.now()) + MINUTES * 60_000 - Date.now())).unref();
  let good = true;
  const places = [...passes(), ...placesIn(env.COLLECT)], keys = new Map(byAgent(places).map(({ agent }) => [agent, keyFor(agent.id)]));
  for (const [agent, key] of keys) if (!key) console.log(agent.name + " cannot send: the key of its wallet is not among the secrets any more.");
  await inTurn(places, async ({ agent, chain }) => {
    const key = keys.get(agent), looked = passes().some((p) => p.agent === agent && p.chain === chain);
    const end = key ? await trade(agent, chain, looked, { ...withoutKeys(env), PRIVATE_KEY: key, LIQUIDITY_SIGNER: "key" }, key) : 2;
    note(temp, "send " + agent.id + ":" + chain, end);
    if (!BY_ITSELF.includes(end)) good = false;
  });
  return good ? 0 : 1;
}

// ---------------------------------------------------------------- asking
const LABEL = "seer-bot";
/** GitHub takes 65,536 characters. */
const LONGEST = 60_000;
interface Issue {
  number: number;
  html_url: string;
  body: string | null;
}

/** What the person has won and only they can collect, a line for each market. Of a network that does not answer now the first job has seen that there is something. */
async function prizes(): Promise<string[]> {
  const all = await Promise.all(
    placesIn(env.COLLECT).map(async ({ chain }) => {
      const on = " on " + CHAIN_SHORT[chain];
      return await winnings(chain, walletAddress(env.LIQUIDITY_WALLET!)).then((l) => l.map((w) => "- " + code(w.name, 200) + on + ": about " + code(w.expected, 200)), () => ["- something" + on]);
    }),
  );
  const lines = all.flat();
  return lines.length > 30 ? [...lines.slice(0, 29), "- and in " + (lines.length - 29) + " more"] : lines;
}

/** Writes one issue with all trades that wait for the person, and what they have won and only they can collect, and closes the one of the run before. */
export async function ask(): Promise<number> {
  const bots = AGENTS.filter((a) => queueOf(a.id).pending().length);
  const n = bots.reduce((sum, a) => sum + queueOf(a.id).pending().length, 0);
  const won = await prizes(), open = (await github<Issue[]>("/issues?state=open&per_page=100&labels=" + LABEL)).told ?? [];
  const prize = "You have won something in markets that are over:\n\n" + won.join("\n") + "\n\nIt is not in your wallet " + code(env.LIQUIDITY_WALLET ?? "") + " yet.\n\n**To collect it:** on your computer, in " + folder() + ", type `npm run approve`. It asks you, and sends a yes to your browser wallet, where you confirm it. After that you can close this issue.\n";
  // one that tells of all this already. What was won since then gets a new one, because GitHub writes to the person only about that
  const known = !n && won.length ? open.find((i) => i.body?.startsWith("You have won something") && won.every((l) => i.body!.includes(l.replace("- something", "")))) : undefined;
  if (known) return tell("### You have won something\n\n[See it here](" + known.html_url + "). To collect it, type `npm run approve` on your computer, in " + folder() + "."), 0; // told once is enough
  // without a comment: closing it sends one message to the person already
  for (const old of open) await github("/issues/" + old.number, { method: "PATCH", body: { state: "closed", body: "**This is over.** The agents have looked again since. What waits now is in a newer issue, if anything does.\n\n" + (old.body ?? "") } });
  if (!n && !won.length) return 0;
  let text = !n ? prize : "The agents want to make **" + count(n, "trade") + "** from your wallet " + code(env.LIQUIDITY_WALLET ?? "") + ". Nothing is sent without your yes.\n\n**To answer:** on your computer, in " + folder() + ", type `npm run approve`. It asks you about each trade, and sends a yes to your browser wallet, where you confirm it.\n\nThese wait until the next run, which decides again at the prices of then. A trade is not offered any more when its market has moved by more than 2 points, or after 12 hours.\n" + (won.length ? "\nYou have also won something in markets that are over, and `npm run approve` offers you to collect it, too:\n\n" + won.join("\n") + "\n" : "");
  for (const a of bots) {
    const [node, line] = direct(["run", "queue", "--", "note"]);
    const r = spawnSync(node, line, { cwd: ROOT, encoding: "utf8", env: { ...withoutKeys(env), SEER_AGENT: a.id }, windowsHide: true, timeout: 5 * 60_000 });
    if (r.status !== 0) console.log(a.name + ": its trades could not be described: " + inLog((r.stderr ?? "").trim().split("\n")[0]));
    const more = "\n## " + a.name + "\n\n" + ((r.stdout ?? "").trim() || count(queueOf(a.id).pending().length, "trade") + ", which `npm run approve` shows.") + "\n";
    text += text.length + more.length < LONGEST ? more : "\n## " + a.name + "\n\n" + count(queueOf(a.id).pending().length, "trade") + ", which `npm run approve` shows. There is no room for them here.\n";
  }
  await github("/labels", { method: "POST", body: { name: LABEL, color: "7d33ff", description: "Trades that wait for your yes" } }); // from the second time on it is there
  const wait = n ? count(n, "trade") + (n === 1 ? " waits" : " wait") + " for your yes" : "You have won something";
  const make = (more: object) => github<Issue>("/issues", { method: "POST", body: { title: "Seer bot: " + wait[0].toLowerCase() + wait.slice(1), body: text, labels: [LABEL], ...more } });
  // GitHub always writes to the person an issue is given to. A copy that belongs to an organisation has no such person.
  let made = await make({ assignees: [env.GITHUB_REPOSITORY_OWNER] });
  if (!made.told) made = await make({});
  tell("### " + wait + "\n\n" + (made.told ? "[See " + (n > 1 ? "them" : "it") + " here](" + made.told.html_url + "). " : "GitHub did not make the issue that lists " + (n > 1 ? "them" : "it") + ": " + code(made.why!, 200) + ". Issues can be turned off in the [Settings](" + page.settings() + ") of a copy, under Features. ") + (n ? "To answer" : "To collect it") + ", type `npm run approve` on your computer, in " + folder() + ".");
  if (made.told) return 0;
  // red, because GitHub then writes to the person after all
  flag("error", wait + ", and GitHub did not make the issue that says so.");
  return 1;
}

// ---------------------------------------------------------------- the page
/** What became of an agent on one chain in this run. */
function did({ agent, chain }: Place, ends: Record<string, number>): string {
  const last = passesOf(agent.id, Date.parse(started())).filter((p) => p.chain === chain && p.report).pop();
  const looked = passes().some((p) => p.agent === agent && p.chain === chain);
  const said = last ? "looked, and " + (list(tradesOf(agent.id, path.basename(last.dir))) || "found no trade worth making") + ". [Its report](" + page.file(inRepo(path.join(last.dir, "report.md"))) + ")" : looked ? (ends["take " + agent.id] ? "what it decided could not be read. The log of this job says why" : ends.arrived === 0 ? "nothing that it decided has arrived here, so nothing new is traded. The next run decides again" : "did not come to a decision this time") : "";
  const end = ends["send " + agent.id + ":" + chain];
  const all = [said, end ? (ENDS[end] ?? "Not everything could be sent. The log of this job says why") : ""].filter(Boolean);
  const sent = last ? sentBy(agent.id, path.basename(last.dir)).map((t) => "\n  - " + code(t.what, 400) + (t.usd ? ", " + dollars(t.usd) : "") + (t.half ? ", only half done" : "")) : [];
  return all.length ? CHAIN_SHORT[chain] + ": " + all.join(". ") + sent.join("") : "";
}

/** Says what each agent did and what it has now. Ends with 1 when a person has to do something, because GitHub then writes to them. */
export async function summary(temp: string): Promise<number> {
  const ends = notes(temp);
  const parts: string[] = [];
  // where the person collects it themselves, `ask` has said so
  const collects = botMode() === "budget" ? placesIn(env.COLLECT) : [];
  for (const { agent, chains } of byAgent([...passes(), ...collects])) {
    const lines = chains.map((chain) => did({ agent, chain }, ends)).filter(Boolean);
    const left = ends["left out " + agent.id];
    // with several agents that read the open web this happens, and whoever reads it must not think that something is wrong with their money
    if (left) lines.push(count(left, "thing") + " that it handed over " + (left === 1 ? "was" : "were") + " not in order and left out: nothing came of " + (left === 1 ? "it" : "them") + ", and you need not do anything. The log of this job says what was wrong");
    for (const t of foundOut(agent.id, started(), (id) => !!ends["begun " + id])) lines.push("an earlier run did not see the end of this trade on " + CHAIN_SHORT[t.chain as ChainId] + ": " + code(t.what, 400) + (t.usd ? ", " + dollars(t.usd) : "") + ". " + t.became);
    const won = queueOf(agent.id).executed().filter((e) => e.kind === "redeem" && e.status === "done" && e.executedAt >= started());
    // the note of each says of which market, and how much: "Will it rain?: about 21.8378 sDAI to collect"
    if (won.length) lines.push("collected what it had won in " + count(won.length, "market") + won.map((e) => "\n  - " + code((e.note ?? e.market).replace(/ to collect$/, ""), 400)).join(""));
    const wallet = botMode() === "budget" ? walletOf(agent.id) : undefined;
    if (wallet) {
      const now = await Promise.all(
        [...new Set([...chains, ...readScope().map((e) => e.chain)])].map(async (chain) => {
          try {
            const { has, needs, trouble } = await holdingOn(chain, wallet, agent.id);
            return has.length || needs ? CHAIN_SHORT[chain] + ": " + (list(has) || "nothing") + (needs ? ". " + needs : "") + (trouble ? ". " + trouble : "") : "";
          } catch {
            return CHAIN_SHORT[chain] + ": did not answer";
          }
        }),
      );
      lines.push("has now, in " + code(wallet) + ": " + (now.filter(Boolean).map((t) => code(t, 400)).join("; ") || "nothing"));
      lines.push(spentText(agent.id));
    }
    // it has tried by now
    const missed = await Promise.all((wallet ? chains : []).map((chain) => notCollected(chain, wallet!, agent.name, "If that did not work, the log of this job says why. The next run tries again.").catch(() => undefined)));
    lines.push(...missed.flatMap((says) => (says ? [code(says, 400)] : [])));
    parts.push("**" + agent.name + "**\n" + lines.map((l) => "- " + l).join("\n"));
  }
  if (parts.length) tell("### What the agents did\n\n" + [...parts, savingsWords(parts.join("\n"))].filter(Boolean).join("\n\n"));
  const unread = byAgent(passes()).some(({ agent }) => ends["take " + agent.id]);
  if (unread) flag("error", "What an agent decided could not be read. The log of this job says why.");
  const lost = passes().length > 0 && ends.arrived === 0;
  if (lost) flag("error", "Nothing that the agents decided has arrived in the last job of this run, so nothing new was traded. The next run decides again. If that happens again, tell whoever looks after the bot.");
  if (env.TROUBLE?.trim()) flag("error", env.TROUBLE);
  return unread || lost || env.TROUBLE?.trim() ? 1 : 0;
}
