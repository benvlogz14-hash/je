# Closes the Campaign HQ that is installed in -Dir, and only that one: first by asking (so it saves), then for good.
# With -Ask, one whose window is still open after -Wait seconds is left alone and the answer is 99.
param([string]$Dir, [int]$Wait = 15, [switch]$Ask)
$ErrorActionPreference = 'SilentlyContinue'
# When Windows cannot list its programs there is nothing to go by: say so, instead of "nothing is open".
if (-not (Get-CimInstance Win32_Process -Filter "ProcessId=$PID")) { exit 1 }
$root = $Dir.TrimEnd('\') + '\'
function Get-Ours {
  Get-CimInstance Win32_Process -Filter "Name='Campaign HQ.exe' OR Name='campaign-hq.exe'" |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) }
}
foreach ($p in @(Get-Ours)) { $null = (Get-Process -Id $p.ProcessId).CloseMainWindow() }
$end = (Get-Date).AddSeconds($Wait)
while (@(Get-Ours).Count -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 300 }
if ($Ask) {
  foreach ($p in @(Get-Ours)) { if ((Get-Process -Id $p.ProcessId).MainWindowTitle) { exit 99 } }
}
foreach ($p in @(Get-Ours)) { Stop-Process -Id $p.ProcessId -Force }
Start-Sleep -Milliseconds 500
exit @(Get-Ours).Count
