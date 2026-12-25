[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$TaskName = "JP-Shopping-Outlet-Scraper-OnBoot",

    [ValidateSet("all", "mk", "coach")]
    [string]$Brand = "coach",

    [ValidateRange(0, 3600)]
    [int]$DelaySeconds = 60,

    [ValidatePattern('^$|^\d{2}:\d{2}$')]
    [string]$DailyTime = "10:00",

    [string]$PythonPath = "",

    [switch]$Unregister
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ScriptDir = $PSScriptRoot
$RunnerScript = Join-Path $ScriptDir "run_on_boot.ps1"
$CurrentUser = "$env:USERDOMAIN\$env:USERNAME"

if ($Unregister) {
    $Existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $Existing) {
        Write-Output "Scheduled task '$TaskName' does not exist."
        exit 0
    }
    if ($PSCmdlet.ShouldProcess($TaskName, "Unregister scheduled task")) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Output "Unregistered scheduled task '$TaskName'."
    }
    exit 0
}

if (-not (Test-Path -LiteralPath $RunnerScript)) {
    throw "Boot runner script not found: $RunnerScript"
}

$ArgParts = @(
    "-NoProfile",
    "-WindowStyle", "Hidden",
    "-ExecutionPolicy", "Bypass",
    "-File", "`"$RunnerScript`"",
    "-Brand", $Brand
)
if ($PythonPath) {
    $ArgParts += @("-PythonPath", "`"$PythonPath`"")
}
$ActionArgs = $ArgParts -join " "

$PowerShellExe = Join-Path $PSHOME "powershell.exe"
$Action = New-ScheduledTaskAction `
    -Execute $PowerShellExe `
    -Argument $ActionArgs `
    -WorkingDirectory $ScriptDir

$Triggers = @()
$LogonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $CurrentUser
if ($DelaySeconds -gt 0) {
    $LogonTrigger.Delay = "PT${DelaySeconds}S"
}
$Triggers += $LogonTrigger

if ($DailyTime) {
    $DailyTrigger = New-ScheduledTaskTrigger -Daily -At $DailyTime
    $Triggers += $DailyTrigger
}

$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RunOnlyIfNetworkAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
    -MultipleInstances IgnoreNew

$Principal = New-ScheduledTaskPrincipal `
    -UserId $CurrentUser `
    -LogonType Interactive `
    -RunLevel Limited

$DailyDesc = if ($DailyTime) { "and daily at $DailyTime (catch-up if missed)" } else { "" }
$Description = "Auto-run JP Outlet Scraper (brand=$Brand) once per day on user logon $DailyDesc.".Trim()

if ($PSCmdlet.ShouldProcess($TaskName, "Register scheduled task ($ActionArgs)")) {
    Register-ScheduledTask `
        -TaskName $TaskName `
        -Action $Action `
        -Trigger $Triggers `
        -Settings $Settings `
        -Principal $Principal `
        -Description $Description `
        -Force | Out-Null

    Write-Output "Registered scheduled task '$TaskName':"
    Write-Output "  User        : $CurrentUser (Interactive, Limited)"
    Write-Output "  Trigger     : At logon (delay ${DelaySeconds}s)$(if ($DailyTime) { " + Daily at $DailyTime (StartWhenAvailable)" })"
    Write-Output "  Brand       : $Brand"
    Write-Output "  Runner      : $RunnerScript"
    Write-Output ""
    Write-Output "Useful commands:"
    Write-Output "  Run task now   : Start-ScheduledTask -TaskName '$TaskName'"
    Write-Output "  Force re-run   : powershell -ExecutionPolicy Bypass -File `"$RunnerScript`" -Brand $Brand -Force"
    Write-Output "  Remove task    : powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Unregister"
}
