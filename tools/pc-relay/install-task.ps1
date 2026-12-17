# THE OFFICE PC RELAY (HIS PICK 17.12.2026): copies pbx-relay.mjs into the run folder and creates the Windows task that
# runs it every 15 minutes, Monday to Friday, 07:30-18:00. Run it yourself in PowerShell; it never touches .env.local.
param(
  [string]$RunFolder = "$env:USERPROFILE\Desktop\WF\Local Repo\Projects\College CRM\pc-pbx-relay"
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $RunFolder | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'pbx-relay.mjs') (Join-Path $RunFolder 'pbx-relay.mjs')
$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$RunFolder\pbx-relay.mjs`"" -WorkingDirectory $RunFolder
$days = 'Monday','Tuesday','Wednesday','Thursday','Friday'
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $days -At 07:30
$trigger.Repetition = (New-ScheduledTaskTrigger -Once -At 07:30 -RepetitionInterval (New-TimeSpan -Minutes 15) -RepetitionDuration (New-TimeSpan -Hours 10 -Minutes 30)).Repetition
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 12)
Register-ScheduledTask -TaskName 'Intake phone call list relay' -Action $action -Trigger $trigger -Settings $settings -Description 'Reads the phone system call list and posts it to Intake (pbx-relay.mjs).' -Force | Out-Null
Write-Output "Task 'Intake phone call list relay' created. Run folder: $RunFolder"
