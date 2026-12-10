# Installer pictures for the NSIS installer (tauri.conf.json bundle.windows.nsis):
#   src-tauri/installer/sidebar.bmp  164x314  welcome and finish pages
#   src-tauri/installer/header.bmp   150x57   top of the other pages
# Run: powershell -ExecutionPolicy Bypass -File tools/build-installer-art.ps1
# NSIS needs 24-bit BMP files. Colors come from media/icon.svg.
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root "src-tauri\installer"
New-Item -ItemType Directory -Force $out | Out-Null
$icon = [System.Drawing.Image]::FromFile((Join-Path $root "media\icon.png"))

function New-Canvas($w, $h) {
  $bmp = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = "AntiAlias"; $g.InterpolationMode = "HighQualityBicubic"; $g.PixelOffsetMode = "HighQuality"
  $g.TextRenderingHint = "AntiAlias"
  return @($bmp, $g)
}
function Col($hex) { return [System.Drawing.ColorTranslator]::FromHtml($hex) }

# Sidebar: dark panel, the icon, the name, and the icon's three card colors as a strip at the bottom
$bmp, $g = New-Canvas 164 314
$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Object System.Drawing.Point 0, 0), (New-Object System.Drawing.Point 0, 314), (Col "#1C1D26"), (Col "#14151A")
$g.FillRectangle($bg, 0, 0, 164, 314)
$g.DrawImage($icon, 26, 44, 112, 112)
$fmt = New-Object System.Drawing.StringFormat; $fmt.Alignment = "Center"
$g.DrawString("T3 Theme Studio", (New-Object System.Drawing.Font "Segoe UI Semibold", 11.5), (New-Object System.Drawing.SolidBrush (Col "#EEF0F4")), (New-Object System.Drawing.RectangleF 0, 172, 164, 24), $fmt)
$g.DrawString("T3 Code 테마 디자이너", (New-Object System.Drawing.Font "Malgun Gothic", 8.5), (New-Object System.Drawing.SolidBrush (Col "#9AA0B0")), (New-Object System.Drawing.RectangleF 0, 198, 164, 20), $fmt)
$x = 0
foreach ($c in @("#4A5268", "#6C55FF", "#FFB21E")) { $g.FillRectangle((New-Object System.Drawing.SolidBrush (Col $c)), $x, 308, 55, 6); $x += 55 }
$g.Dispose(); $bmp.Save((Join-Path $out "sidebar.bmp"), [System.Drawing.Imaging.ImageFormat]::Bmp); $bmp.Dispose()

# Header: sits on the white title band at the left, so white with the icon and the name
$bmp, $g = New-Canvas 150 57
$g.Clear([System.Drawing.Color]::White)
$g.DrawImage($icon, 8, 8, 41, 41)
$g.DrawString("T3 Theme", (New-Object System.Drawing.Font "Segoe UI Semibold", 9.5), (New-Object System.Drawing.SolidBrush (Col "#14151A")), 54, 11)
$g.DrawString("Studio", (New-Object System.Drawing.Font "Segoe UI", 9.5), (New-Object System.Drawing.SolidBrush (Col "#6C55FF")), 54, 28)
$g.Dispose(); $bmp.Save((Join-Path $out "header.bmp"), [System.Drawing.Imaging.ImageFormat]::Bmp); $bmp.Dispose()
$icon.Dispose()
"wrote $out\sidebar.bmp, header.bmp"
