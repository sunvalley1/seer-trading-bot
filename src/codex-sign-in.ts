/**
 * The ChatGPT sign-in that Astra and Sol work with in the cloud, when no API key pays for them. `codex login` writes it into a
 * file, auth.json, and a person puts all of that file into the secret CODEX_AUTH_JSON.
 *
 * It holds two things that count: an access token, which works for some days, and a refresh token, which gets the next access
 * token once and is replaced by another refresh token when it does. A run cannot change a secret, so the newest sign-in lives in
 * the private copy of the bot, in codex-sign-in.json, locked with a key made from the secret. Whoever has the copy without the
 * secret has nothing. A new sign-in in the secret opens nothing that an old one has locked, so it takes over by itself.
 *
 * Two that renew with the same refresh token lose the sign-in for both, and whoever has the refresh token has the person's
 * sign-in for good. So it is renewed in one place, by Codex itself, before any AI is at work (`renewed`, in a room of its own:
 * cloud-prepare.ts), saved at once, and no AI ever gets the refresh token (`forAgents`): Codex works without one for as long as the
 * access token does.
 *
 * What makes Codex renew is the date in the access token. OpenAI's page on this names another reason, a `last_refresh` older
 * than about 8 days, but Codex 0.180 does nothing then (tried on 24 December 2026). A renewal days before that date therefore
 * gives Codex an access token that says it has run out.
 *
 * No message here repeats anything of a sign-in.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { hear } from "./child.js";
import { aiEnv } from "./clis.js";

/** auth.json as Codex writes it: what is here, and whatever else is in it goes along unchanged. */
export interface SignIn {
  tokens: { id_token: string; access_token: string; refresh_token: string; account_id?: string };
  last_refresh?: string;
  [more: string]: unknown;
}

const text = (v: unknown): v is string => typeof v === "string" && !!v.trim();

/** The sign-in in what a person pasted. Throws a sentence that goes after "the secret CODEX_AUTH_JSON". */
export function readSignIn(pasted: string): SignIn {
  let raw: Partial<SignIn> & { OPENAI_API_KEY?: unknown };
  try {
    raw = JSON.parse(pasted.replace(/^\uFEFF/, "")) ?? {};
  } catch {
    throw new Error("is not the whole file auth.json: it begins with { and ends with }");
  }
  const t = raw.tokens as Partial<SignIn["tokens"]> | undefined;
  if (text(t?.access_token) && text(t.refresh_token) && text(t.id_token)) return raw as SignIn;
  throw new Error(text(raw.OPENAI_API_KEY) ? "holds an API key and no ChatGPT sign-in. An API key goes into the secret CODEX_API_KEY, by itself" : "holds no ChatGPT sign-in");
}

const claims = (token: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
};
/** When the access token runs out; undefined when it does not say. */
export function endOf(s: SignIn): Date | undefined {
  const exp = claims(s.tokens.access_token)?.exp;
  return typeof exp === "number" ? new Date(exp * 1000) : undefined;
}

const HOUR = 3600_000;
/** Two runs a day: this leaves four of them to renew it in, should OpenAI not answer. */
const EARLY_MS = 48 * HOUR;
/** As long as a run may take, from its first step to the last word of an AI. */
const RUN_MS = 3 * HOUR;

/** Whether it is time to renew it. */
export function isDue(s: SignIn, now = Date.now()): boolean {
  const end = endOf(s);
  return end ? end.getTime() - now < EARLY_MS : !(now - Date.parse(s.last_refresh ?? "") < 6 * 24 * HOUR);
}
/** Whether the AIs can work with it until this run is over. */
export const isGood = (s: SignIn, now = Date.now()): boolean => (endOf(s)?.getTime() ?? Infinity) - now > RUN_MS;

