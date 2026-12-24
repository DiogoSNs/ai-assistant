import { DurableObject } from "cloudflare:workers";
import { Hono } from "hono";
import { PNG_ICON_PATHS, registerRoutes, renderOAuthResultPage } from "./app.js";
import { BrainService } from "./brain/brainService.js";
import { LLMRouter } from "./brain/llmRouter.js";
import {
  DEFAULT_USER_PROFILE,
  UserProfileSchema,
  type UserProfile,
} from "./brain/memory.js";
import { createProviderChain } from "./brain/providers/chain.js";
import { MockLLMProvider } from "./brain/providers/mockProvider.js";
import { GoogleAuthManager } from "./integrations/googleAuth.js";
import {
  HomeAssistantProvider,
  WebhookBridgeSmartHomeProvider,
  type SmartHomeProvider,
} from "./integrations/smartHome.js";
import { SpotifyAuthManager } from "./integrations/spotifyAuth.js";
import { PhoneLightHomeProvider } from "./integrations/phoneLight.js";
import {
  ClientMessageSchema,
  type ServerMessage,
} from "./protocol/messages.js";
import {
  KIKI_SESSION_COOKIE,
  authorizeRequest,
  MIN_SESSION_SECRET_LENGTH,
  buildSessionSetCookieHeader,
  isForeignOrigin,
  pinRejectedResponse,
  renderPinUnlockHtml,
  verifyPinAttempt,
} from "./security/pinAuth.js";
import {
  PinRateLimiter,
  SAFE_MODE_LIMITS,
  normalizeClientKey,
  withFallbackGuard,
  type AttemptMap,
} from "./security/pinRateLimiter.js";
import { ReminderService } from "./session/reminders.js";
import { AssistantSession } from "./session/sessionManager.js";
import { createToolCatalog } from "./tools/catalog.js";
import {
  DEFAULT_MAX_MONTHLY_CHARS,
  GoogleCloudTtsProvider,
  type TtsUsageRecord,
} from "./voice/googleCloudTtsProvider.js";
import { createSttProvider } from "./voice/sttChain.js";
import { DEFAULT_KIKI_VOICE, type STTProvider, type TTSProvider } from "./voice/types.js";
import {
  SqliteGoogleTokenStore,
  SqliteKvStore,
  SqliteLightStateStore,
  SqlitePreferenceStore,
  SqliteMochiGifStore,
  SqliteNoteStore,
  SqliteReminderStore,
  SqliteSpotifyTokenStore,
  SqliteTtsUsageStore,
  initKikiSqliteSchema,
} from "./worker/sqliteStores.js";
import { RemoteLightBridge } from "./worker/remoteLightBridge.js";
import { RemotePcBridgeProvider } from "./worker/remotePcBridge.js";

// ============================================================================
// Runtime Cloudflare Workers 24/7 (Etapa 6A — ADR #007)
// - Static Assets em `public/` protegidos por PIN na borda
// - 1 Durable Object SQLite (`KikiBrainDO`) persistindo perfil, OAuth, notas,
//   cota mensal TTS, casa virtual e os 33 GIFs privados do Mochi
// - WebSocket nativo (`WebSocketPair`) reutilizando 100% da `AssistantSession`
// ============================================================================

const ALLOWED_SYNC_KEYS = new Set([
  "profile",
  "google_tokens",
  "spotify_tokens",
  "notes",
  "tts_usage",
  "virtual_home",
]);

interface WorkerSecretsEnv extends Env {
  KIKI_ACCESS_PIN?: string;
  KIKI_SESSION_SECRET?: string;
  GOOGLE_TTS_API_KEY?: string;
  GOOGLE_TTS_MAX_MONTHLY_CHARS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  HA_URL?: string;
  HA_TOKEN?: string;
  ANDROID_BRIDGE_WEBHOOK_URL?: string;
}

interface RuntimeBundle {
  origin: string;
  app: Hono;
  createBrain: () => BrainService;
  stt?: STTProvider;
  tts?: TTSProvider;
  defaultVoice: string;
}

