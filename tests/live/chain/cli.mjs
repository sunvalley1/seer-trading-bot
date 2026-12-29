/**
 * The test chain from the command line: Ethereum, Optimism, Gnosis and Base as they are at this moment, going on only on this
 * PC, and on them a copy of the bot with a throwaway wallet. What the bot sends is carried out by the real contracts and markets
 * and stays here. No money moves, and nothing signed leaves this PC.
 *
 *   node tests/live/chain/cli.mjs start --chain 100 --cash 50 --gas 1
 *
 * makes one, with a bot that has 50 sDAI and 1 xDAI, and prints a number. That number is the first word of every other command
 * (<n> below). Several can be there at once. One ends with `stop`, or after three hours without a question.
 *
 *   <n> run trade <market> --chain 100 --outcome 0 --route split --size 3 --yes --expect-account me
 *                                       what `npm run trade -- ...` does in the bot's folder; `me` is its wallet
 *         --minutes 30                  before the command's name: how long it may take, instead of 15 minutes
 *         --answers y,n [--refuses 2]   the same place: what a person types at each question, and which confirmation is refused in
 *                                       the browser wallet; for a bot started with --env BOT_MODE=approve --env PRIVATE_KEY=
 *   <n> show                            everything that was sent, in words, and what the wallets have
 *   <n> settle <market> <answer>        the oracle answers and the market pays. The answer is a position counted from 0 or a name;
 *                                       "0,3" for a market with several winners; "42.5" or "10,20,30" for numbers; invalid; "too soon"
 *         --wait                        let the oracle's days go by; without it no time passes
 *         --answer-only | --leave-open  stop after the answer | when it is final and nobody has told the market yet
 *         --parents                     first settle the markets above so that this one counts
 *   <n> jump 3h                         the clock goes on: 90s, 30m, 3h, 2d
 *   <n> fund me --cash 20 --gas 0.01 --chain 10       more money, or money on another chain; also --token <address> [--from <holder>]
 *   <n> give me <market> --outcomes 0,2 --amount 5    outcome tokens, really minted; "all" for complete sets
 *   <n> fault <kind> [--tx 2]           what goes wrong with the second transaction from now (without --tx, the next):
 *         stuck, late --seconds 60, no-receipt [--seconds 60], revert, lost [--times 1], known, kill, kill-all
 *   <n> fault refuse|lag [--host drpc] [--method eth_call] [--times 3] [--seconds 7200]     an endpoint that refuses or is behind
 *   <n> calm                            no more faults: what was stuck is mined
 *   <n> gasprice 5 --chain 1            what one gas costs from now on, in gwei
 *   <n> as <from> <to> "transfer(address,uint256)" me 1000000          any call from any address, without a signature
 *   <n> read <contract> "balanceOf(address) returns (uint256)" me      what a contract answers here
 *   <n> bot --chain 10 --cash 20 --gas 0.01     a second bot with its own wallet: `run --bot 2 ...`; `me2` is its wallet everywhere
 *   <n> stop
 *
 * --chain is 100 at `start` unless you say otherwise, and after that the chain named there. Settings of the bot: --env
 * MAX_TRADE=10, at `start`, `bot` or `run` (before the command's name), as often as you like; `--env PRIVATE_KEY=` takes one
 * away. The queue takes only the markets of the bot's list: --env PASS_MARKET_LIST_100=<market>,<market> puts them there. A pass
 * needs an AI: --env PASS_COMMAND="node <file>" puts a script of yours in its place. --code <folder> at `start` tests the code of
 * another working copy. --at 100:<block> at `start` goes on from an older block. server.ts says what each fault does.
 */
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SWITCHES = ["wait", "answer-only", "leave-open", "parents"];
const VALUES = ["chain", "cash", "gas", "token", "from", "env", "code", "at", "bot", "minutes", "answers", "refuses", "outcomes", "amount", "tx", "seconds", "times", "host", "method", "value"];
const fail = (why) => {
  console.error(why);
  process.exitCode = 1;
};

