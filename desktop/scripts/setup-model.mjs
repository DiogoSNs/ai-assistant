/**
 * Baixa o modelo offline de português `vosk-model-small-pt-0.3` (~31 MB)
 * e empacota como `.tar.gz` para o `vosk-browser` rodar 100% offline no app desktop.
 *
 * Uso: node scripts/setup-model.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODEL_DIR = path.resolve(__dirname, "..", "models");
const TARGET_TAR_GZ = path.join(MODEL_DIR, "vosk-model-small-pt.tar.gz");
const TEMP_ZIP = path.join(MODEL_DIR, "vosk-model-small-pt-0.3.zip");
const EXTRACT_DIR = path.join(MODEL_DIR, "_extract");

const MODEL_URLS = [
  "https://alphacephei.com/vosk/models/vosk-model-small-pt-0.3.zip",
  "https://huggingface.co/rhasspy/vosk-models/resolve/main/pt/vosk-model-small-pt-0.3.zip",
];

async function downloadFile(url, dest) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ao baixar ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf.byteLength;
}

async function main() {
  if (fs.existsSync(TARGET_TAR_GZ) && fs.statSync(TARGET_TAR_GZ).size > 5_000_000) {
    console.log(`[kiki-desktop] Modelo offline já pronto: ${TARGET_TAR_GZ}`);
    return;
  }

  fs.mkdirSync(MODEL_DIR, { recursive: true });
  fs.rmSync(EXTRACT_DIR, { recursive: true, force: true });

  let downloaded = false;
  for (const url of MODEL_URLS) {
    try {
      console.log(`[kiki-desktop] Baixando modelo PT-BR offline de ${url}...`);
      const bytes = await downloadFile(url, TEMP_ZIP);
      console.log(`[kiki-desktop] Download concluído (${(bytes / 1024 / 1024).toFixed(1)} MB).`);
      downloaded = true;
      break;
    } catch (err) {
      console.warn(`[kiki-desktop] Falha em ${url}: ${err.message}`);
    }
  }

  if (!downloaded) {
    throw new Error("Não foi possível baixar o modelo Vosk PT-BR.");
  }

  console.log("[kiki-desktop] Extraindo e convertendo para .tar.gz (compatível com vosk-browser)...");
  fs.mkdirSync(EXTRACT_DIR, { recursive: true });
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Expand-Archive -Path '${TEMP_ZIP.replace(/'/g, "''")}' -DestinationPath '${EXTRACT_DIR.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: "inherit" },
  );

  const subdirs = fs
    .readdirSync(EXTRACT_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  if (subdirs.length === 0) {
    throw new Error("Pasta do modelo não encontrada dentro do ZIP.");
  }

  const rootFolder = subdirs[0];
  execFileSync(
    "tar.exe",
    ["-czf", TARGET_TAR_GZ, "-C", EXTRACT_DIR, rootFolder],
    { stdio: "inherit" },
  );

  fs.rmSync(TEMP_ZIP, { force: true });
  fs.rmSync(EXTRACT_DIR, { recursive: true, force: true });

  const sizeMb = (fs.statSync(TARGET_TAR_GZ).size / 1024 / 1024).toFixed(1);
  console.log(`[kiki-desktop] Modelo offline pronto (${sizeMb} MB): ${TARGET_TAR_GZ}`);
}

main().catch((err) => {
  console.error("[kiki-desktop] Erro ao preparar modelo offline:", err.message);
  process.exit(1);
});
