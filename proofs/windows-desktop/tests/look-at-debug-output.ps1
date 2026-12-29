# What `winapp run --debug-output` says about an app when a button's code throws.
param([string]$Winapp, [string]$Name)
$project = "$PSScriptRoot/../samples/$Name/$Name.csproj" | Resolve-Path
$run = Start-Process $Winapp -PassThru -NoNewWindow -RedirectStandardOutput out.txt -RedirectStandardError err.txt `
    -ArgumentList 'run', $project.Path, '-p', 'WindowsPackageType=None', '--debug-output'
# winapp gives up at once while there is no such app, so wait for the process first.
$deadline = (Get-Date).AddSeconds(120)
while (-not ($app = Get-Process $Name -ErrorAction SilentlyContinue)) {
    if ($run.HasExited -or (Get-Date) -gt $deadline) { Get-Content out.txt, err.txt; throw "$Name did not start" }
    Start-Sleep -Milliseconds 300
}
& $Winapp ui wait-for save -a $app.Id --timeout 30000
if ($LASTEXITCODE) { throw "$Name did not open its window" }
& $Winapp ui invoke fail -a $app.Id
& $Winapp ui list-windows -a $app.Id
& $Winapp ui inspect -a $app.Id --interactive
# Bounds how long there is to say something; there is no event for "nothing more comes".
if (-not $run.WaitForExit(15000)) { Write-Host '(the app is still running)'; Get-Process $Name -ErrorAction SilentlyContinue | Stop-Process; $run.WaitForExit(15000) | Out-Null }
Get-Content out.txt, err.txt
Get-ChildItem "$env:TEMP/winapp-dumps/*.log" | ForEach-Object { Write-Host "--- $($_.Name)"; Select-String -Path $_ -Pattern 'xception' | Select-Object -First 12 | ForEach-Object Line }
exit 0
