# test-reconnect.ps1
# Windows reconnection tests for agnt daemon

param(
    [string]$AgntPath = "agnt.exe",
    [string]$SocketPath = "$env:TEMP\agnt-test-reconnect.sock",
    # A file for desktop heap samples taken while the tests run. Off when empty.
    # It changes no verdict.
    [string]$SampleDesktopHeap = ""
)

$ErrorActionPreference = "Stop"

# Colors for output
function Write-TestHeader($message) {
    Write-Host "`n=== $message ===" -ForegroundColor Cyan
}

function Write-Success($message) {
    Write-Host "[OK] $message" -ForegroundColor Green
}

function Write-Failure($message) {
    Write-Host "[FAIL] $message" -ForegroundColor Red
}

function Write-Info($message) {
    Write-Host "[INFO] $message" -ForegroundColor Yellow
}

function Convert-AgntInfo($output) {
    $text = ($output | Out-String).Trim()
    if ($text -notmatch "Daemon v(?<version>\S+)") {
        throw "agnt command did not produce daemon info: $text"
    }

    $version = $Matches.version
    $uptime = "unknown"
    if ($text -match "(?m)^Uptime:\s*(?<uptime>.+)$") {
        $uptime = $Matches.uptime.Trim()
    }

    return [pscustomobject]@{
        version = $version
        uptime = $uptime
        raw = $text
    }
}

function Invoke-AgntInfo {
    $output = & $AgntPath daemon info --socket $SocketPath 2>&1
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        # A client that dies without a word was killed (exit code 1) or never
        # got through Windows' own process start (0xC0000142): only the code
        # and what else is running tell the two apart.
        $running = Get-Process | Group-Object ProcessName | Sort-Object Count -Descending |
            Select-Object -First 12 | ForEach-Object { "$($_.Name)=$($_.Count)" }
        Write-Info ("daemon info exited with {0} (0x{0:X8}); running: {1}" -f $code, ($running -join " "))
        Write-Host ($output | Out-String)
        # Beside a sampler, filling the heap would show up as a shortage.
        & "$PSScriptRoot\record-desktop-heap.ps1" -NoFill:([bool]$SampleDesktopHeap)
        throw "daemon info failed: $($output | Out-String)"
    }
    return Convert-AgntInfo $output
}

# Helper: Wait for daemon to be ready
function Wait-DaemonReady {
    param([int]$TimeoutSeconds = 5)

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $result = & $AgntPath daemon status --socket $SocketPath 2>$null
            if ($LASTEXITCODE -eq 0) {
                return $true
            }
        } catch {}
        Start-Sleep -Milliseconds 100
    }
    return $false
}

# Helper: Wait for daemon to stop
function Wait-DaemonStopped {
    param([int]$TimeoutSeconds = 5)

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            & $AgntPath daemon status --socket $SocketPath 2>$null | Out-Null
            if ($LASTEXITCODE -ne 0) {
                return $true
            }
        } catch {
            return $true
        }
        Start-Sleep -Milliseconds 100
    }
    return $false
}

# Helper: Start daemon
function Start-TestDaemon {
    Write-Info "Starting daemon on socket: $SocketPath"

    $job = Start-Job -ScriptBlock {
        param($agnt, $sock)
        & $agnt daemon start --socket $sock 2>&1
    } -ArgumentList $AgntPath, $SocketPath

    if (-not (Wait-DaemonReady -TimeoutSeconds 5)) {
        Stop-Job $job -ErrorAction SilentlyContinue
        Remove-Job $job -ErrorAction SilentlyContinue
        throw "Daemon failed to start"
    }

    return $job
}

# Helper: Stop daemon
function Stop-TestDaemon {
    param($job)

    try {
        & $AgntPath daemon stop --socket $SocketPath 2>$null | Out-Null
    } catch {}

    Start-Sleep -Seconds 1

    if ($job) {
        Stop-Job $job -ErrorAction SilentlyContinue
        Remove-Job $job -ErrorAction SilentlyContinue
    }
}

