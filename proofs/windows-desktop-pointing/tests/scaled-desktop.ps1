# Runs a script on a desktop with display scaling: a second user of this throwaway
# CI machine, signed in through Remote Desktop, which lets the client name the scale.
param([int]$Scale, [string]$Command, [string]$DoneFile)
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'this adds a user and opens Remote Desktop; it runs only on a GitHub runner' }
$pw = 'P-' + [guid]::NewGuid().ToString('N') + '!a'
Write-Output "::add-mask::$pw"
New-LocalUser scaled -Password (ConvertTo-SecureString $pw -AsPlainText -Force) | Out-Null
Add-LocalGroupMember Administrators scaled
Set-ItemProperty 'HKLM:\System\CurrentControlSet\Control\Terminal Server' fDenyTSConnections 0
C:\msys64\usr\bin\bash.exe -lc 'pacman -Sy --noconfirm --needed mingw-w64-ucrt-x86_64-freerdp' 2>&1 | Select-Object -Last 3
Get-ChildItem C:\msys64\ucrt64\bin\*freerdp*.exe | ForEach-Object Name
$rdp = @('wfreerdp3','wfreerdp','sdl-freerdp3','sdl3-freerdp','sdl-freerdp') | ForEach-Object { "C:\msys64\ucrt64\bin\$_.exe" } | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $rdp) { throw 'no FreeRDP client' }
$log = Join-Path $env:RUNNER_TEMP 'rdp'
$client = Start-Process -PassThru $rdp -ArgumentList '/v:127.0.0.2', '/u:scaled', "/p:$pw", '/cert:ignore', '/size:1920x1200', "/scale-desktop:$Scale", '/scale-device:100' -RedirectStandardOutput "$log.out" -RedirectStandardError "$log.err"
$deadline = (Get-Date).AddMinutes(3)
while (-not (Get-Process explorer -IncludeUserName -ErrorAction SilentlyContinue | Where-Object UserName -like '*\scaled')) {
  if ((Get-Date) -gt $deadline -or $client.HasExited) { Get-Content "$log.out","$log.err" -Tail 40; query.exe session; throw 'the scaled desktop did not open' }
  Start-Sleep 2
}
$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -Command `"$Command`""
Register-ScheduledTask scaled -Action $a -Principal (New-ScheduledTaskPrincipal -UserId scaled -LogonType Interactive -RunLevel Highest) | Out-Null
Start-ScheduledTask scaled
$deadline = (Get-Date).AddMinutes(8)
while (-not (Test-Path $DoneFile)) {
  if ((Get-Date) -gt $deadline) { query.exe session; Get-ScheduledTaskInfo scaled; throw 'the script on the scaled desktop did not finish' }
  Start-Sleep 2
}
Stop-Process $client.Id