/** Words and --options; what comes after the name of a command to run belongs to that command. */
function read(args, stopAtWord) {
  const words = [];
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const name = /^--([a-z-]+)$/.exec(args[i])?.[1];
    if (!name) {
      words.push(args[i]);
      if (stopAtWord) return { words: [...words, ...args.slice(i + 1)], options };
    } else if (SWITCHES.includes(name)) options[name] = true;
    else if (!VALUES.includes(name)) throw new Error("There is no --" + name + " here. Without any word, this prints what there is.");
    else if (args[++i] === undefined) throw new Error("--" + name + " needs a value.");
    else (options[name] ??= []).push(args[i]);
  }
  return { words, options };
}
const one = (o, name) => o[name]?.at(-1);
const count = (o, name) => {
  if (!o[name]) return undefined;
  if (!(Number(one(o, name)) > 0)) throw new Error("--" + name + " takes a number, such as 2.");
  return Number(one(o, name));
};
const pairs = (list, sign) =>
  Object.fromEntries(
    (list ?? []).map((x) => {
      if (x.indexOf(sign) < 1) throw new Error('"' + x + '" lacks its "' + sign + '".');
      return [x.slice(0, x.indexOf(sign)), x.slice(x.indexOf(sign) + 1)];
    }),
  );
const money = (o) => ({ cash: one(o, "cash"), gas: one(o, "gas"), token: one(o, "token"), from: one(o, "from") });
const chainIn = (o) => (o.chain ? Number(one(o, "chain")) : null);
const newBot = (o) => ({ chain: chainIn(o), ...money(o), env: pairs(o.env, "="), ...(o.code ? { code: path.resolve(one(o, "code")) } : {}) });
const seconds = (x) => {
  const [, n, unit = "s"] = /^(\d+(?:\.\d+)?)([smhd])?$/.exec(x ?? "") ?? [];
  if (!n) throw new Error("Say how far: 90s, 30m, 3h or 2d.");
  return Number(n) * { s: 1, m: 60, h: 3600, d: 86400 }[unit];
};

async function start(args) {
  const { options: o } = read(args);
  const wanted = { ...newBot(o), chain: chainIn(o) ?? 100, at: pairs(o.at, ":") };
  const folder = mkdtempSync(path.join(os.tmpdir(), "seer-test-chain-"));
  const log = openSync(path.join(folder, "log.txt"), "a");
  const root = path.join(here, "..", "..", "..");
  const child = spawn(process.execPath, ["--import", pathToFileURL(path.join(root, "node_modules", "tsx", "dist", "loader.mjs")).href, path.join(here, "server.ts"), JSON.stringify({ ...wanted, log: folder })], { cwd: root, detached: true, windowsHide: true, stdio: ["ignore", log, log, "ipc"] });
  const said = await new Promise((done) => child.on("message", done).on("exit", (code) => done({ error: "It ended at once (exit code " + code + "):\n" + readFileSync(path.join(folder, "log.txt"), "utf8") })));
  closeSync(log);
  if (said.error) {
    child.once("exit", () => rmSync(folder, { recursive: true, force: true }));
    return fail(said.error);
  }
  child.disconnect();
  child.unref();
  console.log(new URL(said.url).port + "\n  wallet  " + said.address + "\n  folder  " + said.folder + "\n  stop it with: node " + path.relative(process.cwd(), fileURLToPath(import.meta.url)) + " " + new URL(said.url).port + " stop");
}

const whole = async (answer) => (await answer.toArray()).join("");
/** Not with fetch: that one gives up when nothing comes for five minutes, and a command may be quiet for longer. */
async function ask(n, route, body) {
  const answer = await new Promise((done, fail) => http.request({ host: "127.0.0.1", port: n, path: route, method: "POST" }, done).on("error", fail).end(JSON.stringify(body))).catch(() => {
    throw new Error("No test chain answers at " + n + ". It was stopped, or ended after three hours without a question.");
  });
  answer.setEncoding("utf8");
  if (answer.statusCode !== 200) throw new Error(await whole(answer));
  return answer;
}

