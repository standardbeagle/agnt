# Only looks: what winapp says of each app's window, and how large its pictures are.
param([string]$Winapp, [string]$Apps, [string]$Out)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
$cases = @(
  @('WpfPoint','',''), @('WinFormsPoint','SystemAware',''), @('WinFormsPoint','PerMonitorV2',''), @('WinFormsPoint','DpiUnaware',''),
  @('WpfPoint','','maximized'), @('WinFormsPoint','SystemAware','maximized'), @('WpfPoint','','borderless'), @('WinFormsPoint','SystemAware','borderless'))
foreach ($c in $cases) {
  $app, $env:POINT_DPI, $env:POINT_WINDOW = $c
  if (-not $env:POINT_DPI) { Remove-Item Env:POINT_DPI -ErrorAction SilentlyContinue }
  $n = Join-Path $Out ($c -join '_')
  $p = Start-Process -PassThru (Join-Path $Apps "$app\$app.exe")
  & $Winapp ui wait-for save -a $p.Id --timeout 30000 | Out-Null
  & $Winapp ui inspect -a $p.Id --depth 20 --json > "$n.json"
  $w = (Get-Content "$n.json" -Raw | ConvertFrom-Json).windows[0]
  & $Winapp ui screenshot -a $p.Id --json -o "$n.png" 2>&1 > "$n.shot.json"
  & $Winapp ui screenshot $w.elements[0].selector -w $w.hwnd --json -o "$n.root.png" 2>&1 > "$n.root.shot.json"
  if ($c[2] -eq '') {
    & $Winapp ui invoke ask -a $p.Id | Out-Null
    & $Winapp ui wait-for yes -a $p.Id --timeout 10000 | Out-Null
    & $Winapp ui inspect -a $p.Id --depth 20 --json > "$n.dialog.json"
    & $Winapp ui screenshot $w.elements[0].selector -w $w.hwnd --json -o "$n.dialogroot.png" 2>&1 > "$n.dialogroot.shot.json"
  }
  Stop-Process $p.Id
}
Add-Type -AssemblyName System.Windows.Forms
"screen: $([System.Windows.Forms.SystemInformation]::PrimaryMonitorSize)" | Tee-Object (Join-Path $Out 'screen.txt')
'done' > (Join-Path $Out 'done.txt')