# Helper: Kill the test daemon. Only processes started on this script's own
# socket are matched, never a developer's real daemon or any other agnt process.
function Kill-Daemon {
    $processes = Get-CimInstance Win32_Process -Filter "Name LIKE 'agnt%'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($SocketPath) }
    foreach ($proc in $processes) {
        Write-Info "Killing test daemon process: $($proc.ProcessId)"
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }

    # Wait for processes to be gone
    Start-Sleep -Milliseconds 500
}

# Cleanup before tests
function Cleanup {
    Write-Info "Cleaning up any existing daemon..."

    # Try graceful stop first
    try {
        & $AgntPath daemon stop --socket $SocketPath 2>$null | Out-Null
    } catch {}

    # Kill any remaining processes
    Kill-Daemon

    # Remove socket file
    if (Test-Path $SocketPath) {
        Remove-Item $SocketPath -Force -ErrorAction SilentlyContinue
    }

    Start-Sleep -Seconds 1
}

# Test 1: Kill daemon and verify client reconnects
function Test-KillDaemonReconnect {
    Write-TestHeader "Test 1: Kill daemon and verify client reconnects"

    try {
        # Start daemon
        $daemonJob = Start-TestDaemon
        Write-Success "Daemon started"

        # Get daemon info to verify connection
        $info = Invoke-AgntInfo
        Write-Success "Connected to daemon v$($info.version)"

        # Kill the daemon process (simulate crash)
        Write-Info "Killing daemon process to simulate crash..."
        Kill-Daemon

        if (-not (Wait-DaemonStopped -TimeoutSeconds 3)) {
            throw "Daemon did not stop after kill"
        }
        Write-Success "Daemon process killed"

        # Restart daemon and verify the client can reconnect.
        Write-Info "Restarting daemon and reconnecting..."
        $daemonJob = Start-TestDaemon
        $info2 = Invoke-AgntInfo

        Write-Success "Client reconnected to restarted daemon"
        Write-Success "New daemon v$($info2.version) running"

        return $true
    }
    catch {
        Write-Failure $_.Exception.Message
        return $false
    }
    finally {
        Cleanup
    }
}

# Test 2: Graceful daemon restart with client recovery
function Test-GracefulRestart {
    Write-TestHeader "Test 2: Graceful daemon restart with client recovery"

    try {
        # Start daemon
        $daemonJob = Start-TestDaemon
        Write-Success "Daemon started"

        # Get initial info
        $info = Invoke-AgntInfo
        Write-Success "Connected to daemon v$($info.version), uptime: $($info.uptime)"

        # Graceful stop
        Write-Info "Stopping daemon gracefully..."
        & $AgntPath daemon stop --socket $SocketPath 2>&1 | Out-Null

        if (-not (Wait-DaemonStopped -TimeoutSeconds 5)) {
            throw "Daemon did not stop gracefully"
        }
        Write-Success "Daemon stopped gracefully"

        # Restart daemon and verify the client can reconnect.
        Write-Info "Restarting daemon and reconnecting..."
        $daemonJob = Start-TestDaemon
        $info2 = Invoke-AgntInfo

        Write-Success "Client reconnected to restarted daemon"
        Write-Success "New daemon v$($info2.version) running"

        return $true
    }
    catch {
        Write-Failure $_.Exception.Message
        return $false
    }
    finally {
        Cleanup
    }
}