/** How many words a command needs behind its name, and what they are. */
const NEEDS = {
  settle: [2, "<market> 0, or instead of 0 a name, a number, invalid or \"too soon\""],
  fund: [1, "me --cash 20"],
  give: [2, "me <market> --outcomes all --amount 5"],
  fault: [1, "stuck --tx 2"],
  gasprice: [1, "5"],
  as: [3, "<from> <to> \"transfer(address,uint256)\" me 1000000"],
  read: [2, "<contract> \"balanceOf(address) returns (uint256)\" me"],
};

async function command(n, what, args) {
  const tell = async (name, ...values) => JSON.parse(await whole(await ask(n, "/do", { what: name, args: values })));
  if (what === "run") {
    const { words: [name, ...rest], options: o } = read(args, true);
    if (!name) throw new Error("Say which command to run: run trade <market> ...");
    let end = "";
    const text = await ask(n, "/run", { number: count(o, "bot"), name, args: rest, env: pairs(o.env, "="), minutes: count(o, "minutes"), answers: one(o, "answers")?.split(","), refuses: count(o, "refuses") });
    for await (const part of text) {
      const cut = end ? 0 : part.indexOf("\0");
      if (cut > 0 || (cut < 0 && !end)) process.stdout.write(cut < 0 ? part : part.slice(0, cut));
      if (cut >= 0) end += part.slice(cut);
    }
    const { status, seconds: took } = end ? JSON.parse(end.slice(1)) : { status: null, seconds: 0 };
    console.log("[" + (status === null ? "it took too long and was ended; --minutes gives it more time" : "exit code " + status) + ", " + Math.round(took) + " s]");
    process.exitCode = status ?? 1;
    return;
  }
  const { words: w, options: o } = read(args);
  const chain = chainIn(o);
  const [least, how] = NEEDS[what] ?? [0];
  if (w.length < least) throw new Error("Something is missing. It goes like this: " + what + " " + how);
  switch (what) {
    case "show":
      return console.log(await tell("show"));
    case "settle": {
      const pays = await tell("settle", chain, w[0], w[1], { wait: o.wait, answerOnly: o["answer-only"], leaveOpen: o["leave-open"], parents: o.parents });
      return console.log(pays.length ? "Settled. The outcomes pay " + pays.join(", ") + " (the last one is Invalid)." : o["answer-only"] ? "Answered, and not final yet." : "The answer is final. The market does not know it yet" + (/^too/i.test(w[1]) ? ", and takes no such answer: the question would have to be asked again." : "."));
    }
    case "jump":
      await tell("jump", seconds(w[0]));
      break;
    case "fund":
      await tell("fund", chain, w[0], money(o));
      break;
    case "give":
      await tell("give", chain, w[0], w[1], (one(o, "outcomes") ?? "all") === "all" ? "all" : one(o, "outcomes").split(",").map(Number), one(o, "amount") ?? "1");
      break;
    case "fault":
      await tell("fault", { kind: w[0], tx: count(o, "tx"), seconds: o.seconds && seconds(one(o, "seconds")), host: one(o, "host"), method: one(o, "method"), times: count(o, "times") });
      break;
    case "calm":
      await tell("calm");
      break;
    case "gasprice":
      await tell("gasPrice", chain, w[0]);
      break;
    case "as":
      return console.log(await tell("as", chain, w[0], w[1], w[2], w.slice(3), one(o, "value") ?? "0"));
    case "read":
      return console.log(JSON.stringify(await tell("read", chain, w[0], w[1], w.slice(2))));
    case "bot": {
      const b = JSON.parse(await whole(await ask(n, "/bot", newBot(o))));
      return console.log("bot " + b.number + "\n  wallet  " + b.address + "\n  folder  " + b.folder);
    }
    case "stop":
      await tell("stop");
      break;
    default:
      throw new Error('There is no command "' + what + '". Without any word, this prints what there is.');
  }
  console.log("done");
}

const [first, second, ...rest] = process.argv.slice(2);
try {
  if (first === "start") await start([second, ...rest].filter((x) => x !== undefined));
  else if (/^\d+$/.test(first ?? "") && second) await command(first, second, rest);
  else console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].replace(/^\/\*\*\r?\n/, "").replace(/^ \* ?/gm, ""));
} catch (e) {
  fail(e.message);
}
