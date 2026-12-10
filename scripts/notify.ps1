<#
.SYNOPSIS
  Shows a Windows notification. The bot uses it in approve mode to tell you trades are waiting for your approval.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\notify.ps1 -Title "Seer bot: 2 trades waiting" -Message "Open 'Approve Seer trades' on your desktop."
#>
param(
  [string] $Title = "Seer bot",
  [string] $Message = ""
)
$ErrorActionPreference = "Stop"
$esc = { param($s) [System.Security.SecurityElement]::Escape([string]$s) }
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>" + (& $esc $Title) + "</text><text>" + (& $esc $Message) + "</text></binding></visual></toast>")
  $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
  # shown as coming from Windows PowerShell, which every Windows 10 and 11 machine has registered
  $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
} catch {
  # no notifications (an old Windows, a locked-down machine): the log still says it, and the shortcut still works
  Write-Output ("could not show a notification: " + $_.Exception.Message)
  exit 1
}
