/**
 * `npm run cloud -- chatgpt`   for you, on your own computer: makes a ChatGPT sign-in for the bot on GitHub and says where to put it
 *
 * The rest are the steps of a run on GitHub, in the order of .github/workflows/seer-bot.yml. They do nothing anywhere else:
 *   prepare    wallets, sign-in, prepare                 cloud-prepare.ts
 *   research   tools, research                           cloud-research.ts
 *   finish     take, hold, send, save, ask, summary      cloud-finish.ts
 */
import { insidePass, ownerOnly } from "./env.js";
import path from "node:path";
import { finish } from "./ask.js";
import { flag, trace } from "./cloud-run.js";

const temp = () => process.env.RUNNER_TEMP ?? "";
/** What the job of the AIs hands over: the workflow uploads it from here, and puts it here for the job after it. */
const decided = () => path.join(temp(), "decided");

const first = () => import("./cloud-prepare.js");
const second = () => import("./cloud-research.js");
const third = () => import("./cloud-finish.js");
const STEPS: Record<string, () => Promise<number>> = {
  wallets: async () => (await first()).wallets(),
  "sign-in": async () => (await first()).signIn(temp()),
  prepare: async () => (await first()).prepare(),
  tools: async () => (await second()).tools(),
  research: async () => (await second()).research(decided(), temp()),
  take: async () => (await third()).take(decided(), temp()),
  hold: async () => (await third()).hold(temp()),
  send: async () => (await third()).send(temp()),
  save: async () => (await third()).keep(temp()),
  ask: async () => (await third()).ask(),
  summary: async () => (await third()).summary(temp()),
};

async function main(): Promise<number> {
  const step = process.argv[2] ?? "";
  if (step === "chatgpt") {
    ownerOnly();
    return (await import("./cloud-chatgpt.js")).chatgpt();
  }
  if (!Object.hasOwn(STEPS, step)) throw new Error("To sign the bot on GitHub in to ChatGPT: npm run cloud -- chatgpt      How the bot runs on GitHub: CLOUD.md");
  if (!process.env.GITHUB_ACTIONS || !temp() || insidePass()) throw new Error("npm run cloud -- " + step + " is a step of the bot on GitHub (CLOUD.md). It does nothing here.");
  try {
    return await STEPS[step]();
  } catch (e) {
    trace(e);
    flag("error", "The step " + step + " broke off: " + (e as Error).message.split("\n")[0]);
    return 1;
  }
}

finish(main());
