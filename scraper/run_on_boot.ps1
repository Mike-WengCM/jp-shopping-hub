[CmdletBinding()]
param(
    [ValidateSet("all", "mk", "coach")]
    [string]$Brand = "all",

    [switch]$Force,

    [switch]$DryRun,

    [int]$NetworkTimeoutSec = 180,

    [int]$NetworkPollSec = 5,

    [int]$LogRetentionDays = 14,

    [string]$PythonPath = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ScriptDir = $PSScriptRoot
$LogDir = Join-Path $ScriptDir "logs"
$Null = New-Item -ItemType Directory -Path $LogDir -Force

$Today = (Get-Date).ToString("yyyy-MM-dd")
$Timestamp = (Get-Date).ToString("yyyy-MM-dd_HHmmss")
$MarkerFile = Join-Path $LogDir ".last_boot_success_$Brand"
$HistoryFile = Join-Path $LogDir "boot_history.log"
$LogFile = Join-Path $LogDir "boot_${Brand}_${Timestamp}.log"

function Write-HistoryLine {
    param([string]$Message)
    $Line = "[{0}] {1}" -f (Get-Date).ToString("yyyy-MM-dd HH:mm:ss"), $Message
    Write-Output $Line
    Add-Content -Path $HistoryFile -Value $Line -Encoding UTF8
}

function Write-RunLog {
    param([string]$Message)
    $Line = "[{0}] {1}" -f (Get-Date).ToString("yyyy-MM-dd HH:mm:ss"), $Message
    Write-Output $Line
    Add-Content -Path $LogFile -Value $Line -Encoding UTF8
}

function Resolve-PythonExecutable {
    param([string]$ExplicitPath, [string]$BaseDir)

    if ($ExplicitPath) {
        if (Test-Path -LiteralPath $ExplicitPath) {
            return (Resolve-Path -LiteralPath $ExplicitPath).Path
        }
        throw "Specified Python executable not found: $ExplicitPath"
    }

    $ParentDir = Split-Path -Parent $BaseDir
    $Candidates = @(
        (Join-Path $BaseDir ".venv\Scripts\python.exe"),
        (Join-Path $BaseDir "venv\Scripts\python.exe"),
        (Join-Path $ParentDir ".venv\Scripts\python.exe"),
        (Join-Path $ParentDir "venv\Scripts\python.exe")
    )

    foreach ($Candidate in $Candidates) {
        if (Test-Path -LiteralPath $Candidate) {
            return $Candidate
        }
    }

    $Cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($Cmd -and $Cmd.Source) {
        return $Cmd.Source
    }

    throw "Could not locate python.exe. Install Python or pass -PythonPath."
}

function Test-TcpPort {
    param(
        [string]$TargetHost,
        [int]$Port = 443,
        [int]$TimeoutMs = 3000
    )

    $Client = New-Object System.Net.Sockets.TcpClient
    try {
        $Async = $Client.BeginConnect($TargetHost, $Port, $null, $null)
        $Connected = $Async.AsyncWaitHandle.WaitOne($TimeoutMs, $false)
        if (-not $Connected) {
            return $false
        }
        $Client.EndConnect($Async)
        return $true
    } catch {
        return $false
    } finally {
        $Client.Dispose()
    }
}

function Test-InternetReady {
    try {
        $Addrs = [System.Net.Dns]::GetHostAddresses("www.michaelkorsoutlet.jp")
        if (-not $Addrs -or $Addrs.Count -eq 0) {
            return $false
        }
    } catch {
        return $false
    }

    return (Test-TcpPort -TargetHost "1.1.1.1" -Port 443 -TimeoutMs 3000) -or `
           (Test-TcpPort -TargetHost "8.8.8.8" -Port 443 -TimeoutMs 3000)
}

function Prune-OldLogs {
    param([string]$Directory, [int]$Days)
    if ($Days -le 0) {
        return
    }
    $Cutoff = (Get-Date).AddDays(-$Days)
    Get-ChildItem -Path $Directory -Filter "boot_*.log" -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ne "boot_history.log" -and $_.LastWriteTime -lt $Cutoff } |
        Remove-Item -Force -ErrorAction SilentlyContinue
}

$MutexName = "Local\JpShoppingOutletScraperBoot_$Brand"
$CreatedNew = $false
$Mutex = New-Object System.Threading.Mutex($false, $MutexName, [ref]$CreatedNew)
$LockAcquired = $false

try {
    try {
        $LockAcquired = $Mutex.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
        $LockAcquired = $true
    }

    if (-not $LockAcquired) {
        Write-HistoryLine "SKIP (brand=$Brand): another boot scraper instance is already running."
        exit 0
    }

    if (-not $Force -and (Test-Path -LiteralPath $MarkerFile)) {
        $LastRunDate = (Get-Content -LiteralPath $MarkerFile -Raw -Encoding UTF8 -ErrorAction SilentlyContinue)
        if ($LastRunDate) {
            $LastRunDate = $LastRunDate.Trim()
        }
        if ($LastRunDate -eq $Today) {
            Write-HistoryLine "SKIP (brand=$Brand): already completed today ($Today). Pass -Force to override."
            exit 0
        }
    }

    Prune-OldLogs -Directory $LogDir -Days $LogRetentionDays

    $ResolvedPython = Resolve-PythonExecutable -ExplicitPath $PythonPath -BaseDir $ScriptDir
    Write-RunLog "Boot scraper started (brand=$Brand, force=$Force, dryRun=$DryRun, python=$ResolvedPython)"

    $Deadline = (Get-Date).AddSeconds($NetworkTimeoutSec)
    $NetworkReady = $false
    while ((Get-Date) -lt $Deadline) {
        if (Test-InternetReady) {
            $NetworkReady = $true
            break
        }
        Write-RunLog "Waiting for internet connection..."
        Start-Sleep -Seconds $NetworkPollSec
    }

    if (-not $NetworkReady) {
        Write-RunLog "ERROR: internet not ready within ${NetworkTimeoutSec}s; aborting without updating daily marker."
        Write-HistoryLine "FAIL (brand=$Brand): network timeout (${NetworkTimeoutSec}s). See $($LogFile)"
        exit 2
    }

    Write-RunLog "Internet connection verified."

    if ($DryRun) {
        Write-RunLog "DryRun enabled; skipping main.py execution and daily marker update."
        Write-HistoryLine "DRYRUN (brand=$Brand): checks passed. See $($LogFile)"
        exit 0
    }

    $PyOutLog = Join-Path $LogDir "tmp_out_${Brand}_${Timestamp}.log"
    $PyErrLog = Join-Path $LogDir "tmp_err_${Brand}_${Timestamp}.log"

    $PrevEncoding = $env:PYTHONIOENCODING
    $PrevUtf8 = $env:PYTHONUTF8
    $env:PYTHONIOENCODING = "utf-8"
    $env:PYTHONUTF8 = "1"

    $ExitCode = 1
    Push-Location -LiteralPath $ScriptDir
    try {
        $Proc = Start-Process `
            -FilePath $ResolvedPython `
            -ArgumentList @("-u", "main.py", "--brand", $Brand, "--once") `
            -WorkingDirectory $ScriptDir `
            -NoNewWindow `
            -Wait `
            -PassThru `
            -RedirectStandardOutput $PyOutLog `
            -RedirectStandardError $PyErrLog
        $ExitCode = $Proc.ExitCode
    } finally {
        Pop-Location
        $env:PYTHONIOENCODING = $PrevEncoding
        $env:PYTHONUTF8 = $PrevUtf8

        foreach ($TempLog in @($PyOutLog, $PyErrLog)) {
            if (Test-Path -LiteralPath $TempLog) {
                $Content = Get-Content -LiteralPath $TempLog -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
                if ($Content) {
                    Add-Content -Path $LogFile -Value $Content.TrimEnd("`r", "`n") -Encoding UTF8
                }
                Remove-Item -LiteralPath $TempLog -Force -ErrorAction SilentlyContinue
            }
        }
    }

    if ($ExitCode -eq 0) {
        Set-Content -Path $MarkerFile -Value $Today -Encoding UTF8 -NoNewline
        Write-RunLog "Scrape finished cleanly (exitCode=0). Recorded daily marker: $Today"
        Write-HistoryLine "OK (brand=$Brand): completed successfully. See $($LogFile)"
        exit 0
    }

    Write-RunLog "ERROR: main.py exited with code $ExitCode. Daily marker NOT updated so next boot can retry."
    Write-HistoryLine "FAIL (brand=$Brand): exit code $ExitCode. See $($LogFile)"
    exit $ExitCode
} finally {
    if ($LockAcquired) {
        try { $Mutex.ReleaseMutex() } catch {}
    }
    $Mutex.Dispose()
}
