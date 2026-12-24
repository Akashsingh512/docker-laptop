# Mini Gadget helper: prints what is playing on this laptop (Spotify, YouTube in Brave/Chrome, etc.)
# One JSON line per second. Started and read by helper.py — you don't need to run it yourself.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, [Type]$type) {
    $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $t.Wait(4000)) { throw 'timeout' }
    $t.Result
}
[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
# PowerShell 5.1 sees the cover stream as a bare COM object, so call the .NET helpers through reflection
$asStream = [System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1 } | Select-Object -First 1
[void][Windows.Storage.Streams.IContentTypeProvider, Windows.Storage.Streams, ContentType = WindowsRuntime]
$ctProp = [Windows.Storage.Streams.IContentTypeProvider].GetProperty('ContentType')
$lastKey = ''
while ($true) {
    $out = @{ none = $true }
    try {
        $s = $mgr.GetCurrentSession()
        if ($s) {
            $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
            $info = $s.GetPlaybackInfo()
            $tl = $s.GetTimelineProperties()
            $out = @{
                app = $s.SourceAppUserModelId; title = $p.Title; artist = $p.Artist; album = $p.AlbumTitle
                status = [string]$info.PlaybackStatus
                pos = [math]::Round($tl.Position.TotalSeconds, 1); dur = [math]::Round($tl.EndTime.TotalSeconds, 1)
                updated = $tl.LastUpdatedTime.ToUnixTimeMilliseconds()
                canNext = $info.Controls.IsNextEnabled; canPrev = $info.Controls.IsPreviousEnabled
            }
            $key = "$($s.SourceAppUserModelId)|$($p.Title)|$($p.Artist)"
            if ($key -ne $lastKey) {
                $lastKey = $key
                $out.thumb = ''
                $gotThumb = $false
                $thumbTries = 0
            }
            # Spotify and others publish the cover a moment after the title, so keep trying for a few seconds
            if (-not $gotThumb -and $thumbTries -lt 8 -and $p.Thumbnail) {
                $thumbTries++
                try {
                    $st = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
                    $net = $asStream.Invoke($null, @($st))
                    $ms = New-Object System.IO.MemoryStream
                    $net.CopyTo($ms)
                    if ($ms.Length -gt 100 -and $ms.Length -lt 2000000) {
                        $out.thumb = [Convert]::ToBase64String($ms.ToArray()); $ct = 'image/png'; try { $ct = [string]$ctProp.GetValue($st) } catch { }; $out.thumbType = $ct; $gotThumb = $true
                    }
                    $net.Dispose(); $ms.Dispose()
                } catch { }
            }
        } else { $lastKey = '' }
    } catch { $out = @{ error = $_.Exception.Message } }
    [Console]::Out.WriteLine(($out | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
    Start-Sleep -Milliseconds 1000
}