export class KikiBrainDO extends DurableObject<WorkerSecretsEnv> {
  private readonly kv: SqliteKvStore;
  private readonly mochiGifs: SqliteMochiGifStore;
  private readonly pcBridge = new RemotePcBridgeProvider();
  private readonly lightBridge = new RemoteLightBridge();
  private readonly reminders: ReminderService;
  /** Conversas abertas agora, uma por aparelho conectado. */
  private readonly sessions = new Set<AssistantSession>();
  private readonly pinLimiter: PinRateLimiter;
  /** Separado do login: um ataque vindo da internet não pode travar o PIN do menu. */
  private readonly safeModeLimiter = new PinRateLimiter(undefined, SAFE_MODE_LIMITS);
  private bundle: RuntimeBundle | null = null;
  private socketSeq = 0;

  constructor(ctx: DurableObjectState, env: WorkerSecretsEnv) {
    super(ctx, env);
    // Síncrono de propósito: os lembretes abaixo já leem a tabela
    initKikiSqliteSchema(this.ctx.storage.sql);
    this.kv = new SqliteKvStore(this.ctx.storage.sql);
    this.mochiGifs = new SqliteMochiGifStore(this.ctx.storage.sql);
    this.pinLimiter = new PinRateLimiter({
      load: () => this.kv.getJson<AttemptMap>("pin_attempts") ?? {},
      save: (attempts) => this.kv.setJson("pin_attempts", attempts),
    });
    // O alarme do Durable Object acorda a Kiki na hora do lembrete, mesmo após reinício
    this.reminders = new ReminderService(
      new SqliteReminderStore(this.kv),
      (dueAt) => {
        void (dueAt === null
          ? this.ctx.storage.deleteAlarm()
          : this.ctx.storage.setAlarm(dueAt));
      },
    );
  }

  // Chamados via RPC pelo Worker: o contador precisa ser único entre todas as bordas
  public pinRetryAfter(client: string): number {
    return this.pinLimiter.retryAfter(client);
  }
  public pinFailed(client: string, guess: string): void {
    this.pinLimiter.recordFailure(client, guess);
  }
  public pinSucceeded(client: string): void {
    this.pinLimiter.recordSuccess(client);
  }

  public override async alarm(): Promise<void> {
    this.reminders.flushDue();
  }

  private loadProfile(): UserProfile {
    const raw = this.kv.getJson<unknown>("profile");
    if (!raw) return DEFAULT_USER_PROFILE;
    const parsed = UserProfileSchema.safeParse(raw);
    return parsed.success ? parsed.data : DEFAULT_USER_PROFILE;
  }