# Test 3: Socket file deletion with recovery
function Test-SocketDeletion {
    Write-TestHeader "Test 3: Socket file deletion with recovery"

    try {
        # Start daemon
        $daemonJob = Start-TestDaemon
        Write-Success "Daemon started"

        # Verify connection
        $info = Invoke-AgntInfo
        Write-Success "Connected to daemon v$($info.version)"

        # Delete socket file while daemon running
        Write-Info "Deleting socket file while daemon is running..."
        if (Test-Path $SocketPath) {
            Remove-Item $SocketPath -Force
            Write-Success "Socket file deleted"
        }

        # Restart daemon and verify the client can reconnect after losing the socket.
        Write-Info "Restarting daemon after socket deletion..."
        Stop-TestDaemon $daemonJob
        $daemonJob = Start-TestDaemon
        $info2 = Invoke-AgntInfo

        Write-Success "Client reconnected after socket recovery"
        Write-Success "New daemon v$($info2.version) running"

        return $true
    }
    catch {
        Write-Failure $_.Exception.Message
        return $false
    }
    finally {
        Cleanup
    }
}

# Test 4: Multiple rapid reconnections
function Test-RapidReconnections {
    Write-TestHeader "Test 4: Multiple rapid reconnections"

    try {
        $successCount = 0
        $iterations = 5

        for ($i = 1; $i -le $iterations; $i++) {
            Write-Info "Iteration $i of $iterations"

            # Start daemon
            $daemonJob = Start-TestDaemon

            # Use client
            $info = Invoke-AgntInfo
            Write-Success "Connected on iteration $i"
            $successCount++

            # Stop daemon
            Stop-TestDaemon $daemonJob

            Start-Sleep -Milliseconds 200
        }

        if ($successCount -eq $iterations) {
            Write-Success "All $iterations iterations succeeded"
            return $true
        }
        else {
            Write-Failure "Only $successCount of $iterations iterations succeeded"
            return $false
        }
    }
    catch {
        Write-Failure $_.Exception.Message
        return $false
    }
    finally {
        Cleanup
    }
}

# Test 5: Client operations survive daemon restart
function Test-ClientOperationsDuringRestart {
    Write-TestHeader "Test 5: Client operations survive daemon restart"

    try {
        # Start daemon
        $daemonJob = Start-TestDaemon
        Write-Success "Daemon started"

        # Start a long-running process via client
        Write-Info "Starting a background process..."
        & $AgntPath --socket $SocketPath 2>&1 | Out-Null

        # Kill daemon
        Write-Info "Killing daemon while process running..."
        Kill-Daemon

        if (-not (Wait-DaemonStopped -TimeoutSeconds 3)) {
            throw "Daemon did not stop"
        }

        # Restart daemon and verify the client can reconnect.
        Write-Info "Restarting daemon and querying daemon info..."
        $daemonJob = Start-TestDaemon
        $result = Invoke-AgntInfo

        Write-Success "Client reconnected after daemon restart"
        Write-Success "Daemon v$($result.version) running"

        return $true
    }
    catch {
        Write-Failure $_.Exception.Message
        return $false
    }
    finally {
        Cleanup
    }
}

# Helper: Start the desktop heap sampler and wait for its first sample. Returns
# $null when it could not start; that is printed and fails no test.
function Start-HeapSampler {
    $signal = "agnt-heap-$([guid]::NewGuid())"
    $sampler = @{ Process = $null }
    try {
        $sampler.Ready = New-Object Threading.EventWaitHandle($false, "ManualReset", "$signal-ready")
        $sampler.Stop = New-Object Threading.EventWaitHandle($false, "ManualReset", "$signal-stop")
        $start = New-Object Diagnostics.ProcessStartInfo
        $start.FileName = (Get-Process -Id $PID).Path
        $start.Arguments = "-NoProfile -NonInteractive -File `"$PSScriptRoot\record-desktop-heap.ps1`" -SampleTo `"$SampleDesktopHeap`" -Signal $signal -ParentId $PID"
        $start.UseShellExecute = $false
        $sampler.Process = [Diagnostics.Process]::Start($start)
        if (-not $sampler.Ready.WaitOne(30000)) { throw "no sample within 30 seconds" }
        return $sampler
    } catch {
        Write-Info "Desktop heap is not sampled: $_"
        Stop-HeapSampler $sampler
        return $null
    }
}

