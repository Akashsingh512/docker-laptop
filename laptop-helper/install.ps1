# Mini Gadget laptop helper - one-line installer for Windows 10/11.
# Run in PowerShell:   irm https://akashsingh512.github.io/docker-laptop/install.ps1 | iex
# It installs Python if needed, downloads the helper into %LOCALAPPDATA%\MiniGadget, allows phones on the
# same Wi-Fi through the firewall (one admin prompt), starts the helper with Windows and opens the page
# with the QR code and pairing code. Nothing is sent anywhere; phone and laptop talk over your own Wi-Fi.
& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
    $site = 'https://akashsingh512.github.io/docker-laptop'
    $dest = Join-Path $env:LOCALAPPDATA 'MiniGadget'
    $port = 8770

    function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }
    function Find-Python {
        foreach ($c in @('py', 'python')) {
            if (-not (Get-Command $c -ErrorAction SilentlyContinue)) { continue }
            try {
                if ($c -eq 'py') { $p = & py -3 -c 'import sys;print(sys.executable)' 2>$null }
                else { $p = & python -c 'import sys;print(sys.executable)' 2>$null }
                if ($LASTEXITCODE -eq 0 -and $p) { $p = "$p".Trim(); if (Test-Path $p) { return $p } }
            } catch {}
        }
        $g = Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe", "$env:ProgramFiles\Python3*\python.exe" -ErrorAction SilentlyContinue |
            Sort-Object FullName -Descending | Select-Object -First 1
        if ($g) { return $g.FullName }
        return $null
    }

    Say ''
    Say 'Mini Gadget - laptop helper setup' 'Cyan'
    Say '---------------------------------' 'Cyan'

    # 1. Python (the helper is a small Python program; it needs nothing else)
    $py = Find-Python
    if (-not $py) {
        Say 'Python is not installed - installing it now (about 25 MB, from python.org)...'
        $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'amd64' }
        $exe = Join-Path $env:TEMP "python-3.12.8-$arch.exe"
        Invoke-WebRequest "https://www.python.org/ftp/python/3.12.8/python-3.12.8-$arch.exe" -OutFile $exe -UseBasicParsing
        $p = Start-Process $exe -ArgumentList '/quiet', 'InstallAllUsers=0', 'PrependPath=1', 'Include_launcher=1', 'Include_test=0' -Wait -PassThru
        Remove-Item $exe -ErrorAction SilentlyContinue
        $env:Path = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine')
        $py = Find-Python
        if (-not $py) { throw "Python did not install (code $($p.ExitCode)). Install it from https://www.python.org/downloads/ and run this again." }
    }
    Say "Python: $py" 'DarkGray'

    # 2. Download the helper (a running copy is stopped first so its files can be replaced)
    try { Invoke-RestMethod -Method Post "http://127.0.0.1:$port/local/quit" -Headers @{ 'X-Local' = '1' } -Body '{}' -ContentType 'application/json' -TimeoutSec 2 | Out-Null; Start-Sleep 2 } catch {}
    Say 'Downloading the helper...'
    $zip = Join-Path $env:TEMP 'mini-gadget-helper.zip'
    Invoke-WebRequest "$site/helper/mini-gadget-helper.zip" -OutFile $zip -UseBasicParsing
    New-Item -ItemType Directory -Force $dest | Out-Null
    foreach ($d in 'laptop-helper', 'mini-gadget') { Remove-Item (Join-Path $dest $d) -Recurse -Force -ErrorAction SilentlyContinue }
    Expand-Archive $zip -DestinationPath $dest -Force
    Remove-Item $zip -ErrorAction SilentlyContinue
    $helper = Join-Path $dest 'laptop-helper\helper.py'
    if (-not (Test-Path $helper)) { throw 'The download looks incomplete. Run the command again.' }
    Say "Installed to $dest" 'DarkGray'

    # 3. Firewall: let phones on the same Wi-Fi reach the helper (Windows asks for permission once)
    Say 'Allowing phones on your Wi-Fi to reach the helper (Windows will ask for permission)...'
    $fw = "netsh advfirewall firewall delete rule name='Mini Gadget Helper' | Out-Null; " +
          "netsh advfirewall firewall add rule name='Mini Gadget Helper' dir=in action=allow protocol=TCP localport=$port remoteip=localsubnet profile=any | Out-Null"
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($fw))
    try {
        Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile', '-EncodedCommand', $enc
        Say 'Firewall rule added.' 'DarkGray'
    } catch {
        Say 'Permission was not given, so phones may not be able to connect. Run this command again and choose Yes.' 'Yellow'
    }

    # 4. Start with Windows, start now, and open the pairing page
    Say 'Starting the helper...'
    & $py $helper --install
    Say ''
    Say 'Done. The pairing page (QR code + 6-digit code) is open in your browser.' 'Green'
    Say 'On the phone: Mini Gadget app > Laptop > Scan QR code. Phone and laptop must be on the same Wi-Fi.'
    Say "Open the pairing page again any time from the desktop icon 'Mini Gadget - Pair phone'."
    Say "To remove it later: $dest\laptop-helper\Uninstall.bat" 'DarkGray'
    Say ''
}
