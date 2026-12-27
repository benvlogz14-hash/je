# Goes through the setup window with the keyboard, the way a person would, and takes pictures of it. Real Windows only (CI).
param([string]$Setup, [string]$App, [string]$Shots)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
New-Item -ItemType Directory -Force $Shots | Out-Null
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $p = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($p); $g.CopyFromScreen(0, 0, 0, 0, $p.Size); $p.Save("$Shots\$name.png"); $g.Dispose(); $p.Dispose()
}
$sh = New-Object -ComObject WScript.Shell
function Press($keys) { $sh.AppActivate($s.Id) | Out-Null; Start-Sleep -Milliseconds 400; [System.Windows.Forms.SendKeys]::SendWait($keys) }
$s = Start-Process $Setup -PassThru
for ($i = 0; $i -lt 60; $i++) { $s.Refresh(); if ($s.MainWindowHandle -ne 0) { break }; Start-Sleep 1 }
Start-Sleep 3; Shot 'setup-1-welcome'
Press '{ENTER}'; Start-Sleep 1; Shot 'setup-2-license'
if (Test-Path $App) { throw 'It installed before anybody agreed.' }
Press '%a'
$n = 0
for ($i = 0; $i -lt 180; $i++) { if (Test-Path $App) { break }; if ($i % 4 -eq 0 -and $n -lt 8) { $n++; Shot "setup-3-working-$n" }; Start-Sleep 1 }
if (-not (Test-Path $App)) { Shot 'setup-stuck'; throw 'It was not installed.' }
Start-Sleep 6; Shot 'setup-4-done'
Press '{ENTER}'
for ($i = 0; $i -lt 60; $i++) { $open = Get-Process 'Campaign HQ' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $App }; if ($open -and $s.HasExited) { break }; Start-Sleep 1 }
if (-not $s.HasExited) { Shot 'setup-stuck'; throw 'The setup window did not close.' }
if (-not $open) { throw 'It did not open after Finish.' }
Start-Sleep 15; Shot 'setup-5-open'
$open | Stop-Process -Force; Start-Sleep 3
Write-Host 'the setup window works'
