/**
 * Saving what a run of the cloud did in the private copy on GitHub, where the next run finds it.
 *
 * Meanwhile somebody else may have changed the copy: a person who answers trades with `npm run approve`, or who edits a file on
 * GitHub. So a save takes in what is new there, file by file, and tries again when GitHub got something newer in between. Of the
 * records, which are one JSON object to a line, both sides count: a line that either of them added is there afterwards, and one
 * that either took out is gone. No line of a spending record can be lost this way.
 *
 * HEAD is always a commit that GitHub has: the one this job began with, or its last save. The files in the folder are what this
 * run knows, and a save that does not succeed leaves them and HEAD as they were.
 *
 * `npm run approve` uses it too, in a clone on the person's own computer. There the other files come along, as with `git pull`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pause } from "./lock.js";
import { inRepo, ROOT, SIGN_IN_FILE } from "./paths.js";

const AS = ["-c", "user.name=seer-bot", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com"];

export interface Saved {
  /** undefined: GitHub has everything now */
  why?: string;
  /** this file was changed on both sides, and it is not one that can be put together. Nothing was saved. */
  conflict?: string;
  /** the newest commit on GitHub */
  commit?: string;
}

/** What GitHub says however often it is asked: there are rules for the branch, or this one may not write to it. */
const FOR_GOOD = /\bGH0\d\d:|\bdenied\b|not granted/i;

const linesOf = (text: string | undefined) => (text ?? "").split(/\r?\n/).filter((l) => l.trim());

/** What both sides made of `base`, line by line: theirs, without what we took out, and with what we added. */
export function mergeLines(base: string | undefined, theirs: string | undefined, ours: string | undefined): string {
  const had = new Map<string, number>();
  for (const l of linesOf(base)) had.set(l, (had.get(l) ?? 0) + 1);
  const take = (l: string) => {
    const n = had.get(l) ?? 0;
    if (n) had.set(l, n - 1);
    return n > 0;
  };
  const added = linesOf(ours).filter((l) => !take(l));
  // what is left in `had` is what we took out
  return [...linesOf(theirs).filter((l) => !take(l)), ...added].map((l) => l + "\n").join("");
}

const idOf = (line: string): unknown => {
  try {
    return (JSON.parse(line) as { id?: unknown } | null)?.id;
  } catch {
    return undefined;
  }
};

export interface Where {
  root?: string;
  branch: string;
  /** seconds to wait before each try; as many tries */
  waits?: readonly number[];
}

