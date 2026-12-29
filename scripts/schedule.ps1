<#
.SYNOPSIS
  Runs this bot by itself every day: registers (or removes) one Windows scheduled task for this folder.

.DESCRIPTION
  `npm start` runs this, and `npm stop` runs it with -Unregister; you can also run it yourself.

  The task starts scripts\run-cycle.cmd through "conhost --headless", so no window opens and nothing on screen can
  be closed mid-run. At each time in -DailyAt (default: CYCLE_STARTS in .env, else 11:00 and 21:00) a cycle begins:
  each agent looks at its markets and queues its trades (src\cycle.ts). Then:
    budget mode   the trades are sent from the agent's own wallet, within MAX_TRADE and MAX_DAILY
    approve mode  nothing is sent: a Windows notification tells you trades are waiting, and you approve them with
                  the "Approve Seer trades" shortcut on your desktop (npm run approve)
  The trigger repeats every 30 minutes until the next cycle, so a run lost to sleep or a reboot is redone, and money
  that arrives in a wallet is noticed; a repeat with nothing to do ends in seconds. The task runs on battery, wakes the
  PC for its slot, and runs a slot missed while the PC was off as soon as it is back on. Output goes to
  .passes\scheduler.log.

  A bot with no market to trade is not scheduled: it would start every half hour to do nothing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\schedule.ps1
  powershell -ExecutionPolicy Bypass -File scripts\schedule.ps1 -DailyAt 09:00,18:00 -StartNow
  powershell -ExecutionPolicy Bypass -File scripts\schedule.ps1 -Show
  powershell -ExecutionPolicy Bypass -File scripts\schedule.ps1 -Unregister
  powershell -ExecutionPolicy Bypass -File scripts\schedule.ps1 -SelfTest
#>
param(
  # the bot's folder; by default the one this script sits in
  [string] $Folder = (Split-Path -Parent $PSScriptRoot),
  # local times of day, one cycle each; empty means CYCLE_STARTS in .env, else 11:00 and 21:00
  [string[]] $DailyAt = @(),
  # every slot's trigger fires again this often until the next slot; 0 turns the retries off
  [int] $RetryEveryMinutes = 30,
  # the task's name; by default "SeerBot-" and the folder's name
  [string] $TaskName = "",
  # the Node that runs the bot, for a PC on which a scheduled task would not find it by its name
  [string] $Node = "",
  # begin at once instead of at the next half hour
  [switch] $StartNow,
  # skip the preferred way of registering (see Register-BotTask), to try out the other one
  [switch] $Plain,
  # one line for programs: "on next=<time of the next run> last=<time of the last>" or "off"
  [switch] $Show,
  [switch] $Unregister,
  # registers a throwaway task with the same settings and a harmless command, runs it once, checks it ran with no
  # visible window, and deletes it; touches nothing of the bot's
  [switch] $SelfTest
)

