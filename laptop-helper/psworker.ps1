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

# Camera app: press one of its buttons through Windows UI Automation (like a click, but the mouse
# does not move). Only these fixed button names are looked for; the window is the one in front.
function Invoke-CamButton([string]$act, [long]$hwnd) {
    if (-not ('System.Windows.Automation.AutomationElement' -as [type])) {
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    }
    $pat = switch ($act) {
        'shot'   { '^(Take photo|Take a photo|Take video|Take a video|Stop taking video|Start recording|Stop recording)' }
        'stop'   { '^(Stop taking video|Stop recording|Stop video|Stop recording video)' }
        'state'  { '^(Stop taking video|Stop recording|Stop video|Stop recording video)' }
        'switch' { '(Change|Switch|Next) camera' }
        'video'  { '^(Video|Video mode|Switch to video mode|Switch to video)$' }
        'photo'  { '^(Photo|Photo mode|Switch to photo mode|Switch to photo)$' }
        default  { throw 'unknown camera action' }
    }
    $A = [System.Windows.Automation.AutomationElement]
    $root = $A::FromHandle([IntPtr]$hwnd)
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $names = @()
    foreach ($el in $all) {
        $n = $el.Current.Name
        if (-not $n) { continue }
        if ($names.Count -lt 60) { $names += $n }
        if ($act -eq 'state') { if ($n -match $pat) { return 'rec' } else { continue } }
        if ($n -notmatch $pat -or -not $el.Current.IsEnabled) { continue }
        $p = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) { $p.Invoke(); return "clicked $n" }
        if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) { $p.Select(); return "clicked $n" }
        if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$p)) { $p.Toggle(); return "clicked $n" }
    }
    if ($act -eq 'state') { return 'idle' }
    'none ' + ($names -join '|')
}

# Before skip keys go to a browser: if the typing cursor is in a text box (address bar, YouTube search),
# move keyboard focus onto the web page so Shift+N / 0 reach the player instead of being typed.
function Set-WebFocus([long]$hwnd) {
    if (-not ('System.Windows.Automation.AutomationElement' -as [type])) {
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    }
    $A = [System.Windows.Automation.AutomationElement]
    $f = $A::FocusedElement
    $kind = if ($f) { $f.Current.ControlType.ProgrammaticName } else { 'none' }
    if ($kind -notin @('ControlType.Edit', 'ControlType.ComboBox')) { return "ok $kind" }
    $root = $A::FromHandle([IntPtr]$hwnd)
    $cond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
    $doc = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
    if (-not $doc) { return "nodoc $kind" }
    try { $doc.SetFocus(); "moved $kind" } catch { "fail $kind" }
}

# Quick settings: Wi-Fi / Bluetooth radios and the Mobile hotspot, through Windows' own WinRT APIs.
$script:winrt = $false
function Initialize-WinRT {
    if ($script:winrt) { return }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $m = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
    $script:asTaskOp = $m | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
    [Windows.Devices.Radios.Radio, Windows.System.Devices, ContentType = WindowsRuntime] | Out-Null
    [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime] | Out-Null
    [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime] | Out-Null
    $script:winrt = $true
}
function Wait-Op($op, [Type]$type) {
    $t = $script:asTaskOp.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $t.Wait(20000)) { throw 'timed out' }
    $t.Result
}
function Get-Radio([string]$kind) {
    Initialize-WinRT
    Wait-Op ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null
    $all = Wait-Op ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
    $all | Where-Object { $_.Kind -eq $kind } | Select-Object -First 1
}
function Get-Tethering {
    Initialize-WinRT
    $p = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
    if (-not $p) { return $null }
    try { [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($p) } catch { $null }
}
function Get-QuickSettings {
    $out = @()
    foreach ($k in @(@('wifi', 'WiFi'), @('bluetooth', 'Bluetooth'))) {
        $st = 'none'
        try { $r = Get-Radio $k[1]; if ($r) { $st = if ($r.State -eq 'On') { 'on' } else { 'off' } } } catch { }
        $out += "$($k[0])`t$st"
    }
    $hs = "hotspot`tnone"
    try {
        $tm = Get-Tethering
        if ($tm) {
            $st = switch ([string]$tm.TetheringOperationalState) { 'On' { 'on' } 'InTransition' { 'busy' } default { 'off' } }
            $ssid = ''
            try { $ssid = $tm.GetCurrentAccessPointConfiguration().Ssid } catch { }
            $hs = "hotspot`t$st`t$ssid`t$($tm.ClientCount)"
        }
    } catch { }
    $out += $hs
    $out
}
function Set-QuickSetting([string]$name, [string]$state) {
    $on = $state -eq 'on'
    if ($name -eq 'hotspot') {
        $tm = Get-Tethering
        if (-not $tm) { return 'The laptop needs an internet connection to share as a hotspot' }
        if ($on) { $r = Wait-Op ($tm.StartTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]) }
        else { $r = Wait-Op ($tm.StopTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]) }
        if ([string]$r.Status -ne 'Success') { return "Windows said: $($r.Status) $($r.AdditionalErrorMessage)".Trim() }
        return 'ok'
    }
    $kind = if ($name -eq 'wifi') { 'WiFi' } else { 'Bluetooth' }
    $radio = Get-Radio $kind
    if (-not $radio) { return "This laptop has no $kind radio" }
    $want = if ($on) { [Windows.Devices.Radios.RadioState]::On } else { [Windows.Devices.Radios.RadioState]::Off }
    $res = Wait-Op ($radio.SetStateAsync($want)) ([Windows.Devices.Radios.RadioAccessStatus])
    if ([string]$res -ne 'Allowed') { return "Windows didn't allow it ($res). Check Settings > Privacy > Radios." }
    'ok'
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
            'uia-cam' { $out = Invoke-CamButton $parts[1] ([long]$parts[2]) }
            'web-focus' { $out = Set-WebFocus ([long]$parts[1]) }
            'qs-get'  { $out = Get-QuickSettings }
            'qs-set'  { if ($parts[1] -notin @('wifi', 'bluetooth', 'hotspot') -or $parts[2] -notin @('on', 'off')) { throw 'bad setting' }; $out = Set-QuickSetting $parts[1] $parts[2] }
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
