import { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import { z } from "zod";
import type { BrainService } from "./brain/brainService.js";
import type { GoogleAuthManager } from "./integrations/googleAuth.js";
import type { MochiGifStore } from "./integrations/mochiGifs.js";
import type { PcControlProvider } from "./integrations/pcControl.js";
import type { SmartHomeProvider } from "./integrations/smartHome.js";
import type { SpotifyAuthManager } from "./integrations/spotifyAuth.js";
import {
  ClientMessageSchema,
  PROTOCOL_VERSION,
  PersonaModeSchema,
  type ServerMessage,
} from "./protocol/messages.js";
import {
  KIKI_SESSION_COOKIE,
  authorizeRequest,
  buildSessionSetCookieHeader,
  createSessionSecret,
  isForeignOrigin,
  pinRejectedResponse,
  renderPinUnlockHtml,
  verifyPinAttempt,
} from "./security/pinAuth.js";
import { PinRateLimiter, SAFE_MODE_LIMITS, normalizeClientKey } from "./security/pinRateLimiter.js";
import { createMemoryPreferences } from "./session/preferences.js";
import type { ReminderService } from "./session/reminders.js";
import {
  AssistantSession,
  type SessionConfig,
} from "./session/sessionManager.js";
import {
  DEFAULT_KIKI_VOICE,
  KIKI_VOICES,
  type STTProvider,
  type TTSProvider,
} from "./voice/types.js";

const PAGE_SCRIPTS = ["kiki-face.js", "kiki-app.js", "kiki-voice-id.js", "kiki-voice-worker.js"];

/** Motor e modelo que reconhecem a voz do dono, no próprio aparelho. */
const VOICE_ID_FILES = {
  "model.onnx": "application/octet-stream",
  "ort.wasm.min.js": "application/javascript; charset=utf-8",
  "ort-wasm-simd-threaded.mjs": "application/javascript; charset=utf-8",
  "ort-wasm-simd-threaded.wasm": "application/wasm",
};

/** Ícones do app instalado no celular; públicos porque o Android os baixa sem o PIN. */
export const PNG_ICON_PATHS = [
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
] as const;

export interface RegisterRoutesOptions {
  /** Adaptador de WebSocket específico do runtime (Node.js local; opcional no Durable Object). */
  upgradeWebSocket?: UpgradeWebSocket;
  /** PIN opcional para proteger o acesso quando publicado na internet. */
  accessPin?: string;
  /** Chave que assina o cookie do PIN; sem ela, vale uma aleatória até o servidor reiniciar. */
  sessionSecret?: string;
  /** Sobrescrita opcional dos tempos da sessão (útil em testes automatizados). */
  sessionConfig?: Partial<SessionConfig>;
  /** Fábrica que cria uma instância do Cérebro (Kiki) para cada conexão WebSocket. */
  createBrain?: () => BrainService;
  /** Provedor de transcrição STT (voz -> texto). */
  stt?: STTProvider;
  /** Provedor de síntese TTS (texto -> voz). */
  tts?: TTSProvider;
  /** Voz inicial da Kiki. */
  defaultVoice?: string;
  /** HTML (ou função que lê o HTML) da página local de teste de voz (/voice). */
  voiceTestHtml?: string | (() => string | undefined);
  /** Leitor opcional de arquivos públicos do Corpo Virtual (/ e assets PWA). */
  readPublicAsset?: (filename: string) => string | undefined;
  /** Ícones PNG (binário); na nuvem quem entrega é a borda. */
  readPublicBinary?: (filename: string) => Uint8Array<ArrayBuffer> | undefined;
  /** Catálogo local opcional dos GIFs do Mochi (pasta gitignored). */
  mochiGifs?: MochiGifStore;
  /** Gerenciador opcional de OAuth 2.0 do Google (Agenda, Gmail, Tasks). */
  googleAuth?: GoogleAuthManager;
  /** Gerenciador opcional de OAuth 2.0 do Spotify Premium (Bloco 3C). */
  spotifyAuth?: SpotifyAuthManager;
  /** Provedor opcional de Casa Inteligente (Home Assistant real ou Simulador). */
  smartHome?: SmartHomeProvider;
  /** Provedor opcional de controle local do computador Windows. */
  pcControl?: PcControlProvider;
  /** Lembretes persistentes compartilhados entre as conexões. */
  reminders?: ReminderService;
}

const TtsPreviewBodySchema = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .default("Oi Didi! Eu sou a Kiki. O que achou dessa voz?"),
  voice: z.string().min(1).default(DEFAULT_KIKI_VOICE),
  mode: PersonaModeSchema.default("playful"),
});