/** Saves these files of the folder, as they are now; one that is not there and was is deleted. */
export function save(message: string, files: readonly string[], where: Where): Saved {
  const { root = ROOT, branch, waits = [0, 2, 5, 10, 20, 40] } = where;
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, timeout: 120_000, maxBuffer: 1 << 28 });
    return { ok: r.status === 0, out: r.stdout ?? "", said: ((r.stderr ?? "") + (r.stdout ?? "")).trim() };
  };
  const theirsAt = "refs/remotes/origin/" + branch;
  const at = (commit: string, file: string): string | undefined => {
    const r = git("show", commit + ":" + file);
    return r.ok ? r.out : undefined;
  };
  const here = (file: string): string | undefined => (existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), "utf8") : undefined);
  const put = (file: string, text: string | undefined) => {
    if (text === undefined) return rmSync(path.join(root, file), { force: true });
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  const same = (a: string | undefined, b: string | undefined) => a?.replaceAll("\r\n", "\n") === b?.replaceAll("\r\n", "\n");

  // on GitHub's computer there is only the newest commit; a person's clone has the whole history, and keeps it
  const short = git("rev-parse", "--is-shallow-repository").out.trim() === "true";
  /** Goes on to a newer commit of GitHub's. The files that are saved stay as they are here. */
  const goTo = (commit: string): string | undefined => {
    if (short) return void git("reset", "--quiet", "--mixed", commit);
    const now = files.map((f) => [f, here(f)] as const);
    for (const [f] of now) put(f, at("HEAD", f));
    const went = git("merge", "--quiet", "--ff-only", commit);
    for (const [f, text] of now) put(f, text);
    return went.ok ? undefined : reasonIn(went.said);
  };
  let why = "";
  for (const wait of waits) {
    pause(wait * 1000);
    const fetched = git("fetch", "--quiet", ...(short ? ["--depth=1"] : []), "origin", "+refs/heads/" + branch + ":" + theirsAt);
    if (!fetched.ok) {
      why = reasonIn(fetched.said);
      continue;
    }
    const [mine, theirs] = [git("rev-parse", "HEAD").out.trim(), git("rev-parse", theirsAt).out.trim()];
    if (mine !== theirs) {
      const merged = new Map<string, string | undefined>();
      for (const file of files) {
        const [base, now, ours] = [at(mine, file), at(theirs, file), here(file)];
        // of the ChatGPT sign-in only the newest is worth anything, and that is always the one of this job
        if (same(now, base) || same(now, ours) || file === inRepo(SIGN_IN_FILE)) continue;
        if (same(ours, base)) merged.set(file, now);
        else if (file.endsWith(".jsonl")) merged.set(file, mergeLines(base, now, ours));
        else return { conflict: file, why: file + " was changed on GitHub at the same moment", commit: theirs };
      }
      for (const [file, text] of merged) put(file, text);
      // what one side has carried out or answered does not wait any more, whatever the other side did with its line
      for (const file of merged.keys()) {
        if (path.posix.basename(file) !== "pending.jsonl") continue;
        const over = new Set<unknown>(linesOf(here(path.posix.join(path.posix.dirname(file), "executed.jsonl"))).map(idOf).filter((id) => id !== undefined));
        const waiting = linesOf(here(file)).filter((l) => !over.has(idOf(l)));
        put(file, waiting.map((l) => l + "\n").join(""));
      }
      const not = goTo(theirs);
      if (not) return { why: not };
    }
    const [there, gone] = [files.filter((f) => existsSync(path.join(root, f))), files.filter((f) => !existsSync(path.join(root, f)))];
    // The folders of the records are in .gitignore, so that nobody publishes them by mistake: hence -f.
    // Names in a file: with a few hundred reports the command line would get too long.
    const names = (all: string[]) => {
      const list = path.join(root, ".git", "seer-files");
      writeFileSync(list, all.map((f) => ":(literal)" + f + "\0").join(""));
      return ["--pathspec-from-file=" + list, "--pathspec-file-nul"];
    };
    if (there.length) {
      const added = git("add", "-f", ...names(there));
      if (!added.ok) return { why: reasonIn(added.said) };
    }
    if (gone.length) git("rm", "--quiet", "--cached", "--ignore-unmatch", ...names(gone));
    if (git("diff", "--cached", "--quiet").ok) return { commit: theirs };
    const committed = git(...AS, "commit", "--quiet", "-m", message);
    if (!committed.ok) return { why: reasonIn(committed.said) };
    const pushed = git("push", "--quiet", "origin", "HEAD:refs/heads/" + branch);
    if (pushed.ok) return { commit: git("rev-parse", "HEAD").out.trim() };
    why = reasonIn(pushed.said);
    git("reset", "--quiet", "--mixed", theirs);
    if (FOR_GOOD.test(why)) break;
  }
  return { why };
}

/** What git says went wrong, in one line. */
function reasonIn(said: string): string {
  const all = said.split(/\r?\n/).map((l) => l.replace(/^(?:(?:remote:|error:|fatal:|!)\s*)+/i, "").trim()).filter(Boolean);
  return (all.find((l) => FOR_GOOD.test(l)) ?? all.find((l) => /reject|unable|fail|could not/i.test(l)) ?? all[0] ?? "git did not say why").slice(0, 200);
}
