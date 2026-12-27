# Goes through the setup window by its buttons, the way a person would, and takes pictures of it. Real Windows only (CI).
param([string]$Setup, [string]$App, [string]$Shots)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class Win {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  // The setup window itself, not the blue screen behind it, which belongs to the same program.
  public static IntPtr Dialog(uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); var c = new StringBuilder(64); GetClassName(h, c, 64);
      if (p == pid && IsWindowVisible(h) && c.ToString() == "#32770") found = h; return true; }, IntPtr.Zero);
    return found;
  }
  public static string Text(IntPtr h) { var s = new StringBuilder(200); GetWindowText(h, s, 200); return s.ToString().Replace("&", ""); }
}
'@
New-Item -ItemType Directory -Force $Shots | Out-Null
$jpg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$how = New-Object System.Drawing.Imaging.EncoderParameters 1
$how.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 60L
# Saves the screen, and writes a small copy in the log too, where it can be read without downloading anything.
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $p = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($p); $g.CopyFromScreen(0, 0, 0, 0, $p.Size); $g.Dispose(); $p.Save("$Shots\$name.png")
  $m = New-Object System.IO.MemoryStream; $p.Save($m, $jpg, $how); $p.Dispose()
  Write-Host "PICTURE $name $([Convert]::ToBase64String($m.ToArray()))"
}
# Waits for the big button to say what it should, then presses it.
function Press($says, $wait) {
  for ($i = 0; $i -lt $wait * 4; $i++) {
    $d = [Win]::Dialog($s.Id); $b = [Win]::GetDlgItem($d, 1)
    if ($d -ne [IntPtr]::Zero -and [Win]::Text($b) -like "*$says*" -and [Win]::IsWindowEnabled($b)) {
      Write-Host "pressing '$([Win]::Text($b))' in '$([Win]::Text($d))', in front: $([Win]::GetForegroundWindow() -eq $d)"
      [Win]::PostMessage($d, 0x111, [IntPtr]1, $b) | Out-Null; return
    }
    Start-Sleep -Milliseconds 250
  }
  Shot 'setup-stuck'; throw "There was no '$says' button. It says '$([Win]::Text($b))' in '$([Win]::Text($d))'."
}
$s = Start-Process $Setup -PassThru
for ($i = 0; $i -lt 60; $i++) { if ([Win]::Dialog($s.Id) -ne [IntPtr]::Zero) { break }; Start-Sleep 1 }
Start-Sleep 2; Shot 'setup-1-welcome'
Press 'Next' 10
Start-Sleep 4; Shot 'setup-2-license' # It takes a second or two to appear the first time.
if (Test-Path $App) { throw 'It installed before anybody agreed.' }
Press 'Agree' 10
$n = 0
for ($i = 0; $i -lt 180; $i++) { if (Test-Path $App) { break }; if ($i % 5 -eq 1 -and $n -lt 5) { $n++; Shot "setup-3-working-$n" }; Start-Sleep 1 }
for ($i = 0; $i -lt 60; $i++) { if ([Win]::Text([Win]::GetDlgItem([Win]::Dialog($s.Id), 1)) -like '*Finish*') { break }; Start-Sleep 1 }
if (-not (Test-Path $App)) { Shot 'setup-stuck'; throw 'It was not installed.' }
Start-Sleep 1; Shot 'setup-4-done'
Press 'Finish' 10
$open = $null
for ($i = 0; $i -lt 60; $i++) { $open = Get-Process 'Campaign HQ' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $App }; if ($open -and $s.HasExited) { break }; Start-Sleep 1 }
if (-not $s.HasExited) { Shot 'setup-stuck'; throw 'The setup window did not close.' }
if (-not $open) { throw 'It did not open after Finish.' }
Start-Sleep 15; Shot 'setup-5-open'
$open | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 3
Write-Host 'the setup window works'
