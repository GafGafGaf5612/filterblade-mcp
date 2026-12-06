#requires -Version 5.1
<#
.SYNOPSIS
  Register a Windows Task Scheduler job that saves a local filter backup on a schedule.
.DESCRIPTION
  Runs scripts/backup-once.ts through node/tsx with FILTERBLADE_CDP_PORT set, writing a timestamped
  save file into state/. The MCP server does not need to be running, but the FilterBlade Chrome
  session must be open and logged in.
.EXAMPLE
  powershell -NoProfile -File scripts/install-backup-task.ps1 -Port 52629
  powershell -NoProfile -File scripts/install-backup-task.ps1 -Port 52629 -At 02:30 -TaskName "FilterBlade backup"
#>
param(
  [Parameter(Mandatory = $true)]
  [int]$Port,
  [string]$At = "03:00",
  [string]$TaskName = "FilterBlade MCP backup",
  [switch]$Remove
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($Remove) {
  if ($task) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output "Removed scheduled task '$TaskName'."
  } else {
    Write-Output "Scheduled task '$TaskName' was not registered."
  }
  return
}

$command = "Set-Location -LiteralPath '$root'; `$env:FILTERBLADE_CDP_PORT='$Port'; node --import tsx scripts/backup-once.ts"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -Command `"$command`""
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

if ($task) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal | Out-Null
Write-Output ([pscustomobject]@{
  taskName = $TaskName
  at = $At
  port = $Port
  script = (Join-Path $root "scripts/backup-once.ts")
})
