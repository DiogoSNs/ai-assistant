/**
 * Sincroniza dados privados locais (`backend/data/`) + os GIFs pessoais do Mochi
 * diretamente para o SQLite privado da Kiki na Cloudflare (sem nunca subir nada pro GitHub!).
 *
 * Uso:
 *   KIKI_ACCESS_PIN=<SEU_PIN> node backend/scripts/sync-cloud.mjs https://kiki.<subdominio>.workers.dev
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const baseUrl = (process.argv[2] || "").replace(/\/+$/, "");
const pin = (process.env.KIKI_ACCESS_PIN || "").trim();

if (!baseUrl) {
  console.error("Uso: node backend/scripts/sync-cloud.mjs <URL_DO_WORKER>");
  process.exit(1);
}
if (!pin) {
  console.error("Defina a variável de ambiente KIKI_ACCESS_PIN antes de rodar.");
  process.exit(1);
}

const dataDir = resolve(process.cwd(), "backend", "data");
const altDataDir = resolve(process.cwd(), "data");
const activeDataDir = existsSync(dataDir) ? dataDir : altDataDir;

const headers = { "X-Kiki-Pin": pin };

async function putJsonKey(key, fileName) {
  const fullPath = resolve(activeDataDir, fileName);
  if (!existsSync(fullPath)) {
    console.log(`[skip] ${fileName} não encontrado localmente`);
    return;
  }
  const raw = readFileSync(fullPath, "utf-8");
  const res = await fetch(`${baseUrl}/api/admin/kv/${encodeURIComponent(key)}`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: raw,
  });
  if (!res.ok) {
    throw new Error(`Falha ao enviar ${key}: HTTP ${res.status} ${await res.text()}`);
  }
  console.log(`[ok] ${key} sincronizado (${fileName})`);
}

async function syncGifs() {
  const gifDir = resolve(activeDataDir, "mochi-gifs");
  if (!existsSync(gifDir)) {
    console.log("[skip] Pasta mochi-gifs não encontrada localmente");
    return;
  }

  const files = readdirSync(gifDir)
    .filter((f) => /^[a-zA-Z0-9_-]+\.gif$/.test(f))
    .sort();

  // Limpa lista antiga na nuvem para refletir exatamente os GIFs atuais do usuário
  const delRes = await fetch(`${baseUrl}/api/admin/mochi-gifs`, {
    method: "DELETE",
    headers,
  });
  if (!delRes.ok) {
    throw new Error(`Falha ao limpar GIFs remotos: HTTP ${delRes.status}`);
  }

  let okCount = 0;
  for (const file of files) {
    const bytes = readFileSync(resolve(gifDir, file));
    const res = await fetch(
      `${baseUrl}/api/admin/mochi-gifs/${encodeURIComponent(file)}`,
      {
        method: "PUT",
        headers: { ...headers, "Content-Type": "image/gif" },
        body: bytes,
      },
    );
    if (!res.ok) {
      throw new Error(`Falha ao enviar GIF ${file}: HTTP ${res.status}`);
    }
    okCount += 1;
  }
  console.log(`[ok] ${okCount} GIFs privados do Mochi sincronizados no SQLite da Cloudflare`);
}

await putJsonKey("profile", "profile.json");
await putJsonKey("google_tokens", "google-tokens.json");
await putJsonKey("spotify_tokens", "spotify-tokens.json");
await putJsonKey("notes", "notes.json");
await putJsonKey("tts_usage", "tts-usage.json");
await putJsonKey("virtual_home", "virtual-home.json");
await syncGifs();

const statusRes = await fetch(`${baseUrl}/api/admin/status`, { headers });
console.log("[status nuvem]", await statusRes.json());
