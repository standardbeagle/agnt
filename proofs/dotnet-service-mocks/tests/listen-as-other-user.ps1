# Throwaway CI machines only: creates a local user and leaves a listener running as it.
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'this creates a local user; it runs only on a GitHub runner' }
$password = "Aa1!" + [guid]::NewGuid()
$secure = ConvertTo-SecureString $password -AsPlainText -Force
New-LocalUser -Name agntother -Password $secure | Out-Null
Add-LocalGroupMember -Group Users -Member agntother -ErrorAction SilentlyContinue
$dir = 'C:\Users\Public\agntother'
New-Item -ItemType Directory $dir | Out-Null
icacls $dir /grant 'agntother:(OI)(CI)F' | Out-Null
@'
$s = [Net.Sockets.Socket]::new([Net.Sockets.AddressFamily]::Unix, [Net.Sockets.SocketType]::Stream, [Net.Sockets.ProtocolType]::Unspecified)
$s.Bind([Net.Sockets.UnixDomainSocketEndPoint]::new('C:\Users\Public\agntother\s.sock'))
$s.Listen(8)
whoami | Set-Content C:\Users\Public\agntother\ready
Start-Sleep 900
'@ | Set-Content "$dir\listen.ps1"
$credential = [pscredential]::new("$env:COMPUTERNAME\agntother", $secure)
Start-Process (Get-Command pwsh).Source -Credential $credential -WorkingDirectory $dir -ArgumentList '-NoProfile', '-File', "$dir\listen.ps1"
$deadline = (Get-Date).AddSeconds(60)
while (-not (Test-Path "$dir\ready")) { if ((Get-Date) -gt $deadline) { throw 'the listener did not start' }; Start-Sleep -Milliseconds 200 }
Write-Host "listening as $(Get-Content "$dir\ready")"
"AGNT_PROOF_OTHER_USER_SOCKET=$dir\s.sock" | Add-Content $env:GITHUB_ENV