# Helper: Stop the desktop heap sampler and wait until its process is gone.
function Stop-HeapSampler($sampler) {
    try {
        if ($sampler.Process) {
            if ($sampler.Process.HasExited) {
                Write-Info "The desktop heap sampler had already ended, with exit code $($sampler.Process.ExitCode)"
            } else {
                $sampler.Stop.Set() | Out-Null
                if (-not $sampler.Process.WaitForExit(10000)) {
                    Write-Info "The desktop heap sampler did not stop within 10 seconds, killing it"
                    $sampler.Process.Kill()
                    $sampler.Process.WaitForExit()
                }
            }
        }
    } catch {
        Write-Info "The desktop heap sampler could not be stopped: $_"
    } finally {
        foreach ($part in $sampler.Process, $sampler.Ready, $sampler.Stop) { if ($part) { $part.Dispose() } }
    }
}

# A test function's result is its pass/fail verdict only when it is exactly one
# boolean. Stray command output turns it into an array, which is truthy even
# when the test returned $false, so anything else counts as a failure.
function Get-TestVerdict($result) {
    if ($result -is [bool]) {
        return $result
    }
    Write-Failure "test returned stray output instead of a boolean: $($result | Out-String)"
    return $false
}

# Main execution
Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host "   agnt Windows Reconnection Tests" -ForegroundColor Cyan
Write-Host "========================================`n" -ForegroundColor Cyan

Write-Info "Using agnt binary: $AgntPath"
Write-Info "Test socket path: $SocketPath"

# Verify agnt exists
if (-not (Test-Path $AgntPath)) {
    Write-Failure "agnt binary not found at: $AgntPath"
    Write-Info "Build it with: go build -o agnt.exe ./cmd/agnt/"
    exit 1
}

$heapSampler = $null
if ($SampleDesktopHeap) {
    # The sampler may run in another directory than this session's location.
    $SampleDesktopHeap = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($SampleDesktopHeap)
    $heapSampler = Start-HeapSampler
}

try {
    # Initial cleanup
    Cleanup

    # Run tests
    $results = @()
    $results += @{ Name = "Kill daemon reconnect"; Passed = (Get-TestVerdict (Test-KillDaemonReconnect)) }
    $results += @{ Name = "Graceful restart"; Passed = (Get-TestVerdict (Test-GracefulRestart)) }
    $results += @{ Name = "Socket deletion recovery"; Passed = (Get-TestVerdict (Test-SocketDeletion)) }
    $results += @{ Name = "Rapid reconnections"; Passed = (Get-TestVerdict (Test-RapidReconnections)) }
    $results += @{ Name = "Operations during restart"; Passed = (Get-TestVerdict (Test-ClientOperationsDuringRestart)) }

    # Final cleanup
    Cleanup
} finally {
    if ($heapSampler) {
        Stop-HeapSampler $heapSampler
        & "$PSScriptRoot\record-desktop-heap.ps1" -Summarize $SampleDesktopHeap
    }
}

# Summary
Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host "           Test Summary" -ForegroundColor Cyan
Write-Host "========================================`n" -ForegroundColor Cyan

$passCount = 0
$failCount = 0

foreach ($result in $results) {
    if ($result.Passed) {
        Write-Success $result.Name
        $passCount++
    }
    else {
        Write-Failure $result.Name
        $failCount++
    }
}

Write-Host "`nTotal: $($results.Count) tests" -ForegroundColor White
Write-Host "Passed: $passCount" -ForegroundColor Green
Write-Host "Failed: $failCount" -ForegroundColor $(if ($failCount -gt 0) { "Red" } else { "Green" })

if ($failCount -gt 0) {
    exit 1
}
else {
    Write-Host "`nAll tests passed!" -ForegroundColor Green
    exit 0
}
