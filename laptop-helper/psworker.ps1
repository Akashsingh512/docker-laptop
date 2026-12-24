# Mini Gadget Helper: one PowerShell that stays open, so brightness and the app list answer fast.
# Reads one fixed command name per line from the helper and answers, then a line "<<END>>".
# Only the commands below exist; nothing from the phone is run as code.
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$script:methods = $null

function Get-Bri {
    (Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness
}
function Set-Bri([int]$v) {
    if (-not $script:methods) {
        $script:methods = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods | Select-Object -First 1
    }
    if (-not $script:methods) { throw 'no-brightness' }
    Invoke-CimMethod -InputObject $script:methods -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]0; Brightness = [byte]$v } | Out-Null
    Get-Bri
}
function Get-Apps {
    Get-StartApps | ForEach-Object { $_.Name + "`t" + $_.AppID }
}
# Icons: the helper writes a list file (AppID <tab> png path) in its own folder; we save each missing PNG.
function Save-Icons([string]$listFile) {
    if (-not ('MGAppIcon' -as [type])) {
        Add-Type -Path (Join-Path $PSScriptRoot 'appicons.cs') -ReferencedAssemblies System.Drawing
    }
    $ok = 0; $bad = 0
    foreach ($line in [IO.File]::ReadAllLines($listFile, [Text.Encoding]::UTF8)) {
        $p = $line.Split("`t")
        if ($p.Count -ne 2) { continue }
        if (Test-Path -LiteralPath $p[1]) { $ok++; continue }
        if ([MGAppIcon]::Save($p[0], $p[1], 64)) { $ok++ } else { $bad++ }
    }
    "$ok $bad"
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $parts = $line.Trim().Split(' ')
    try {
        switch ($parts[0]) {
            'bri-get' { $out = Get-Bri }
            'bri-set' { $out = Set-Bri ([int]$parts[1]) }
            'apps'    { $out = Get-Apps }
            'icons'   { $out = Save-Icons (Join-Path $env:APPDATA 'MiniGadgetHelper\icons\list.txt') }
            'ping'    { $out = 'pong' }
            default   { $out = 'ERR unknown command' }
        }
        if ($null -eq $out) { $out = '' }
        [Console]::Out.WriteLine((@($out) -join "`n"))
    } catch {
        [Console]::Out.WriteLine('ERR ' + $_.Exception.Message)
    }
    [Console]::Out.WriteLine('<<END>>')
    [Console]::Out.Flush()
}