/** Escapa caracteres HTML para evitar XSS em páginas de callback OAuth. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Registra as rotas HTTP e WebSocket do Cérebro em uma instância Hono.
 *
 * Mantemos este módulo 100% independente do Node.js (sem importar APIs exclusivas
 * de servidor local), permitindo reutilizar exatamente as mesmas rotas quando
 * fizermos o deploy 24/7 na nuvem (Etapa 6).
 */
export function registerRoutes(
  app: Hono,
  {
    upgradeWebSocket,
    accessPin,
    sessionSecret = createSessionSecret(),
    sessionConfig,
    createBrain,
    stt,
    tts,
    defaultVoice,
    voiceTestHtml,
    readPublicAsset,
    readPublicBinary,
    mochiGifs,
    googleAuth,
    spotifyAuth,
    smartHome,
    pcControl,
    reminders,
  }: RegisterRoutesOptions,
): Hono {
  // Outro site aberto no navegador não pode comandar a Kiki (WebSocket ou POST/PUT/DELETE)
  app.use("*", async (c, next) => {
    const changesState = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
    if ((changesState || c.req.path === "/ws") && isForeignOrigin(c.req.raw)) {
      return c.json({ error: "Origem não permitida." }, 403);
    }
    await next();
  });

  const configuredPin = accessPin?.trim();
  if (configuredPin) {
    const publicPaths = new Set([
      "/health",
      "/manifest.json",
      "/icon.svg",
      ...PNG_ICON_PATHS,
      "/auth/pin",
    ]);

    const guard = new PinRateLimiter();
    /** Endereço do cliente exposto pelo @hono/node-server (ausente em testes). */
    const clientOf = (env: unknown) =>
      normalizeClientKey(
        (env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
          ?.incoming?.socket?.remoteAddress,
      );

    app.post("/auth/pin", async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as { pin?: unknown };
      const provided = typeof body.pin === "string" ? body.pin.trim() : "";
      const check = await verifyPinAttempt(
        provided,
        configuredPin,
        guard,
        clientOf(c.env),
      );
      if (!check.ok) return pinRejectedResponse(check.retryAfter);
      const isHttps = new URL(c.req.url).protocol === "https:";
      const setCookie = await buildSessionSetCookieHeader(
        configuredPin,
        sessionSecret,
        isHttps,
      );
      return c.json({ ok: true }, 200, { "Set-Cookie": setCookie });
    });

    app.delete("/auth/pin", (c) => {
      return c.json({ ok: true }, 200, {
        "Set-Cookie": `${KIKI_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`,
      });
    });

    app.use("*", async (c, next) => {
      if (publicPaths.has(c.req.path)) {
        await next();
        return;
      }
      const check = await authorizeRequest(
        c.req.raw,
        configuredPin,
        sessionSecret,
        guard,
        clientOf(c.env),
      );
      if (check.ok) {
        await next();
        return;
      }
      if (c.req.method === "GET" && (c.req.path === "/" || c.req.path === "/voice")) {
        return c.html(renderPinUnlockHtml(c.req.path), 200, {
          "Cache-Control": "no-store",
        });
      }
      return pinRejectedResponse(check.retryAfter);
    });
  }

  // Endpoint simples de monitoramento e verificação de saúde do serviço
  app.get("/health", (c) => {
    const quotaProvider = tts as
      | (TTSProvider & {
          getCharsUsed?: () => number;
          getMaxMonthlyChars?: () => number;
        })
      | undefined;

    return c.json({
      status: "ok",
      service: "ai-assistant-brain",
      protocolVersion: PROTOCOL_VERSION,
      voice: {
        stt: stt?.name ?? null,
        tts: tts?.name ?? null,
        defaultVoice: defaultVoice ?? DEFAULT_KIKI_VOICE,
        ...(quotaProvider?.getCharsUsed
          ? {
              ttsCharsUsedThisMonth: quotaProvider.getCharsUsed(),
              ttsMaxMonthlyChars: quotaProvider.getMaxMonthlyChars?.(),
            }
          : {}),
      },
    });
  });

  // Lista as vozes femininas pt-BR disponíveis para o seletor de teste
  app.get("/api/voices", (c) => {
    return c.json({
      defaultVoice: defaultVoice ?? DEFAULT_KIKI_VOICE,
      voices: KIKI_VOICES,
    });
  });

  // Permite testar cada voz feminina ao vivo no painel /voice sem precisar acordar a Kiki
  app.post("/api/tts-preview", async (c) => {
    if (!tts) {
      return c.json({ error: "TTS não configurado." }, 503);
    }

    const raw = await c.req.json().catch(() => ({}));
    const parsed = TtsPreviewBodySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Parâmetros inválidos para preview de voz." }, 400);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const result = await tts.synthesize(
        parsed.data.text,
        { voice: parsed.data.voice, mode: parsed.data.mode },
        controller.signal,
      );
      return new Response(new Uint8Array(result.audio), {
        headers: {
          "Content-Type": result.mimeType,
          "Cache-Control": "no-store",
          "X-TTS-Provider": result.provider,
          "X-TTS-Latency-Ms": String(result.latencyMs),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro ao gerar preview de voz.";
      return c.json({ error: msg }, 502);
    } finally {
      clearTimeout(timer);
    }
  });

  // Corpo Virtual da Kiki (Etapa 5 — Tela Cheia OLED + PWA em /)
  if (readPublicAsset) {
    app.get("/", (c) => {
      const html = readPublicAsset("index.html");
      return html ? c.html(html) : c.text("index.html não encontrado.", 404);
    });
    for (const name of PAGE_SCRIPTS) {
      app.get(`/${name}`, (c) => {
        const js = readPublicAsset(name);
        return js
          ? c.body(js, 200, { "Content-Type": "application/javascript; charset=utf-8" })
          : c.text(`${name} não encontrado.`, 404);
      });
    }
    app.get("/manifest.json", (c) => {
      const json = readPublicAsset("manifest.json");
      return json
        ? c.body(json, 200, { "Content-Type": "application/manifest+json; charset=utf-8" })
        : c.text("manifest.json não encontrado.", 404);
    });
    app.get("/icon.svg", (c) => {
      const svg = readPublicAsset("icon.svg");
      return svg
        ? c.body(svg, 200, { "Content-Type": "image/svg+xml; charset=utf-8" })
        : c.text("icon.svg não encontrado.", 404);
    });
  }
  if (readPublicBinary) {
    for (const path of PNG_ICON_PATHS) {
      app.get(path, (c) => {
        const png = readPublicBinary(path.slice(1));
        return png
          ? c.body(png, 200, { "Content-Type": "image/png" })
          : c.text("Ícone não encontrado.", 404);
      });
    }
    for (const [name, contentType] of Object.entries(VOICE_ID_FILES)) {
      app.get(`/voice-id/${name}`, (c) => {
        const file = readPublicBinary(`voice-id/${name}`);
        return file
          ? c.body(file, 200, { "Content-Type": contentType })
          : c.text("Rode: npm run setup:voice", 404);
      });
    }
  }

  // Catálogo e arquivos de GIFs locais do Mochi (pasta gitignored)
  app.get("/api/mochi-gifs", (c) => {
    if (!mochiGifs) {
      return c.json({
        available: false,
        total: 0,
        scales: [],
        idlePool: [],
        allFiles: [],
      });
    }
    return c.json(mochiGifs.getCatalog(), 200, { "Cache-Control": "no-store" });
  });

  app.get("/api/mochi-gifs/:filename", (c) => {
    if (!mochiGifs) {
      return c.text("Catálogo de GIFs desabilitado.", 404);
    }
    const filename = c.req.param("filename");
    const bytes = mochiGifs.readGif(filename);
    if (!bytes) {
      return c.text("GIF não encontrado.", 404);
    }
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "image/gif",
        "Cache-Control": "public, max-age=3600",
      },
    });
  });

  // Painel local de estúdio técnico e testes de voz (Etapa 2)
  if (voiceTestHtml) {
    app.get("/voice", (c) => {
      const html =
        typeof voiceTestHtml === "function" ? voiceTestHtml() : voiceTestHtml;
      return html ? c.html(html) : c.text("voice.html não encontrado.", 404);
    });
  }

  // ==========================================================================
  // Rotas OAuth 2.0 Multi-Contas do Google (Bloco 3B: Agenda, Gmail e Tasks)
  // ==========================================================================

  app.get("/auth/google/status", (c) => {
    if (!googleAuth) {
      return c.json({ configured: false, accounts: [] });
    }
    return c.json({
      configured: googleAuth.isConfigured(),
      accounts: googleAuth.listConnectedAccounts(),
    });
  });

  app.get("/auth/google/start", (c) => {
    if (!googleAuth || !googleAuth.isConfigured()) {
      return c.html(
        `<html><body style="font-family:system-ui;background:#0f1117;color:#eee;padding:32px;">
          <h2>Google OAuth ainda não configurado</h2>
          <p>Preencha <code>GOOGLE_OAUTH_CLIENT_ID</code> e <code>GOOGLE_OAUTH_CLIENT_SECRET</code> no arquivo <code>backend/.env</code> e reinicie o servidor.</p>
          <p><a href="/" style="color:#ffffff;">Voltar para a Kiki</a></p>
        </body></html>`,
        503,
      );
    }

    const account = c.req.query("account") ?? "pessoal";
    const authUrl = googleAuth.createAuthorizationUrl(account);
    return c.redirect(authUrl);
  });

  app.get("/auth/google/callback", async (c) => {
    if (!googleAuth) {
      return c.text("Google OAuth não habilitado.", 503);
    }

    const errorParam = c.req.query("error");
    if (errorParam) {
      return c.html(
        `<html><body style="font-family:system-ui;background:#0f1117;color:#fda4af;padding:32px;">
          <h2>Autorização cancelada</h2>
          <p>O Google retornou: <code>${escapeHtml(errorParam)}</code></p>
          <p><a href="/" style="color:#ffffff;">Voltar para a Kiki</a></p>
        </body></html>`,
        400,
      );
    }

    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return c.text("Parâmetros code/state ausentes no callback OAuth.", 400);
    }

    try {
      const linked = await googleAuth.handleCallback(code, state);
      return c.redirect(
        `/?connected=google&account=${encodeURIComponent(linked.account)}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro ao concluir OAuth.";
      return c.html(
        renderOAuthResultPage({
          ok: false,
          title: "Erro ao conectar conta Google",
          badge: "Falha",
          detail: msg,
        }),
        500,
      );
    }
  });

  // ==========================================================================
  // Rotas OAuth 2.0 do Spotify (Bloco 3C: Controle Completo — Premium)
  // ==========================================================================

  app.get("/auth/spotify/status", (c) => {
    if (!spotifyAuth) {
      return c.json({
        configured: false,
        connected: false,
        hasStreamingScope: false,
      });
    }
    return c.json(spotifyAuth.getStatus());
  });

  // Consulta leve de estado de reprodução em QUALQUER dispositivo Spotify (PC, celular ou Kiki Mesa)
  app.get("/api/spotify/playback", async (c) => {
    if (!spotifyAuth || !spotifyAuth.getStatus().connected) {
      return c.json({ connected: false, isPlaying: false }, 200, {
        "Cache-Control": "no-store",
      });
    }
    try {
      const token = await spotifyAuth.getAccessToken();
      const res = await fetch("https://api.spotify.com/v1/me/player", {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(6_000),
      });
      if (res.status === 204 || !res.ok) {
        return c.json({ connected: true, isPlaying: false }, 200, {
          "Cache-Control": "no-store",
        });
      }
      const data = (await res.json()) as {
        is_playing?: boolean;
        item?: { name?: string };
        device?: { name?: string };
      };
      return c.json(
        {
          connected: true,
          isPlaying: Boolean(data.is_playing),
          trackName: data.item?.name ?? null,
          deviceName: data.device?.name ?? null,
        },
        200,
        { "Cache-Control": "no-store" },
      );
    } catch {
      return c.json({ connected: true, isPlaying: false }, 200, {
        "Cache-Control": "no-store",
      });
    }
  });

  // Fornece access_token renovado para o Spotify Web Playback SDK ("Kiki (Mesa)")
  app.get("/auth/spotify/player-token", async (c) => {
    if (!spotifyAuth || !spotifyAuth.isConfigured()) {
      return c.json({ error: "Spotify OAuth não configurado." }, 503);
    }

    const status = spotifyAuth.getStatus();
    if (!status.connected) {
      return c.json({ error: "Spotify ainda não conectado." }, 401);
    }
    if (!status.hasStreamingScope) {
      return c.json(
        {
          error: "RECONNECT_REQUIRED",
          message:
            "Clique em Reconectar Spotify para liberar o player integrado da Kiki (escopo streaming).",
        },
        403,
      );
    }

    try {
      const accessToken = await spotifyAuth.getAccessToken();
      return c.json(
        { accessToken, deviceName: "Kiki (Mesa)" },
        200,
        { "Cache-Control": "no-store" },
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Erro ao obter token para o player Spotify.";
      return c.json({ error: msg }, 502);
    }
  });

  app.get("/auth/spotify/start", (c) => {
    if (!spotifyAuth || !spotifyAuth.isConfigured()) {
      return c.html(
        `<html><body style="font-family:system-ui;background:#0f1117;color:#eee;padding:32px;">
          <h2>Spotify OAuth ainda não configurado</h2>
          <p>Preencha <code>SPOTIFY_CLIENT_ID</code> e <code>SPOTIFY_CLIENT_SECRET</code> no arquivo <code>backend/.env</code> e reinicie o servidor.</p>
          <p><a href="/" style="color:#ffffff;">Voltar para a Kiki</a></p>
        </body></html>`,
        503,
      );
    }
    return c.redirect(spotifyAuth.createAuthorizationUrl());
  });

  app.get("/auth/spotify/callback", async (c) => {
    if (!spotifyAuth) {
      return c.text("Spotify OAuth não habilitado.", 503);
    }

    const reqUrl = new URL(c.req.url);
    const kikiHomeUrl =
      reqUrl.hostname === "127.0.0.1"
        ? `${reqUrl.protocol}//localhost:${reqUrl.port || "3001"}/`
        : "/";

    const errorParam = c.req.query("error");
    if (errorParam) {
      return c.html(
        renderOAuthResultPage({
          ok: false,
          title: "Autorização do Spotify cancelada",
          badge: "Cancelado",
          detail: `O Spotify retornou: ${errorParam}`,
        }),
        400,
      );
    }

    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return c.text("Parâmetros code/state ausentes no callback do Spotify.", 400);
    }

    try {
      await spotifyAuth.handleCallback(code, state);
      return c.redirect(`${kikiHomeUrl}?connected=spotify`);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Erro ao concluir OAuth do Spotify.";
      return c.html(
        renderOAuthResultPage({
          ok: false,
          title: "Erro ao conectar Spotify",
          badge: "Falha",
          detail: msg,
        }),
        500,
      );
    }
  });

  // ==========================================================================
  // Rotas de Estado e Painel Ao Vivo da Casa Inteligente & PC (Etapa 4)
  // ==========================================================================

  app.get("/api/smart-home/state", async (c) => {
    const [homeState, pcState] = await Promise.all([
      smartHome
        ? smartHome.getSnapshot()
        : Promise.resolve({
            provider: "virtual-home" as const,
            connected: false,
            devices: [],
            scenes: [],
          }),
      pcControl && pcControl.isAvailable()
        ? pcControl.getAudioStatus().catch(() => ({
            available: false,
            platform: process.platform,
          }))
        : Promise.resolve({ available: false, platform: process.platform }),
    ]);

    return c.json(
      { smartHome: homeState, pc: pcState },
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/smart-home/toggle", async (c) => {
    if (!smartHome) {
      return c.json({ error: "Casa Inteligente não habilitada." }, 503);
    }
    const raw = await c.req.json().catch(() => ({}));
    const parsed = z.object({ deviceId: z.string().min(1) }).safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Informe deviceId válido." }, 400);
    }
    try {
      const result = await smartHome.controlDevice({
        deviceQuery: parsed.data.deviceId,
        action: "toggle",
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Erro ao alternar dispositivo." },
        502,
      );
    }
  });

  app.post("/api/smart-home/scene", async (c) => {
    if (!smartHome) {
      return c.json({ error: "Casa Inteligente não habilitada." }, 503);
    }
    const raw = await c.req.json().catch(() => ({}));
    const parsed = z.object({ scene: z.string().min(1) }).safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Informe scene válida." }, 400);
    }
    try {
      const result = await smartHome.activateScene(parsed.data.scene);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : "Erro ao ativar cena." },
        502,
      );
    }
  });

  // Canal principal em tempo real entre o Corpo (simulador/ESP32) e o Cérebro
  if (upgradeWebSocket) {
    const preferences = createMemoryPreferences();
    const safeModeGuard = new PinRateLimiter(undefined, SAFE_MODE_LIMITS);
    app.get(
      "/ws",
      upgradeWebSocket(() => {
        let session: AssistantSession | null = null;

        return {
          onOpen(_event, ws) {
            const send = (message: ServerMessage) => {
              try {
                ws.send(JSON.stringify(message));
              } catch {
                // Ignora envio tardio se o socket fechou no meio de uma resposta assíncrona
              }
            };
            session = new AssistantSession(send, {
              config: sessionConfig,
              brain: createBrain?.(),
              stt,
              tts,
              defaultVoice,
              reminders,
              preferences,
              verifyPin: configuredPin
                ? (pin) => verifyPinAttempt(pin, configuredPin, safeModeGuard, "menu")
                : undefined,
            });
          },

          onMessage(event, ws) {
            if (!session) return;

            // Frames binários puros (futuro streaming Opus do ESP32)
            if (typeof event.data !== "string") {
              ws.send(
                JSON.stringify({
                  type: "error",
                  code: "BINARY_AUDIO_RESERVED",
                  message:
                    "Envie áudio pelo evento JSON 'user_audio' na Etapa 2; frames binários Opus entram na Etapa 7.",
                } satisfies ServerMessage),
              );
              return;
            }

            // 1. Faz o parse seguro do JSON recebido
            let raw: unknown;
            try {
              raw = JSON.parse(event.data);
            } catch {
              ws.send(
                JSON.stringify({
                  type: "error",
                  code: "INVALID_JSON",
                  message: "Mensagem recebida não é um JSON válido.",
                } satisfies ServerMessage),
              );
              return;
            }

            // 2. Valida o payload contra o contrato oficial (Zod)
            const parsed = ClientMessageSchema.safeParse(raw);
            if (!parsed.success) {
              ws.send(
                JSON.stringify({
                  type: "error",
                  code: "INVALID_MESSAGE",
                  message: parsed.error.issues
                    .map(
                      (issue) =>
                        `${issue.path.join(".") || "root"}: ${issue.message}`,
                    )
                    .join("; "),
                } satisfies ServerMessage),
              );
              return;
            }

            // 3. Delega o evento validado para a máquina de estados da sessão
            void session.handleMessage(parsed.data);
          },

          onClose() {
            session?.dispose();
            session = null;
          },
        };
      }),
    );
  }

  return app;
}

