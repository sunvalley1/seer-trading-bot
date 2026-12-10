<#
.SYNOPSIS
  Runs this bot by itself twice a day: registers (or removes) one Windows scheduled task for this folder.

.DESCRIPTION
  `npm run setup` runs this when you answer yes to the schedule question; you can also run it yourself.

  The task starts scripts\run-cycle.cmd through "conhost --headless", so no window opens and nothing on screen can
  be closed mid-run. At each time in -DailyAt (default: CYCLE_STARTS in .env, else 11:00 and 21:00) a cycle begins:
  the bot researches its markets and queues its trades (src\cycle.ts). Then:
    budget mode   the trades are sent from the bot wallet, within MAX_TRADE and MAX_DAILY
    approve mode  nothing is sent: a Windows notification tells you trades are waiting, and you approve them with
                  the "Approve Seer trades" shortcut on your desktop (npm run approve)
  The trigger repeats every 30 minutes until the next cycle, so a run lost to sleep or a reboot is redone; a repeat
  with nothing left to do ends in a second. The task runs on battery, wakes the PC for its slot, and runs a slot
  missed while the PC was off as soon as it is back on. Output goes to .passes\scheduler.log.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\schedule.ps1
  powershell -ExecutionPolicy Bypass -File scripts\schedule.ps1 -DailyAt 09:00,18:00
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
  [switch] $Unregister,
  # registers a throwaway task with the same settings and a harmless command, runs it once, checks it ran with no
  # visible window, and deletes it; touches nothing of the bot's
  [switch] $SelfTest
)

$ErrorActionPreference = "Stop"
$conhost = Join-Path $env:WINDIR "System32\conhost.exe"
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$Folder = (Resolve-Path $Folder).Path
if (-not $TaskName) { $TaskName = "SeerBot-" + (Split-Path -Leaf $Folder) }

function Register-BotTask([string] $Name, [string] $Dir, [string] $Argument, [datetime[]] $Starts, [timespan[]] $RepeatFor = @()) {
  # Preferred route: one task with every slot as a trigger, and the settings that matter for a laptop (start on
  # battery, keep running unplugged, catch up a missed slot, ignore a second start, wake for the slot, 6 h limit).
  # Fallback: plain schtasks.exe, one task per slot, on Windows defaults. Some security software answers "Access is
  # denied" to the first route and leaves the plain command line alone.
  $triggers = @(for ($k = 0; $k -lt $Starts.Count; $k++) {
      $s = $Starts[$k]
      $trig = New-ScheduledTaskTrigger -Daily -At $s
      if ($RetryEveryMinutes -gt 0 -and $k -lt $RepeatFor.Count) {
        $trig.Repetition = (New-ScheduledTaskTrigger -Once -At $s -RepetitionInterval (New-TimeSpan -Minutes $RetryEveryMinutes) -RepetitionDuration $RepeatFor[$k]).Repetition
      }
      $trig
    })
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable -WakeToRun -ExecutionTimeLimit (New-TimeSpan -Hours 6)
  # Interactive: it runs in your session, as you, so Windows can show its notifications and decrypt the bot key
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  $action = New-ScheduledTaskAction -Execute $conhost -Argument $Argument -WorkingDirectory $Dir
  try {
    Register-ScheduledTask -TaskName $Name -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Force -ErrorAction Stop | Out-Null
    return
  } catch {
    Write-Warning ("$Name : Register-ScheduledTask was refused (" + $_.Exception.Message.Trim() + "); falling back to schtasks.exe with default settings.")
  }
  $target = Join-Path $Dir "scripts\run-cycle.cmd"
  $tr = $conhost + " " + ($Argument -replace [regex]::Escape("scripts\run-cycle.cmd"), ('"' + $target + '"'))
  for ($k = 0; $k -lt $Starts.Count; $k++) {
    $s = $Starts[$k]
    $slotName = $Name + "-" + $s.ToString("HHmm")
    $repeat = if ($RetryEveryMinutes -gt 0 -and $k -lt $RepeatFor.Count) { @("/ri", $RetryEveryMinutes, "/du", ("{0:0000}:{1:00}" -f [math]::Floor($RepeatFor[$k].TotalHours), $RepeatFor[$k].Minutes)) } else { @() }
    # under ErrorActionPreference=Stop, PowerShell 5.1 turns a native command's stderr into an error: the exit code decides
    $ErrorActionPreference = "Continue"
    $out = & schtasks /create /tn $slotName /tr $tr /sc daily /st $s.ToString("HH:mm") @repeat /f 2>&1
    if ($LASTEXITCODE -ne 0) { throw ("schtasks refused to register " + $slotName + ": " + ($out -join " ")) }
  }
}

function Remove-BotTasks([string] $Name) {
  $ErrorActionPreference = "Continue"
  foreach ($t in @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -eq $Name -or $_.TaskName -like ($Name + "-*") })) {
    $out = & schtasks /delete /tn $t.TaskName /f 2>&1
    if ($LASTEXITCODE -ne 0) { Write-Warning ("could not remove the task " + $t.TaskName + ": " + ($out -join " ").Trim()) }
  }
}

