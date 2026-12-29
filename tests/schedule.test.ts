/** scripts/schedule.ps1 itself, with stand-ins for every command that would look at the tasks of this PC or change them. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { codeCopy } from "./code-copy.js";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "schedule.ps1");
const quoted = (s: string) => "'" + s.replaceAll("'", "''") + "'";
/** The same text for PowerShell, whose command line is not sure to carry every letter. */
const letters = (s: string) => [...s].map((c) => (c > "~" ? "$([char]" + c.charCodeAt(0) + ")" : c)).join("");
// Aliases, because Windows puts its own commands in the place of functions with the same names as soon as it loads them
const STAND_INS = `
function Test-Register { param($TaskName, $Action, $Trigger, $Settings, $Principal, [switch] $Force) Write-Host ("starts " + ($Trigger.StartBoundary -join " ")) }
function Test-Tasks { if ($asked) { [pscustomobject]@{ TaskPath = "\\"; TaskName = "x"; State = "Ready"; Actions = @([pscustomobject]@{ Arguments = "scripts\\run-cycle.cmd"; WorkingDirectory = $folder }) } } }
function Test-Info { [pscustomobject]@{ NextRunTime = [datetime]::new(2026, 12, 24, 19, 4, 0, [DateTimeKind]::Utc); LastRunTime = [datetime]::new(2026, 12, 24, 18, 34, 0, [DateTimeKind]::Utc) } }
function Test-Never { throw "a test must not change the tasks of this PC" }
Set-Alias Register-ScheduledTask Test-Register
Set-Alias Get-ScheduledTask Test-Tasks
Set-Alias Get-ScheduledTaskInfo Test-Info
foreach ($c in "schtasks", "Start-ScheduledTask", "Stop-ScheduledTask", "Unregister-ScheduledTask") { Set-Alias $c Test-Never }
`;

/** What PowerShell answers to these commands, with the stand-ins in place and a bot with one market in $folder. */
function answer(commands: string, name = "seer-schedule-"): { folder: string; out: string; err: string } {
  const folder = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), name)));
  try {
    writeFileSync(path.join(folder, ".env"), "CYCLE_STARTS=9:30,21:00\n");
    writeFileSync(path.join(folder, "markets.json"), '{ "markets": [{ "active": true }] }');
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "$folder = " + quoted(folder) + STAND_INS + commands], { encoding: "utf8", windowsHide: true, timeout: 120_000 });
    return { folder: path.basename(folder), out: r.stdout, err: r.stderr };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const skip = process.platform !== "win32" && "Windows only";

test("the bot's times are the same on a Windows of any country: another calendar, another way to write the time", { skip }, () => {
  const countries = ["en-US", "th-TH", "fa-IR", "ar-SA", "fi-FI"];
  const yesterday = () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return d.toLocaleDateString("sv-SE"); // 2026-12-23
  };
  const ask = () => answer(`foreach ($country in ${countries.map(quoted).join(", ")}) {
  "== " + $country
  foreach ($asked in $false, $true) {
    [Threading.Thread]::CurrentThread.CurrentCulture = [Globalization.CultureInfo]::GetCultureInfo($country)
    & ${quoted(SCRIPT)} -Folder $folder -Show:$asked
  }
}`);
  let day: string, said: ReturnType<typeof answer>;
  do [day, said] = [yesterday(), ask()];
  while (day !== yesterday()); // midnight came in between
  const { folder, out, err } = said;
  const right = ["starts " + day + "T09:30:00 " + day + "T21:00:00", "Scheduled SeerBot-" + folder + " : daily at 09:30 and 21:00, no window. Output: .passes\\scheduler.log", "on next=2026-12-24T19:04:00Z last=2026-12-24T18:34:00Z"];
  assert.deepEqual(out.split(/\r?\n/).filter(Boolean), countries.flatMap((c) => ["== " + c, ...right]), out + err);
});

test("a Windows that refuses the schedule is quoted on one line, in its own language", { skip }, () => {
  const { err } = answer(`
function Test-Refused { throw ("${letters("Отказано в доступе.")}" + [Environment]::NewLine + "(11,44):StartBoundary:") }
function Test-RefusedToo { $global:LASTEXITCODE = 1; "${letters("ОШИБКА: Отказано в доступе.")}" }
Set-Alias Register-ScheduledTask Test-Refused
Set-Alias schtasks Test-RefusedToo
& ${quoted(SCRIPT)} -Folder $folder`);
  assert.equal(err, "Windows did not let the bot make its schedule (Отказано в доступе. (11,44):StartBoundary:; schtasks: ОШИБКА: Отказано в доступе.).\r\n");
});

test("a folder whose name the simple schedule cannot carry is refused, and no task is left that starts nothing", { skip }, () => {
  const { out, err } = answer(`
function Test-Refused { throw "Access is denied." }
function Test-Schtasks {
  $global:LASTEXITCODE = 0
  if ($args[0] -eq "/create") { $script:made = [pscustomobject]@{ TaskPath = "\\"; TaskName = $args[2]; State = "Ready"; Actions = @([pscustomobject]@{ WorkingDirectory = ""; Arguments = ($args[4] -split " ", 2)[1].Replace('\"', '"') }) } }
  if ($args[0] -eq "/delete") { Write-Host ("deleted " + $args[2]); $script:made = $null }
}
function Test-Tasks { $script:made }
Set-Alias Register-ScheduledTask Test-Refused
Set-Alias schtasks Test-Schtasks
& ${quoted(SCRIPT)} -Folder $folder -DailyAt 11:00`, "seer a^b ");
  assert.equal(err, "Windows cannot start a program in a folder with this name by itself. Move the bot's folder to a place without ' or ^ in its path, for example C:\\seer-trading-bot, and run npm start there.\r\n", out);
  assert.match(out, /^deleted SeerBot-seer a\^b \w+-1100\r?$/m);
});

test("when Windows allows only the simple schedule, the person hears that it rests on battery, whatever the folder is called", { skip }, () => {
  // PowerShell breaks its warnings into lines of 120 letters, so where they break depends on the folder's name
  const copy = codeCopy("seer-trading-bot-");
  try {
    copy.write("scripts/schedule.ps1", `param([string] $Folder, [string] $Node, [switch] $StartNow)
${STAND_INS}
function Test-Refused { throw "Access is denied." }
function Test-Made { $global:LASTEXITCODE = 0; [IO.File]::AppendAllText($Folder + "\\made.txt", ($args -join " ") + "|") }
Set-Alias Register-ScheduledTask Test-Refused
Set-Alias schtasks Test-Made
Set-Alias Start-ScheduledTask Test-Made
& ${quoted(SCRIPT)} -Folder $Folder -Node $Node -StartNow:$StartNow`);
    copy.write("markets.json", '{ "markets": [{ "active": true }] }');
    copy.write("src/turn-it-on.ts", 'import { turnScheduleOn } from "./schedule.js";\nconsole.log(JSON.stringify(turnScheduleOn()));\n');
    const r = copy.run("turn-it-on");
    assert.deepEqual([r.out.trim(), r.err], ['{"plain":true}', ""]);
    const made = readFileSync(path.join(copy.root, "made.txt"), "utf8").split("|");
    assert.deepEqual(made.map((m) => / \/sc daily \/st (\d\d:\d\d) \/ri 30 /.exec(m)?.[1]), ["11:00", "21:00", undefined, undefined], "a task for each time, and one of them is started");
  } finally {
    copy.remove();
  }
});
