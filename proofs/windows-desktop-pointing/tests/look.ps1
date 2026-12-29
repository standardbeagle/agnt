# Only looks: what winapp says of each app's window, and how large its pictures are.
param([string]$Winapp, [string]$Apps, [string]$Out)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
foreach ($c in @(@('WpfPoint',''), @('WinFormsPoint','SystemAware'), @('WinFormsPoint','PerMonitorV2'), @('WinFormsPoint','DpiUnaware'))) {
  $app, $dpi = $c
  $env:POINT_DPI = $dpi
  $n = Join-Path $Out "$app$dpi"
  $p = Start-Process -PassThru (Join-Path $Apps "$app\$app.exe")
  & $Winapp ui wait-for save -a $p.Id --timeout 30000
  & $Winapp ui inspect -a $p.Id --depth 20 --json > "$n.json"
  & $Winapp ui screenshot -a $p.Id --json -o "$n.png" 2>&1 | Tee-Object "$n.shot.json"
  $root = (Get-Content "$n.json" -Raw | ConvertFrom-Json).windows[0]
  "root selector: $($root.elements[0].selector)  $($root.dpiAwareness) $($root.windowDpi)"
  & $Winapp ui screenshot $root.elements[0].selector -a $p.Id --json -o "$n.root.png" 2>&1 | Tee-Object "$n.root.shot.json"
  & $Winapp ui screenshot magenta -a $p.Id --json -o "$n.magenta.png" 2>&1 | Out-Null
  & $Winapp ui invoke ask -a $p.Id
  & $Winapp ui wait-for yes -a $p.Id --timeout 10000
  & $Winapp ui inspect -a $p.Id --depth 20 --json > "$n.dialog.json"
  & $Winapp ui screenshot -a $p.Id --json -o "$n.dialog.png" 2>&1 | Tee-Object "$n.dialog.shot.json"
  & $Winapp ui screenshot -w $root.hwnd --json -o "$n.dialogw.png" 2>&1 | Tee-Object "$n.dialogw.shot.json"
  & $Winapp ui screenshot $root.elements[0].selector -a $p.Id --json -o "$n.dialogroot.png" 2>&1 | Tee-Object "$n.dialogroot.shot.json"
  Stop-Process $p.Id
}
Add-Type -AssemblyName System.Windows.Forms
"screen: $([System.Windows.Forms.SystemInformation]::PrimaryMonitorSize)" | Tee-Object (Join-Path $Out 'screen.txt')
'done' > (Join-Path $Out 'done.txt')