function Resolve-DailyTime([string] $spec) {
  if ($spec -match "^(now|asap)$") { return (Get-Date).AddMinutes(2) }
  $t = [datetime]::ParseExact($spec.Trim(), "H:mm", $null)
  return [datetime]::Today.Add($t.TimeOfDay)
}

if ($SelfTest) {
  $dir = Join-Path $env:TEMP ("seerbot-selftest-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
  $name = "SeerBot-selftest"
  $ran = $false
  $visible = @()
  try {
    New-Item -ItemType Directory -Force $dir | Out-Null
    Set-Content -Path (Join-Path $dir "selftest.cmd") -Encoding ASCII -Value "@echo off`r`nping -n 9 127.0.0.1 >nul`r`necho ran > ran.txt`r`n"
    Register-BotTask -Name $name -Dir $dir -Argument "--headless cmd.exe /d /c selftest.cmd" -Starts @((Get-Date).AddHours(1))
    $t0 = (Get-Date).AddSeconds(-1)
    Start-ScheduledTask -TaskName $name
    foreach ($wait in 3, 3) {
      Start-Sleep -Seconds $wait
      $visible += @(Get-Process cmd, conhost, OpenConsole, WindowsTerminal -ErrorAction SilentlyContinue | Where-Object {
          try { $_.MainWindowHandle -ne 0 -and $_.StartTime -gt $t0 } catch { $false }
        })
    }
    for ($k = 0; $k -lt 20 -and -not $ran; $k++) { Start-Sleep -Seconds 1; $ran = Test-Path (Join-Path $dir "ran.txt") }
    Write-Host ("ran the command:        " + $ran)
    Write-Host ("visible windows opened: " + @($visible | Select-Object -Unique).Count)
  } finally {
    Remove-BotTasks $name
    Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "self-test task removed."
  }
  if (-not $ran -or @($visible | Select-Object -Unique).Count -gt 0) { exit 1 }
  exit 0
}

if ($Unregister) {
  Remove-BotTasks $TaskName
  Write-Host "removed $TaskName (the bot no longer runs by itself)"
  exit 0
}

$envFile = Join-Path $Folder ".env"
if (-not (Test-Path $envFile)) { throw "$Folder has no .env yet: run npm run setup first." }
$envText = Get-Content $envFile -Raw
if ($envText -notmatch "(?m)^PASS_COMMAND=\S") { throw ".env has no PASS_COMMAND (which AI runs the research): run npm run setup." }
if ($envText -notmatch "(?m)^LIQUIDITY_WALLET=0x[0-9a-fA-F]{40}") { throw ".env has no LIQUIDITY_WALLET: run npm run setup." }
if ($DailyAt.Count -eq 0) {
  $DailyAt = @("11:00", "21:00")
  if ($envText -match "(?m)^CYCLE_STARTS=(.+)$") { $DailyAt = @($Matches[1].Trim()) }
}
# -File passes a list as one string ("-DailyAt 09:00,18:00"): split on commas
$slots = @($DailyAt | ForEach-Object { $_ -split "," } | Where-Object { $_.Trim() } | ForEach-Object { Resolve-DailyTime $_ } | Sort-Object { $_.TimeOfDay })
if ($slots.Count -eq 0) { throw "no times given" }

# each slot retries until $RetryEveryMinutes before the next one begins
$minutes = @($slots | ForEach-Object { [int]$_.TimeOfDay.TotalMinutes })
$repeatFor = @(for ($k = 0; $k -lt $slots.Count; $k++) {
    $gap = if ($k + 1 -lt $minutes.Count) { $minutes[$k + 1] - $minutes[$k] } else { $minutes[0] + 1440 - $minutes[$k] }
    New-TimeSpan -Minutes ([math]::Max($gap - $RetryEveryMinutes, $RetryEveryMinutes))
  })
Remove-BotTasks $TaskName
Register-BotTask -Name $TaskName -Dir $Folder -Argument "--headless cmd.exe /d /c scripts\run-cycle.cmd" -Starts $slots -RepeatFor $repeatFor
# the times the cycles start (cycle.ts reads them from .env, so the two always agree)
$times = (@($slots) | ForEach-Object { $_.ToString("HH:mm") }) -join ","
if ($envText -match "(?m)^CYCLE_STARTS=") { $envText = $envText -replace "(?m)^CYCLE_STARTS=.*$", ("CYCLE_STARTS=" + $times) } else { $envText = $envText.TrimEnd() + "`r`nCYCLE_STARTS=" + $times + "`r`n" }
[System.IO.File]::WriteAllText($envFile, $envText)
Write-Host ("Scheduled $TaskName : daily at " + ($times -replace ",", " and ") + ", no window. Output: .passes\scheduler.log")
Write-Host "Stop it any time with: powershell -ExecutionPolicy Bypass -File scripts\schedule.ps1 -Unregister"