export function renderOAuthResultPage(opts: {
  ok: boolean;
  title: string;
  badge: string;
  detail: string;
  subtitle?: string;
  voiceUrl?: string;
}): string {
  const accent = opts.ok ? "#34d399" : "#fb7185";
  const accentSoft = opts.ok ? "rgba(52, 211, 153, 0.14)" : "rgba(251, 113, 133, 0.14)";
  const accentBorder = opts.ok ? "rgba(52, 211, 153, 0.36)" : "rgba(251, 113, 133, 0.36)";
  const iconSvg = opts.ok
    ? `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="${accent}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`
    : `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="${accent}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/><circle cx="12" cy="12" r="10"/></svg>`;
  const voiceHref = escapeHtml(opts.voiceUrl ?? "/voice");

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="theme-color" content="#000000" />
  <title>Kiki • ${escapeHtml(opts.title)}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: radial-gradient(700px 360px at 50% -10%, rgba(255,255,255,0.06), transparent 65%), #000000;
      color: #f4f4f5;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
      display: grid;
      place-items: center;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 420px;
      padding: 28px 24px 24px;
      border-radius: 22px;
      background: rgba(16, 17, 22, 0.9);
      border: 1px solid rgba(255,255,255,0.1);
      box-shadow: 0 24px 60px rgba(0,0,0,0.65);
      text-align: center;
    }
    .icon-ring {
      width: 56px;
      height: 56px;
      margin: 0 auto 14px;
      border-radius: 999px;
      display: grid;
      place-items: center;
      background: ${accentSoft};
      border: 1px solid ${accentBorder};
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      color: ${accent};
      background: ${accentSoft};
      border: 1px solid ${accentBorder};
      margin-bottom: 10px;
    }
    h1 { margin: 0 0 8px; font-size: 19px; letter-spacing: -0.02em; }
    p { margin: 0 0 10px; font-size: 13.5px; color: #d4d4d8; line-height: 1.5; }
    .sub { font-size: 12.5px; color: #8b92a2; margin-bottom: 20px; }
    .actions { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-top: 18px; }
    a {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 10px 18px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      text-decoration: none;
      transition: background 0.15s ease;
    }
    .primary { background: #ffffff; color: #09090b; }
    .primary:hover { background: #e4e4e7; }
    .ghost { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); color: #f4f4f5; }
    .ghost:hover { background: rgba(255,255,255,0.12); }
  </style>
</head>
<body>
  <main class="card">
    <div class="icon-ring">${iconSvg}</div>
    <span class="badge">${escapeHtml(opts.badge)}</span>
    <h1>${escapeHtml(opts.title)}</h1>
    <p>${escapeHtml(opts.detail)}</p>
    ${opts.subtitle ? `<p class="sub">${escapeHtml(opts.subtitle)}</p>` : ""}
    <div class="actions">
      <a class="primary" href="/">Voltar para a Kiki</a>
      <a class="ghost" href="${voiceHref}">Central & Diagnóstico</a>
    </div>
  </main>
</body>
</html>`;
}
