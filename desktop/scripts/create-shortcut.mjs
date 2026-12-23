/**
 * Cria um atalho "Kiki" na Área de Trabalho e no Menu Iniciar do Windows
 * apontando direto para o Electron local em `desktop/` (sem abrir janela de terminal!).
 */
import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const electronExe = path.join(desktopDir, "node_modules", "electron", "dist", "electron.exe");
const icoPath = path.join(desktopDir, "assets", "kiki.ico");

if (!fs.existsSync(electronExe)) {
  console.error("Electron não instalado ainda. Rode `npm install` em desktop/ primeiro.");
  process.exit(1);
}

const iconLine = fs.existsSync(icoPath)
  ? `$sc.IconLocation = '${icoPath.replace(/'/g, "''")}'`
  : "";

const ps = `
$ws = New-Object -ComObject WScript.Shell
$targets = @(
  [Environment]::GetFolderPath('Desktop'),
  (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs')
)
foreach ($dir in $targets) {
  if ([string]::IsNullOrWhiteSpace($dir) -or -not (Test-Path $dir)) { continue }
  $lnkPath = Join-Path $dir 'Kiki.lnk'
  $sc = $ws.CreateShortcut($lnkPath)
  $sc.TargetPath = '${electronExe.replace(/'/g, "''")}'
  $sc.Arguments = '"${desktopDir.replace(/'/g, "''")}"'
  $sc.WorkingDirectory = '${desktopDir.replace(/'/g, "''")}'
  $sc.Description = 'Kiki — Assistente de Mesa'
  $sc.WindowStyle = 7
  ${iconLine}
  $sc.Save()
  Write-Output "Atalho criado: $lnkPath"
}
`;

execFileSync(
  "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-Command", ps],
  { stdio: "inherit" },
);
