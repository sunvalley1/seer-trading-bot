<#
.SYNOPSIS
  Puts "Approve Seer trades" on your desktop: a double-click opens a window that shows the bot's waiting trades and
  asks you about each one (npm run approve). `npm start` makes it in approve mode. -Remove takes it away.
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
# Through the Explorer's own object, beginning with an empty file. The usual one (WScript.Shell) knows only the letters of one part
# of the world: in the folder of somebody whose Windows account is written in Persian, say, it makes no shortcut at all.
[System.IO.File]::WriteAllBytes($link, @())
$s = (New-Object -ComObject Shell.Application).NameSpace((Split-Path -Parent $link)).ParseName((Split-Path -Leaf $link)).GetLink
$s.Path = Join-Path $Folder "scripts\approve.cmd"
$s.WorkingDirectory = $Folder
$s.Description = "Approve or decline the trades your Seer bot proposes"
$s.Save()
Write-Host "Desktop shortcut: Approve Seer trades"
