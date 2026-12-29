# What `winapp run --debug-output` says about each app when a button's code throws.
param([string]$Winapp, [string]$Artifacts)
foreach ($name in 'WinFormsEntry', 'WpfEntry') {
    Write-Host "##### $name"
    $run = Start-Process $Winapp -PassThru -NoNewWindow -RedirectStandardOutput "$name.out" -RedirectStandardError "$name.err" `
        -ArgumentList 'run', (Resolve-Path "$Artifacts/app/$name").Path, '--debug-output'
    & $Winapp ui wait-for save -a $name --timeout 45000
    & $Winapp ui invoke fail -a $name
    & $Winapp ui list-windows -a $name
    # Bounds how long there is to say something; there is no event for "nothing more comes".
    $run.WaitForExit(15000) | Out-Null
    if (-not $run.HasExited) { Write-Host '(the app is still running)'; Get-Process $name -ErrorAction SilentlyContinue | Stop-Process; $run.WaitForExit(15000) | Out-Null }
    Get-Content "$name.out", "$name.err"
}