// ---------------------------------------------------------------- locked away in the private copy
const WHAT = "The ChatGPT sign-in of this bot, locked with the secret CODEX_AUTH_JSON. Nobody can read it without that secret.";
const NAMED = Buffer.from("seer-trading-bot codex-sign-in 1");
/** From the refresh token in the secret: a long random text, and the same however the file around it was copied. */
const keyOf = (secret: string, salt: Buffer) => scryptSync(readSignIn(secret).tokens.refresh_token, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

/** The text of codex-sign-in.json. */
export function locked(s: SignIn, secret: string): string {
  const [salt, iv] = [randomBytes(16), randomBytes(12)];
  const cipher = createCipheriv("aes-256-gcm", keyOf(secret, salt), iv).setAAD(NAMED);
  const data = Buffer.concat([cipher.update(JSON.stringify(s), "utf8"), cipher.final()]);
  return JSON.stringify({ what: WHAT, salt: salt.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") }, null, 2) + "\n";
}
/** What is in codex-sign-in.json; undefined when this secret does not open it, or somebody has changed it. */
export function unlocked(file: string, secret: string): SignIn | undefined {
  try {
    const f = JSON.parse(file) as Record<string, string>;
    const part = (name: string) => Buffer.from(f[name], "base64");
    const decipher = createDecipheriv("aes-256-gcm", keyOf(secret, part("salt")), part("iv"), { authTagLength: 16 }).setAAD(NAMED);
    decipher.setAuthTag(part("tag"));
    return readSignIn(Buffer.concat([decipher.update(part("data")), decipher.final()]).toString("utf8"));
  } catch {
    return undefined;
  }
}
/** The newest sign-in there is. `file`: codex-sign-in.json, when there is one. Throws what readSignIn() throws. */
export function newest(secret: string, file: string | undefined): SignIn {
  const own = readSignIn(secret);
  return (file === undefined ? undefined : unlocked(file, secret)) ?? own;
}

// ---------------------------------------------------------------- renewed
/** The same access token, which says that it ran out long ago. */
function runOut(s: SignIn): SignIn {
  const long = new Date(Date.now() - 30 * 24 * HOUR);
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const access_token = [part({ alg: "RS256", typ: "JWT" }), part({ ...claims(s.tokens.access_token), exp: Math.floor(long.getTime() / 1000) }), part({})].join(".");
  return { ...s, tokens: { ...s.tokens, access_token }, last_refresh: long.toISOString() };
}

/** A folder for Codex that holds this sign-in and nothing else. */
export function codexHome(dir: string, s: SignIn | undefined): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(dir, "config.toml"), 'cli_auth_credentials_store = "file"\ncheck_for_update_on_startup = false\n');
  if (!s) return;
  writeFileSync(path.join(dir, "auth.json"), JSON.stringify(s, null, 2), { mode: 0o600 });
  chmodSync(path.join(dir, "auth.json"), 0o600);
}

/**
 * Has Codex renew it, and returns the new one; the old refresh token is worth nothing from that moment on, so save what this
 * returns before anything else. "refused": OpenAI does not take the refresh token any more, and only a person can sign in again.
 * "no answer": the old one is as good as before.
 */
export async function renewed(s: SignIn, env: NodeJS.ProcessEnv = aiEnv()): Promise<SignIn | "refused" | "no answer"> {
  const home = mkdtempSync(path.join(env.RUNNER_TEMP?.trim() || os.tmpdir(), "codex-"));
  const old = runOut(s);
  try {
    codexHome(home, old);
    const own = { ...env, CODEX_HOME: home };
    const now = (): SignIn | undefined => {
      try {
        const is = readSignIn(readFileSync(path.join(home, "auth.json"), "utf8"));
        return is.tokens.access_token !== old.tokens.access_token ? is : undefined;
      } catch {
        return undefined; // a newer Codex may write it in another way. The other agents can work all the same.
      }
    };
    // Asking for the list of models is enough, and asks no AI anything. OpenAI's page has the second one, which also says what is wrong.
    await hear("codex debug models", { env: own });
    if (now()) return now()!;
    const said = await hear('codex exec --skip-git-repo-check --sandbox read-only --json "Reply with the single word OK."', { env: own, ms: 2 * 60_000 });
    return now() ?? (/could not be refreshed|(log|sign) ?in again/i.test(said.out + said.err) ? "refused" : "no answer");
  } finally {
    try {
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* one of its files is still open. The new sign-in is not to get lost over that, and this computer is gone after the job. */
    }
  }
}

/** What an AI gets: enough to work until the access token runs out, and nothing to get another one with. */
export const forAgents = (s: SignIn): SignIn => ({ ...s, tokens: { ...s.tokens, refresh_token: "" } });

/** Everything in it that nobody may read in a log or a report. */
export const secretsIn = (s: SignIn): string[] => Object.values(s.tokens).filter(text);