$ErrorActionPreference = "Stop"
$conhost = Join-Path $env:WINDIR "System32\conhost.exe"
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$Folder = (Resolve-Path -LiteralPath $Folder).ProviderPath.TrimEnd("\")

# The dates and times below are written for programs. In the way of the country this Windows is set to, the year is another one in
# Thailand, Iran or Saudi Arabia, and a Finnish clock says 11.00: Windows then refused the schedule, or took it and never started.
[System.Threading.Thread]::CurrentThread.CurrentCulture = [System.Globalization.CultureInfo]::InvariantCulture

# What went wrong: one sentence on one line, without PowerShell's own lines around it, and in letters that src\schedule.ts can read.
# Windows explains itself in its own language, and sometimes on several lines.
trap {
  try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
  [Console]::Error.WriteLine(($_.Exception.Message -replace "\s+", " ").Trim())
  exit 1
}

function Register-BotTask([string] $Name, [string] $Dir, [string] $Script, [string] $Arguments, [datetime[]] $Starts, [timespan[]] $RepeatFor = @()) {
  # Preferred route: one task with every slot as a trigger, and the settings that matter for a laptop (start on
  # battery, keep running unplugged, catch up a missed slot, ignore a second start, wake for the slot, 6 h limit).
  # Fallback: plain schtasks.exe, one task per slot, on Windows defaults. Some security software answers "Access is
  # denied" to the first route and leaves the plain command line alone.
  $why = "asked to"
  if (-not $Plain) {
    $triggers = @(for ($k = 0; $k -lt $Starts.Count; $k++) {
        # From yesterday on: the last slot's repeats then also cover the hours before the first slot of today, so a bot
        # that is started in the morning does not wait until noon.
        $s = $Starts[$k].AddDays(-1)
        $trig = New-ScheduledTaskTrigger -Daily -At $s
        if ($RetryEveryMinutes -gt 0 -and $k -lt $RepeatFor.Count) {
          $trig.Repetition = (New-ScheduledTaskTrigger -Once -At $s -RepetitionInterval (New-TimeSpan -Minutes $RetryEveryMinutes) -RepetitionDuration $RepeatFor[$k]).Repetition
        }
        # The cmdlet writes the time with its offset from UTC, and such a slot moves by an hour when summer time begins or
        # ends, while cycle.ts goes by the clock on the wall. Without the offset it is the wall clock's time.
        $trig.StartBoundary = $s.ToString("yyyy-MM-ddTHH:mm:ss")
        $trig
      })
    # Priority 5 is that of a program you start yourself. A task has 7 by default, and on a PC with much to do it then hardly
    # gets a turn: a command of three lines can take two minutes there. A pass that crawls runs into its time limit.
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable -WakeToRun -ExecutionTimeLimit (New-TimeSpan -Hours 6) -Priority 5
    # Interactive: it runs in your session, as you, so Windows can show its notifications and decrypt the bot key
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $action = New-ScheduledTaskAction -Execute $conhost -Argument ("--headless cmd.exe /d /c " + $Script + $Arguments) -WorkingDirectory $Dir
    try {
      Register-ScheduledTask -TaskName $Name -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Force -ErrorAction Stop | Out-Null
      return
    } catch {
      $why = $_.Exception.Message.Trim()
      Write-Warning ("$Name : Register-ScheduledTask was refused (" + $why + "); falling back to schtasks.exe with default settings.")
    }
  }
  # The whole path, because schtasks sets no folder to start in. With "call" in front, two quoted paths after each other
  # reach cmd.exe as they are; conhost takes apart every other spelling of them that was tried. Windows PowerShell 5.1
  # passes quotes on only when they are written as \".
  $command = $conhost + ' --headless cmd.exe /d /c call "' + (Join-Path $Dir $Script) + '"' + $Arguments
  for ($k = 0; $k -lt $Starts.Count; $k++) {
    $s = $Starts[$k]
    $slotName = $Name + "-" + $s.ToString("HHmm")
    $repeat = if ($RetryEveryMinutes -gt 0 -and $k -lt $RepeatFor.Count) { @("/ri", $RetryEveryMinutes, "/du", ("{0:0000}:{1:00}" -f [math]::Floor($RepeatFor[$k].TotalHours), $RepeatFor[$k].Minutes)) } else { @() }
    # under ErrorActionPreference=Stop, PowerShell 5.1 turns a native command's stderr into an error: the exit code decides
    $ErrorActionPreference = "Continue"
    $out = & schtasks /create /tn $slotName /tr ($command -replace '"', '\"') /sc daily /st $s.ToString("HH:mm") @repeat /f 2>&1
    if ($LASTEXITCODE -ne 0) { throw ("Windows did not let the bot make its schedule (" + $why + "; schtasks: " + (($out | ForEach-Object { "$_".Trim() }) -join " ") + ").") }
  }
  # schtasks writes " for every ' in the command, and "call" makes two ^ out of one. Such a task starts nothing, and with a '
  # nobody would find it again to remove it.
  $made = @(Get-NamedTasks $Name)
  if ($Dir.Contains("^") -or ($made | Where-Object { -not ("" + @($_.Actions)[0].Arguments).Contains((Join-Path $Dir $Script)) })) {
    Remove-Tasks $made
    throw "Windows cannot start a program in a folder with this name by itself. Move the bot's folder to a place without ' or ^ in its path, for example C:\seer-trading-bot, and run npm start there."
  }
}

# The tasks called this, with the fallback's one for each slot. Not everything that begins with the name: another folder's
# bot can be called the same with more behind it.
function Get-NamedTasks([string] $Name) {
  @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -eq "\" -and ($_.TaskName -eq $Name -or $_.TaskName -match ("^" + [regex]::Escape($Name) + "-\d{4}$")) })
}

# Every task that runs the bot in this folder, whatever it is called. A task says which folder: in "start in", or in the
# path of the command. Capital and small letters are the same to Windows, and whoever types the folder's name uses either.
function Get-MyTasks {
  @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object {
      $a = @($_.Actions)[0]
      $_.TaskPath -eq "\" -and ("" + $a.Arguments).Contains("scripts\run-cycle.cmd") -and (("" + $a.WorkingDirectory).TrimEnd("\") -eq $Folder -or ("" + $a.Arguments).IndexOf($Folder + "\scripts\", [StringComparison]::OrdinalIgnoreCase) -ge 0)
    })
}

