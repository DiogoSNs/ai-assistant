/**
 * Sincroniza dados privados locais (`backend/data/`) + os GIFs pessoais do Mochi
 * diretamente para o SQLite privado da Kiki na Cloudflare (sem nunca subir nada pro GitHub!).
 *
 * Uso:
 *   KIKI_ACCESS_PIN=<SEU_PIN> node backend/scripts/sync-cloud.mjs https://kiki.<subdominio>.workers.dev
 *
 * O perfil e os GIFs sempre são enviados. Logins, notas, cota de voz e casa virtual mudam
 * na própria nuvem, então só são enviados se ainda não existirem lá. Para trocar os dados
 * da nuvem pelos deste computador, acrescente `--forcar`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const force = args.includes("--forcar");
const baseUrl = (args.find((a) => !a.startsWith("--")) || "").replace(/\/+$/, "");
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

async function getStatus() {
  const res = await fetch(`${baseUrl}/api/admin/status`, { headers });
  if (!res.ok) {
    throw new Error(`Não consegui consultar a nuvem: HTTP ${res.status} ${await res.text()}`);
  }
  return res.json();
}

const before = await getStatus();
if (!Array.isArray(before.storedKeys) || !Array.isArray(before.mochiGifNames)) {
  console.error("A nuvem está com uma versão antiga. Rode 'npm run cf:deploy' em backend/ primeiro.");
  process.exit(1);
}

/** Só envia se a nuvem ainda não tiver o dado (evita apagar notas e logins mais novos). */
async function putIfMissing(key, fileName) {
  if (!force && before.storedKeys.includes(key)) {
    console.log(`[mantido] ${key} já existe na nuvem`);
    return;
  }
  await putJsonKey(key, fileName);
}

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

  // Só depois que tudo subiu remove da nuvem os GIFs que não existem mais aqui
  if (files.length > 0) {
    for (const old of before.mochiGifNames.filter((name) => !files.includes(name))) {
      const res = await fetch(
        `${baseUrl}/api/admin/mochi-gifs/${encodeURIComponent(old)}`,
        { method: "DELETE", headers },
      );
      if (!res.ok) throw new Error(`Falha ao remover GIF ${old}: HTTP ${res.status}`);
    }
  }
  console.log(`[ok] ${okCount} GIFs privados do Mochi sincronizados no SQLite da Cloudflare`);
}

await putJsonKey("profile", "profile.json");
await putIfMissing("google_tokens", "google-tokens.json");
await putIfMissing("spotify_tokens", "spotify-tokens.json");
await putIfMissing("notes", "notes.json");
await putIfMissing("tts_usage", "tts-usage.json");
await putIfMissing("virtual_home", "virtual-home.json");
await syncGifs();

console.log("[status nuvem]", await getStatus());