  private buildRuntime(origin: string): RuntimeBundle {
    const env = this.env;

    // 1. Provedores de IA (Groq -> Gemini -> modelos de reserva; Mock se não houver chave)
    const providers = createProviderChain({
      groqApiKey: env.GROQ_API_KEY,
      groqModel: env.GROQ_MODEL,
      geminiApiKey: env.GEMINI_API_KEY,
      geminiModel: env.GEMINI_MODEL,
    });
    if (providers.length === 0) {
      providers.push(new MockLLMProvider());
    }
    const router = new LLMRouter({ providers });

    // 2. Voz (Groq Whisper + Google Cloud TTS com cota persistida no SQLite!)
    const stt = createSttProvider({
      groqApiKey: env.GROQ_API_KEY,
      geminiApiKey: env.GEMINI_API_KEY,
    });

    const ttsApiKey =
      env.GOOGLE_CLOUD_TTS_API_KEY?.trim() ||
      env.GOOGLE_TTS_API_KEY?.trim() ||
      env.GEMINI_API_KEY?.trim();
    const maxMonthlyChars = Number(env.GOOGLE_TTS_MAX_MONTHLY_CHARS);
    const tts: TTSProvider | undefined = ttsApiKey
      ? new GoogleCloudTtsProvider({
          apiKey: ttsApiKey,
          maxMonthlyChars:
            Number.isFinite(maxMonthlyChars) && maxMonthlyChars > 0
              ? maxMonthlyChars
              : DEFAULT_MAX_MONTHLY_CHARS,
          usageStore: new SqliteTtsUsageStore(this.kv),
        })
      : undefined;
    const defaultVoice = env.KIKI_VOICE?.trim() || DEFAULT_KIKI_VOICE;

    // 3. Integrações persistidas em SQLite dentro deste Durable Object
    const googleAuth = new GoogleAuthManager({
      clientId:
        env.GOOGLE_OAUTH_CLIENT_ID?.trim() || env.GOOGLE_CLIENT_ID?.trim(),
      clientSecret:
        env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ||
        env.GOOGLE_CLIENT_SECRET?.trim(),
      redirectUri: `${origin}/auth/google/callback`,
      store: new SqliteGoogleTokenStore(this.kv),
    });

    const spotifyAuth = new SpotifyAuthManager({
      clientId: env.SPOTIFY_CLIENT_ID?.trim(),
      clientSecret: env.SPOTIFY_CLIENT_SECRET?.trim(),
      redirectUri: `${origin}/auth/spotify/callback`,
      store: new SqliteSpotifyTokenStore(this.kv),
    });

    const haUrl = env.HA_URL?.trim();
    const haToken = env.HA_TOKEN?.trim();
    const baseHome: SmartHomeProvider =
      haUrl && haToken
        ? new HomeAssistantProvider({ baseUrl: haUrl, token: haToken })
        : new PhoneLightHomeProvider(
            this.lightBridge,
            new SqliteLightStateStore(this.kv),
          );
    const smartHome: SmartHomeProvider = env.ANDROID_BRIDGE_WEBHOOK_URL?.trim()
      ? new WebhookBridgeSmartHomeProvider(baseHome, {
          webhookUrl: env.ANDROID_BRIDGE_WEBHOOK_URL.trim(),
        })
      : baseHome;

    // 4. Catálogo completo de ferramentas da Kiki
    const tools = createToolCatalog({
      tavilyApiKey: env.TAVILY_API_KEY,
      geminiApiKey: env.GEMINI_API_KEY,
      geminiModel: env.GEMINI_MODEL,
      noteStore: new SqliteNoteStore(this.kv),
      googleAuth,
      spotifyAuth,
      smartHome,
      pcControl: this.pcBridge,
    });

    const createBrain = () =>
      new BrainService({
        router,
        profile: this.loadProfile(),
        tools,
      });

    // 5. Rotas Hono reaproveitadas 1:1 + rotas privadas de sincronização SQLite
    const app = new Hono();
    registerRoutes(app, {
      createBrain,
      stt,
      tts,
      defaultVoice,
      mochiGifs: this.mochiGifs,
      googleAuth,
      spotifyAuth,
      smartHome,
      pcControl: this.pcBridge,
    });

    app.get("/api/admin/status", (c) => {
      const profile = this.loadProfile();
      const gifs = this.mochiGifs.getCatalog();
      return c.json({
        ok: true,
        storedKeys: [...ALLOWED_SYNC_KEYS].filter((key) => this.kv.has(key)),
        mochiGifNames: gifs.allFiles,
        profileNickname: profile.nickname,
        googleAccounts: googleAuth.listConnectedAccounts().length,
        spotifyConnected: spotifyAuth.getStatus().connected,
        notesCount: new SqliteNoteStore(this.kv).load().length,
        mochiGifsCount: gifs.total,
        ttsUsage: new SqliteTtsUsageStore(this.kv).load(),
      });
    });

    app.put("/api/admin/kv/:key", async (c) => {
      const key = c.req.param("key");
      if (!ALLOWED_SYNC_KEYS.has(key)) {
        return c.json({ error: "Chave não permitida." }, 400);
      }
      const payload = await c.req.json().catch(() => undefined);
      if (payload === undefined) {
        return c.json({ error: "JSON inválido." }, 400);
      }
      if (key === "tts_usage") {
        // A sincronização nunca pode diminuir o consumo já contado no mês
        const current = this.kv.getJson<TtsUsageRecord>(key);
        const incoming = payload as Partial<TtsUsageRecord> | null;
        if (
          current &&
          !(
            incoming?.monthKey === current.monthKey &&
            Number(incoming.charsUsed) > current.charsUsed
          )
        ) {
          return c.json({ ok: true, key, kept: true });
        }
      }
      this.kv.setJson(key, payload);
      // Invalida o cache do bundle para carregar imediatamente tokens/cota/perfil atualizados
      this.bundle = null;
      return c.json({ ok: true, key });
    });

    app.delete("/api/admin/mochi-gifs/:filename", (c) => {
      const deleted = this.mochiGifs.deleteGif(c.req.param("filename"));
      return c.json({ ok: deleted }, deleted ? 200 : 400);
    });

    app.put("/api/admin/mochi-gifs/:filename", async (c) => {
      const filename = c.req.param("filename");
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > 2 * 1024 * 1024) {
        return c.json({ error: "Tamanho de GIF inválido." }, 400);
      }
      const saved = this.mochiGifs.putGif(filename, bytes);
      if (!saved) {
        return c.json({ error: "Nome de arquivo inválido." }, 400);
      }
      return c.json({ ok: true, filename, bytes: bytes.byteLength });
    });

