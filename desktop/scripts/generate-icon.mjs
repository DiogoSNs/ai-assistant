/**
 * Gera os ícones oficiais da Kiki (`desktop/assets/kiki.png` 256x256 e `desktop/assets/kiki.ico`
 * multi-resolução: 16, 32, 48 e 256px) com anti-aliasing em alta qualidade (supersampling 2x).
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const assetsDir = path.resolve(__dirname, "..", "assets");
const pngPath = path.join(assetsDir, "kiki.png");
const icoPath = path.join(assetsDir, "kiki.ico");

fs.mkdirSync(assetsDir, { recursive: true });

const SIZES = [16, 32, 48, 256];
const tempFiles = SIZES.map((s) => path.join(assetsDir, `_tmp_${s}.png`));

const ps = `
Add-Type -AssemblyName System.Drawing

function New-RoundedRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

# Renderiza primeiro em 512x512 (supersampling) para borda perfeitamente lisa
$hi = 512
$master = New-Object System.Drawing.Bitmap($hi, $hi, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($master)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.Clear([System.Drawing.Color]::Transparent)

# Anel externo escuro sólido e limpo (sem serrilhado ao reduzir para 16/32px)
$outerBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 58, 62, 72))
$g.FillEllipse($outerBrush, 16, 16, 480, 480)

# Disco OLED preto interno
$innerBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 9, 9, 12))
$g.FillEllipse($innerBrush, 30, 30, 452, 452)

# Dois olhinhos brancos arredondados da Kiki
$eyeBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 245, 246, 250))
$leftEye = New-RoundedRectPath 126 184 96 148 44
$rightEye = New-RoundedRectPath 290 184 96 148 44
$g.FillPath($eyeBrush, $leftEye)
$g.FillPath($eyeBrush, $rightEye)
$g.Dispose()

$targets = @(
  @{ size = 16;  file = '${tempFiles[0].replace(/'/g, "''")}' },
  @{ size = 32;  file = '${tempFiles[1].replace(/'/g, "''")}' },
  @{ size = 48;  file = '${tempFiles[2].replace(/'/g, "''")}' },
  @{ size = 256; file = '${tempFiles[3].replace(/'/g, "''")}' }
)

foreach ($t in $targets) {
  $s = $t.size
  $out = New-Object System.Drawing.Bitmap($s, $s, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $og = [System.Drawing.Graphics]::FromImage($out)
  $og.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $og.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $og.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $og.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $og.Clear([System.Drawing.Color]::Transparent)
  $og.DrawImage($master, 0, 0, $s, $s)
  $out.Save($t.file, [System.Drawing.Imaging.ImageFormat]::Png)
  $og.Dispose()
  $out.Dispose()
}
$master.Dispose()
`;

execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
  stdio: "inherit",
});

// Salva kiki.png (256x256) e empacota todas as 4 resoluções no kiki.ico multi-size
fs.copyFileSync(tempFiles[3], pngPath);

const images = SIZES.map((size, idx) => ({
  size,
  bytes: fs.readFileSync(tempFiles[idx]),
}));

const headerSize = 6 + images.length * 16;
const header = Buffer.alloc(headerSize);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);

let offset = headerSize;
images.forEach((img, idx) => {
  const entry = 6 + idx * 16;
  header.writeUInt8(img.size >= 256 ? 0 : img.size, entry + 0);
  header.writeUInt8(img.size >= 256 ? 0 : img.size, entry + 1);
  header.writeUInt8(0, entry + 2);
  header.writeUInt8(0, entry + 3);
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(img.bytes.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += img.bytes.length;
});

fs.writeFileSync(icoPath, Buffer.concat([header, ...images.map((i) => i.bytes)]));
for (const f of tempFiles) fs.rmSync(f, { force: true });

console.log(`[kiki-desktop] Ícones multi-resolução gerados: ${pngPath} e ${icoPath}`);
