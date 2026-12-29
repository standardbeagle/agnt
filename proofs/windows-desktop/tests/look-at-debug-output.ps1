# What `winapp run --debug-output` says about an app when a button's code throws.
param([string]$Winapp, [string]$Name)
$project = "$PSScriptRoot/../samples/$Name/$Name.csproj" | Resolve-Path
$run = Start-Process $Winapp -PassThru -NoNewWindow -RedirectStandardOutput out.txt -RedirectStandardError err.txt `
    -ArgumentList 'run', $project.Path, '-p', 'WindowsPackageType=None', '--debug-output'
& $Winapp ui wait-for save -a $Name --timeout 90000 --quiet
if ($LASTEXITCODE) { Start-Sleep 20; & $Winapp ui wait-for save -a $Name --timeout 60000 } # "no app yet" ends at once
& $Winapp ui invoke fail -a $Name
& $Winapp ui list-windows -a $Name
& $Winapp ui inspect -a $Name --interactive
# Bounds how long there is to say something; there is no event for "nothing more comes".
if (-not $run.WaitForExit(15000)) { Write-Host '(the app is still running)'; Get-Process $Name -ErrorAction SilentlyContinue | Stop-Process; $run.WaitForExit(15000) | Out-Null }
Get-Content out.txt, err.txt