    return { origin, app, createBrain, stt, tts, defaultVoice };
  }

  private getBundle(origin: string): RuntimeBundle {
    if (!this.bundle || this.bundle.origin !== origin) {
      this.bundle = this.buildRuntime(origin);
    }
    return this.bundle;
  }

  private handleWebSocketUpgrade(origin: string): Response {
    const bundle = this.getBundle(origin);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    this.socketSeq += 1;
    const socketId = `ws-${Date.now()}-${this.socketSeq}`;

    const send = (message: ServerMessage) => {
      try {
        server.send(JSON.stringify(message));
      } catch {
        // Ignora envio se o socket fechou no meio de um turno assíncrono
      }
    };

    const accessPin = this.env.KIKI_ACCESS_PIN?.trim();
    const session: AssistantSession = new AssistantSession(send, {
      brain: bundle.createBrain(),
      stt: bundle.stt,
      tts: bundle.tts,
      defaultVoice: bundle.defaultVoice,
      reminders: this.reminders,
      preferences: new SqlitePreferenceStore(this.kv),
      verifyPin: accessPin
        ? (pin) => verifyPinAttempt(pin, accessPin, this.safeModeLimiter, "menu")
        : undefined,
      isBusyElsewhere: () =>
        [...this.sessions].some(
          // O mesmo aparelho que caiu e voltou não é barrado pela própria conversa antiga
          (other) => other.deviceId !== session.deviceId && other.isEngaged,
        ),
    });
    this.sessions.add(session);

    server.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        send({
          type: "error",
          code: "BINARY_AUDIO_RESERVED",
          message:
            "Envie áudio pelo evento JSON 'user_audio'; frames binários Opus entram na Etapa 7.",
        });
        return;
      }

      let raw: unknown;
      try {
        raw = JSON.parse(event.data);
      } catch {
        send({
          type: "error",
          code: "INVALID_JSON",
          message: "Mensagem recebida não é um JSON válido.",
        });
        return;
      }

      const parsed = ClientMessageSchema.safeParse(raw);
      if (!parsed.success) {
        send({
          type: "error",
          code: "INVALID_MESSAGE",
          message: parsed.error.issues
            .map(
              (issue) => `${issue.path.join(".") || "root"}: ${issue.message}`,
            )
            .join("; "),
        });
        return;
      }

      if (parsed.data.type === "hello" && parsed.data.capabilities?.pcControl) {
        this.pcBridge.attach(socketId, send);
      }
      if (parsed.data.type === "hello" && parsed.data.capabilities?.lightControl) {
        this.lightBridge.attach(socketId, send);
      }

      if (parsed.data.type === "pc_command_result") {
        this.pcBridge.handleResult(parsed.data);
        return;
      }
      if (parsed.data.type === "light_command_result") {
        this.lightBridge.handleResult(parsed.data);
        return;
      }

      void session.handleMessage(parsed.data);
    });

    server.addEventListener("close", () => {
      this.sessions.delete(session);
      this.pcBridge.detach(socketId);
      this.lightBridge.detach(socketId);
      session.dispose();
    });

    server.addEventListener("error", () => {
      this.sessions.delete(session);
      this.pcBridge.detach(socketId);
      this.lightBridge.detach(socketId);
      session.dispose();
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  public override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (
      url.pathname === "/ws" &&
      request.headers.get("upgrade")?.toLowerCase() === "websocket"
    ) {
      return this.handleWebSocketUpgrade(url.origin);
    }

    const bundle = this.getBundle(url.origin);
    return bundle.app.fetch(request);
  }
}