function Remove-Tasks($Tasks) {
  $ErrorActionPreference = "Continue"
  foreach ($t in @($Tasks)) {
    $out = & schtasks /delete /tn $t.TaskName /f 2>&1
    if ($LASTEXITCODE -ne 0) { throw ("Windows did not let the bot remove its task " + $t.TaskName + " (" + (($out | ForEach-Object { "$_".Trim() }) -join " ") + "). Remove it in the Task Scheduler.") }
  }
}

function Resolve-DailyTime([string] $spec) {
  if ($spec -match "^(now|asap)$") { return (Get-Date).AddMinutes(2) }
  try { $t = [datetime]::ParseExact($spec.Trim(), "H:mm", [Globalization.CultureInfo]::InvariantCulture) } catch { throw ('"' + $spec.Trim() + '" is not a time of day like 11:00.') }
  return [datetime]::Today.Add($t.TimeOfDay)
}

if ($SelfTest) {
  $id = [guid]::NewGuid().ToString("N").Substring(0, 8)
  $dir = Join-Path $env:TEMP ("seerbot selftest " + $id)
  $name = "SeerBot-selftest-" + $id
  $ran = $false
  $visible = @()
  try {
    New-Item -ItemType Directory -Force $dir | Out-Null
    Set-Content -LiteralPath (Join-Path $dir "selftest.cmd") -Encoding ASCII -Value "@echo off`r`ncd /d `"%~dp0`"`r`nping -n 9 127.0.0.1 >nul`r`necho ran > ran.txt`r`n"
    Register-BotTask -Name $name -Dir $dir -Script "selftest.cmd" -Arguments "" -Starts @((Get-Date).AddHours(1))
    $t0 = (Get-Date).AddSeconds(-1)
    foreach ($t in Get-NamedTasks $name) { Start-ScheduledTask -TaskName $t.TaskName }
    foreach ($wait in 3, 3) {
      Start-Sleep -Seconds $wait
      $visible += @(Get-Process cmd, conhost, OpenConsole, WindowsTerminal -ErrorAction SilentlyContinue | Where-Object {
          try { $_.MainWindowHandle -ne 0 -and $_.StartTime -gt $t0 } catch { $false }
        })
    }
    for ($k = 0; $k -lt 240 -and -not $ran; $k++) { Start-Sleep -Seconds 1; $ran = Test-Path -LiteralPath (Join-Path $dir "ran.txt") }
    Write-Host ("ran the command:        " + $ran)
    Write-Host ("visible windows opened: " + @($visible | Select-Object -Unique).Count)
  } finally {
    # removing a task does not end its run, and the folder stays while the run is in it
    foreach ($t in Get-NamedTasks $name) { Stop-ScheduledTask -TaskName $t.TaskName -ErrorAction SilentlyContinue }
    Remove-Tasks (Get-NamedTasks $name)
    Start-Sleep -Seconds 1
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "self-test task removed."
  }
  if (-not $ran -or @($visible | Select-Object -Unique).Count -gt 0) { exit 1 }
  exit 0
}

$mine = @(Get-MyTasks)

if ($Show) {
  $on = @($mine | Where-Object { $_.State -ne "Disabled" })
  if (-not $on.Count) { Write-Output "off"; exit 0 }
  $info = @($on | ForEach-Object { $_ | Get-ScheduledTaskInfo -ErrorAction SilentlyContinue })
  $next = $info | ForEach-Object { $_.NextRunTime } | Where-Object { $_ } | Sort-Object | Select-Object -First 1
  # a task that never ran says 1999
  $last = $info | ForEach-Object { $_.LastRunTime } | Where-Object { $_ -and $_.Year -gt 2000 } | Sort-Object | Select-Object -Last 1
  $utc = { param($t) $t.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ") }
  Write-Output ("on" + $(if ($next) { " next=" + (& $utc $next) }) + $(if ($last) { " last=" + (& $utc $last) }))
  exit 0
}

if ($Unregister) {
  Remove-Tasks $mine
  Write-Host $(if ($mine.Count) { "removed " + (($mine | ForEach-Object { $_.TaskName }) -join ", ") + " (the bot no longer runs by itself)" } else { "the bot was not scheduled" })
  exit 0
}

$marketsFile = Join-Path $Folder "markets.json"
$markets = @()
if (Test-Path -LiteralPath $marketsFile) {
  try { $markets = @(([System.IO.File]::ReadAllText($marketsFile) | ConvertFrom-Json).markets | Where-Object { $_.active -eq $true -or $_.leftOutAt }) } catch { throw "markets.json is damaged and cannot be read. Correct it, or delete it and paste your markets again with npm start." }
}
if (-not $markets.Count) { throw "The bot has no market to trade, so there is nothing to schedule. Give it one first: npm start" }

$envFile = Join-Path $Folder ".env"
$envText = if (Test-Path -LiteralPath $envFile) { [System.IO.File]::ReadAllText($envFile) } else { "" }
$given = $DailyAt.Count -gt 0
if (-not $given) {
  $DailyAt = @("11:00", "21:00")
  if ($envText -match "(?m)^\s*CYCLE_STARTS\s*=\s*([\d:,; \t]*\d)") { $DailyAt = @($Matches[1]) }
}
# -File passes a list as one string ("-DailyAt 09:00,18:00"): split on commas
$slots = @($DailyAt | ForEach-Object { $_ -split "[,;\s]+" } | Where-Object { $_.Trim() } | ForEach-Object { Resolve-DailyTime $_ } | Sort-Object { $_.TimeOfDay } -Unique)
if ($slots.Count -eq 0) { throw "No times were given. Write them like 11:00,21:00." }

# each slot retries until $RetryEveryMinutes before the next one begins
$minutes = @($slots | ForEach-Object { [int]$_.TimeOfDay.TotalMinutes })
$repeatFor = @(for ($k = 0; $k -lt $slots.Count; $k++) {
    $gap = if ($k + 1 -lt $minutes.Count) { $minutes[$k + 1] - $minutes[$k] } else { $minutes[0] + 1440 - $minutes[$k] }
    New-TimeSpan -Minutes ([math]::Max($gap - $RetryEveryMinutes, $RetryEveryMinutes))
  })
# The folder decides which tasks are this bot's, not the name: two copies of the bot can be in folders called the same, and
# one of them must not take over the other's schedule.
if (-not $TaskName) { $TaskName = "SeerBot-" + ((Split-Path -Leaf $Folder) -replace '[\\/:*?"<>|]', "-") }
$names = @($mine | ForEach-Object { $_.TaskName })
$others = @(Get-NamedTasks $TaskName | Where-Object { $names -notcontains $_.TaskName })
# one whose bot is gone (its folder was moved here, or deleted) is nobody's, and makes room
$gone = @($others | Where-Object {
    $a = @($_.Actions)[0]
    $script = if ("" + $a.Arguments -match '"([^"]+\\run-cycle\.cmd)"') { $Matches[1] } elseif (("" + $a.Arguments).Contains("run-cycle.cmd") -and $a.WorkingDirectory) { Join-Path $a.WorkingDirectory "scripts\run-cycle.cmd" } else { "" }
    $script -and -not (Test-Path -LiteralPath $script)
  })
if ($others.Count -gt $gone.Count) {
  $sum = [System.Security.Cryptography.SHA1]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Folder.ToLowerInvariant()))
  $TaskName += "-" + (($sum[0..2] | ForEach-Object { $_.ToString("x2") }) -join "")
}
Remove-Tasks ($mine + $gone)
Register-BotTask -Name $TaskName -Dir $Folder -Script "scripts\run-cycle.cmd" -Arguments $(if ($Node) { ' "' + $Node + '"' } else { "" }) -Starts $slots -RepeatFor $repeatFor
# the times the cycles start (cycle.ts reads them from .env, so the two always agree)
$times = ($slots | ForEach-Object { $_.ToString("HH:mm") }) -join ","
if ($given) {
  if ($envText -match "(?m)^CYCLE_STARTS=") { $envText = $envText -replace "(?m)^CYCLE_STARTS=[^\r\n]*", ("CYCLE_STARTS=" + $times) } else { $envText = ($envText.TrimEnd() + "`r`nCYCLE_STARTS=" + $times + "`r`n").TrimStart() }
  [System.IO.File]::WriteAllText($envFile, $envText)
}
Write-Host ("Scheduled $TaskName : daily at " + ($times -replace ",", " and ") + ", no window. Output: .passes\scheduler.log")
if ($StartNow) {
  # of the fallback's tasks one is enough: they all do the same
  Start-ScheduledTask -TaskName @(Get-NamedTasks $TaskName)[0].TaskName
  Write-Host "Started it now."
}
