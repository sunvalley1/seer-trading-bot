<#
.SYNOPSIS
  Puts "Approve Seer trades" on your desktop: a double-click opens a window that shows the bot's waiting trades and
  asks you about each one (npm run approve). `npm run setup` makes it in approve mode. -Remove takes it away.
#>
param(
  [string] $Folder = (Split-Path -Parent $PSScriptRoot),
  [switch] $Remove
)
$ErrorActionPreference = "Stop"
$link = Join-Path ([Environment]::GetFolderPath("Desktop")) "Approve Seer trades.lnk"
if ($Remove) {
  if (Test-Path $link) { Remove-Item $link -Force; Write-Host "removed $link" }
  exit 0
}
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($link)
$s.TargetPath = Join-Path $Folder "scripts\approve.cmd"
$s.WorkingDirectory = $Folder
$s.Description = "Approve or decline the trades your Seer bot proposes"
$s.Save()
Write-Host "Desktop shortcut: Approve Seer trades"
