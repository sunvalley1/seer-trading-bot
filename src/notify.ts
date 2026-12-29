/** A Windows notification: what a person has to hear while no window of the bot is open. NOTIFICATIONS=off in .env turns them off. */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { ROOT } from "./paths.js";

export function notify(title: string, message: string): void {
  if (process.platform !== "win32" || process.env.CI || /^(off|no|0|false)$/i.test(process.env.NOTIFICATIONS?.trim() ?? "")) return;
  // Windows cuts a longer text off in the middle of a word
  const short = (text: string, max: number) => (text.length > max ? text.slice(0, max - 3).trimEnd() + "..." : text);
  spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "scripts", "notify.ps1"), "-Title", short(title, 100), "-Message", short(message, 300)], { stdio: "ignore", windowsHide: true, timeout: 30_000 });
}
