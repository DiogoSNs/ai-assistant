# ADR #007 — Cérebro 24/7 na Nuvem (Cloudflare Workers + SQLite Durable Object + PIN)

- **Data:** 2026-12-23
- **Status:** Aprovado pelo Didi
- **Etapa:** Etapa 6A — Cérebro 24/7 na Nuvem

## Contexto

Queremos rodar a Kiki 24/7 em HTTPS na internet (`https://kiki.<subdominio>.workers.dev`) sem precisar ligar o PC nem rodar `npm run dev`, funcionando tanto no PC (PWA e futuro App Desktop Tauri na Etapa 6B) quanto no Android antigo (HTTPS nativo desbloqueia microfone e PWA), mantendo 100% no plano gratuito da Cloudflare e preservando a privacidade dos dados e dos 33 GIFs pessoais do Mochi.

## Decisões Arquiteturais

1. **Worker Único (`name: "kiki"`) + Static Assets (`backend/public/`) + `KikiBrainDO` (SQLite Durable Object):**
   - `wrangler.jsonc` com `compatibility_date` atual (`2026-12-23`), `compatibility_flags: ["nodejs_compat"]`, `observability.enabled = true` e `observability.traces.enabled = true`.
   - Migração `new_sqlite_classes: ["KikiBrainDO"]` — 100% suportado no **Cloudflare Workers Free Plan** sem necessidade de cartão de crédito ou ativação de R2.
   - `assets: { directory: "./public", binding: "ASSETS", run_worker_first: true }` para que o Worker aplique a trava de autenticação por PIN antes de entregar a interface ou abrir WebSocket.

2. **Persistência Total em SQLite no Durable Object (Zero Dependência de Disco Local):**
   - Duas tabelas SQLite dentro de `KikiBrainDO`:
     - `kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL)` para `profile`, `google_tokens`, `spotify_tokens`, `notes`, `tts_usage` e `virtual_home`.
     - `mochi_gifs (filename TEXT PRIMARY KEY, data BLOB NOT NULL)` para os 33 GIFs pessoais (~1,97 MB total), enviados diretamente do PC para o SQLite privado da conta Cloudflare do Didi (nunca versionados no GitHub!).
   - Como `this.ctx.storage.sql.exec()` é síncrono, todos os 6 stores abstratos já existentes (`GoogleTokenStore`, `SpotifyTokenStore`, `NoteStore`, `TtsUsageStore`, `VirtualHomeStore`, `MochiGifStore`) recebem adaptadores SQLite sem alterar nenhuma regra de negócio.

3. **Autenticação Obrigatória por PIN (`KIKI_ACCESS_PIN` como Wrangler Secret):**
   - Comparação em tempo constante via `crypto.subtle.timingSafeEqual` sobre digests SHA-256 (padrão oficial *Workers Best Practices*).
   - Sessão assinada via HMAC-SHA256 em cookie `HttpOnly; SameSite=Lax; Secure` (válido 90 dias) após desbloqueio na tela OLED minimalista de PIN; também aceita header `X-Kiki-Pin` para scripts de sincronização, futuro app Tauri (Etapa 6B) e futuro ESP32-S3 (Etapa 7).
   - O cookie é assinado com uma chave própria de 256 bits (`KIKI_SESSION_SECRET`), nunca só com o PIN: o código é público e um PIN curto permitiria calcular todos os cookies possíveis fora do servidor.
   - O PIN real nunca é hardcoded no código nem versionado no Git — vive exclusivamente como secret criptografado na Cloudflare (`wrangler secret put KIKI_ACCESS_PIN`).

4. **WebSocket Nativo no Durable Object:**
   - `KikiBrainDO` atende upgrades WebSocket em `/ws` usando `new WebSocketPair()` nativo de Cloudflare Workers conectado diretamente à mesma `AssistantSession` usada localmente em Node.js.
   - O `src/index.ts` local em Node.js continua 100% funcional para desenvolvimento offline.

5. **Script de Sincronização Privada (`backend/scripts/sync-cloud.mjs`):**
   - Script local que envia `backend/data/profile.json`, tokens OAuth, notas, cota de TTS, casa virtual e os 33 GIFs pessoais diretamente para a instância privada `KikiBrainDO` na Cloudflare usando `X-Kiki-Pin`.