const localPinLimiter = new PinRateLimiter();

const PUBLIC_ASSET_PATHS = new Set([
  "/manifest.json",
  "/icon.svg",
  ...PNG_ICON_PATHS,
]);
const PROTECTED_ASSET_PATHS = new Set([
  "/",
  "/index.html",
  "/kiki-face.js",
  "/kiki-app.js",
  "/kiki-voice-id.js",
  "/kiki-voice-worker.js",
  "/voice",
  "/voice.html",
]);

/**
 * Volta do login do Google e do Spotify. No celular o login abre no navegador, que não tem o
 * PIN do app. Pode passar sem ele porque o `state` da URL é assinado e só sai de quem já entrou.
 */
const OAUTH_CALLBACK_PATHS = new Set([
  "/auth/google/callback",
  "/auth/spotify/callback",
]);

/** Quem voltou sem PIN não está no app: em vez de abrir a Kiki ali, avisa que deu certo. */
function finishOAuthOutsideKiki(response: Response): Response {
  if (response.status !== 302) return response;
  return new Response(
    renderOAuthResultPage({
      ok: true,
      title: "Conta conectada",
      badge: "Tudo certo",
      detail: "Pode fechar esta página e voltar para o app da Kiki.",
    }),
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

export default {
  async fetch(request: Request, env: WorkerSecretsEnv): Promise<Response> {
    try {
      const url = new URL(request.url);
      const path = url.pathname;

      // 1. Assets públicos do PWA (manifesto + ícone) servidos direto da borda
      if (PUBLIC_ASSET_PATHS.has(path)) {
        return env.ASSETS.fetch(request);
      }

      // 2. Endpoints de autenticação por PIN (POST desbloqueia com cookie seguro, DELETE sai)
      const expectedPin = env.KIKI_ACCESS_PIN?.trim();
      const stub = env.KIKI_BRAIN.getByName("didi-main");
      const guard = withFallbackGuard(
        {
          retryAfter: (client) => stub.pinRetryAfter(client),
          recordFailure: (client, guess) => stub.pinFailed(client, guess),
          recordSuccess: (client) => stub.pinSucceeded(client),
        },
        localPinLimiter,
      );
      const client = normalizeClientKey(request.headers.get("cf-connecting-ip"));

      // Publicada sem PIN, a Kiki fica fechada em vez de aberta para a internet inteira
      const isLocalDev = ["localhost", "127.0.0.1"].includes(url.hostname);
      if (!expectedPin && !isLocalDev && path !== "/health") {
        return Response.json(
          {
            error:
              "PIN não configurado. Rode 'npx wrangler secret put KIKI_ACCESS_PIN' em backend/.",
          },
          { status: 503 },
        );
      }

      const sessionSecret = env.KIKI_SESSION_SECRET?.trim() ?? "";
      if (expectedPin && sessionSecret.length < MIN_SESSION_SECRET_LENGTH && path !== "/health") {
        return Response.json(
          {
            error:
              "Chave do cookie não configurada. Rode 'npx wrangler secret put KIKI_SESSION_SECRET' em backend/ com 64 caracteres aleatórios.",
          },
          { status: 503 },
        );
      }

      const changesState = !["GET", "HEAD", "OPTIONS"].includes(request.method);
      if ((changesState || path === "/ws") && isForeignOrigin(request)) {
        return Response.json({ error: "Origem não permitida." }, { status: 403 });
      }

      if (path === "/auth/pin") {
        if (request.method === "DELETE") {
          return Response.json(
            { ok: true },
            {
              headers: {
                "Set-Cookie": `${KIKI_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`,
              },
            },
          );
        }
        if (request.method === "POST") {
          if (!expectedPin) {
            return Response.json({ ok: true });
          }
          const body = (await request.json().catch(() => ({}))) as {
            pin?: unknown;
          };
          const provided = typeof body.pin === "string" ? body.pin.trim() : "";
          const check = await verifyPinAttempt(
            provided,
            expectedPin,
            guard,
            client,
          );
          if (!check.ok) return pinRejectedResponse(check.retryAfter);
          const setCookie = await buildSessionSetCookieHeader(
            expectedPin,
            sessionSecret,
            url.protocol === "https:",
          );
          return Response.json(
            { ok: true },
            { headers: { "Set-Cookie": setCookie } },
          );
        }
        return Response.json({ error: "Method Not Allowed" }, { status: 405 });
      }

      // 3. Verificação obrigatória do PIN para todas as rotas exceto /health
      if (expectedPin && path !== "/health") {
        const check = await authorizeRequest(
          request,
          expectedPin,
          sessionSecret,
          guard,
          client,
        );
        if (!check.ok) {
          if (request.method === "GET" && OAUTH_CALLBACK_PATHS.has(path)) {
            return finishOAuthOutsideKiki(await stub.fetch(request));
          }
          if (
            request.method === "GET" &&
            (path === "/" || path === "/voice" || path === "/voice.html")
          ) {
            return new Response(renderPinUnlockHtml(path), {
              status: 200,
              headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store",
              },
            });
          }
          return pinRejectedResponse(check.retryAfter);
        }
      }

      // 4. Assets protegidos do Corpo Virtual (/ e /voice) servidos direto sem redirect loop
      if (PROTECTED_ASSET_PATHS.has(path) || path.startsWith("/voice-id/")) {
        const assetRequest =
          path === "/" || path === "/voice"
            ? new Request(
                (() => {
                  const rewritten = new URL(request.url);
                  rewritten.pathname =
                    path === "/" ? "/index.html" : "/voice.html";
                  return rewritten.toString();
                })(),
                request,
              )
            : request;
        const assetResponse = await env.ASSETS.fetch(assetRequest);
        const headers = new Headers(assetResponse.headers);
        headers.set("Cache-Control", "no-cache");
        // Quem usa a Kiki sempre não precisa digitar o PIN de novo a cada 90 dias
        if (path === "/" && expectedPin && !request.headers.has("x-kiki-pin")) {
          const isHttps = url.protocol === "https:";
          headers.set(
            "Set-Cookie",
            await buildSessionSetCookieHeader(expectedPin, sessionSecret, isHttps),
          );
        }
        return new Response(assetResponse.body, {
          status: assetResponse.status,
          statusText: assetResponse.statusText,
          headers,
        });
      }

      // 5. Demais rotas (/ws, /health, /api/*, /auth/google/*, /auth/spotify/*) -> KikiBrainDO
      return stub.fetch(request);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          message: "kiki worker unhandled error",
          error: msg,
          path: new URL(request.url).pathname,
        }),
      );
      return Response.json({ error: "Internal server error" }, { status: 500 });
    }
  },
} satisfies ExportedHandler<WorkerSecretsEnv>;
