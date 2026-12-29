/** The Windows scheduled task that runs the bot, for the programs that turn it on, turn it off and ask about it. The work is done by scripts/schedule.ps1. */
import { realpathSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT } from "./paths.js";

export const ON_WINDOWS = process.platform === "win32";

function script(...args: string[]): { ok: boolean; said: string; why: string } {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "schedule.ps1"), "-Folder", ROOT, ...args], { cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: 180_000 });
  const last = (text: string | null) => (text ?? "").trim().split(/\r?\n/).pop() ?? "";
  return { ok: r.status === 0, said: r.stdout ?? "", why: last(r.stderr) || (r.error ? "PowerShell could not be started: " + r.error.message : last(r.stdout)) };
}

/**
 * Runs the bot from now on at the times in .env (CYCLE_STARTS), and once at once. `trouble`: a sentence on what did not work.
 * `plain`: Windows allowed only a simple schedule, which rests while the PC is on battery and does not wake it.
 */
export function turnScheduleOn(): { trouble?: string; plain?: boolean } {
  // the file behind a link: some Node installers make a link for each terminal, and take it away with the terminal
  const r = script("-Node", realpathSync(process.execPath), "-StartNow");
  // \s: PowerShell breaks a warning into lines where it likes, which was often in the middle of these words
  return r.ok ? { plain: /falling\s+back\s+to\s+schtasks/.test(r.said) } : { trouble: r.why };
}

/** The bot no longer runs by itself. Returns a sentence when that did not work. */
export function turnScheduleOff(): string | undefined {
  const r = script("-Unregister");
  return r.ok ? undefined : r.why;
}

/** Whether the bot is scheduled, when it looks next and when Windows last started it; undefined when Windows does not say. */
export function scheduleNow(): { on: boolean; next?: Date; last?: Date } | undefined {
  const { said } = script("-Show");
  const [, state] = /^(on|off)\b/m.exec(said) ?? [];
  const at = (word: string) => {
    const time = new RegExp("^on\\b.* " + word + "=(\\S+)", "m").exec(said)?.[1];
    return time ? new Date(time) : undefined;
  };
  return state ? { on: state === "on", next: at("next"), last: at("last") } : undefined;
}
