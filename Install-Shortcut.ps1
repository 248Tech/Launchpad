<#
  Creates launchpad.ico (if missing) and Launchpad shortcuts on the Desktop and in the Start menu.
  Re-run any time. Remove with: .\Install-Shortcut.ps1 -Remove
#>
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$links = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Launchpad.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Launchpad.lnk')
)
if ($Remove) { $links | Where-Object { Test-Path $_ } | Remove-Item; 'Shortcuts removed.'; return }

$ico = Join-Path $here 'launchpad.ico'
if (-not (Test-Path $ico)) {
  Add-Type -AssemblyName System.Drawing
  $n = 256
  $bmp = New-Object System.Drawing.Bitmap $n, $n
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $rect = New-Object System.Drawing.Rectangle 0, 0, $n, $n
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(139, 92, 246)), ([System.Drawing.Color]::FromArgb(34, 211, 238)), 45
  $r = 64; $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, $r, $r, 180, 90); $path.AddArc($n - $r - 1, 0, $r, $r, 270, 90)
  $path.AddArc($n - $r - 1, $n - $r - 1, $r, $r, 0, 90); $path.AddArc(0, $n - $r - 1, $r, $r, 90, 90); $path.CloseFigure()
  $g.FillPath($brush, $path)
  # rocket: body, window, fins, flame (24-unit glyph scaled to the tile)
  $s = 6.6; $o = 48
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 13
  $pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
  function P([double]$x, [double]$y) { New-Object System.Drawing.PointF ([float]($o + $x * $s)), ([float]($o + $y * $s)) }
  $g.DrawBezier($pen, (P 12 15.5), (P 15.6 13.2), (P 18 9.4), (P 18 4.5))
  $g.DrawBezier($pen, (P 18 4.5), (P 13.1 4.5), (P 9.3 6.9), (P 7 10.5))
  $g.DrawLines($pen, [System.Drawing.PointF[]]@((P 7 10.5), (P 3.5 10), (P 6.5 6.5), (P 10.5 6.5)))
  $g.DrawLines($pen, [System.Drawing.PointF[]]@((P 13.5 17), (P 14 20.5), (P 17.5 17.5), (P 17.5 13.5)))
  $g.DrawBezier($pen, (P 8.5 15.5), (P 6.9 15.9), (P 5.9 17.3), (P 5.5 19.5))
  $g.DrawBezier($pen, (P 5.5 19.5), (P 7.7 19.1), (P 9.1 18.1), (P 9.5 16.5))
  $g.DrawEllipse($pen, ($o + 12.6 * $s), ($o + 8.2 * $s), (3.2 * $s), (3.2 * $s))
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  $png = $ms.ToArray()
  # ICO container holding a single 256px PNG frame
  $fs = [System.IO.File]::Create($ico); $w = New-Object System.IO.BinaryWriter $fs
  $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
  $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$png.Length); $w.Write([uint32]22)
  $w.Write($png); $w.Close()
}

$wsh = New-Object -ComObject WScript.Shell
foreach ($l in $links) {
  $sc = $wsh.CreateShortcut($l)
  $sc.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
  $sc.Arguments = '"' + (Join-Path $here 'Launchpad.vbs') + '"'
  $sc.WorkingDirectory = $here
  $sc.IconLocation = $ico
  $sc.Description = 'Launch any project in the Development folder'
  $sc.Save()
  "Created $l"
}
