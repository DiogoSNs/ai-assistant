import { DurableObject } from "cloudflare:workers";
import { Hono } from "hono";
import { registerRoutes } from "./app.js";
import { BrainService } from "./brain/brainService.js";
import { LLMRouter } from "./brain/llmRouter.js";
import {
  DEFAULT_USER_PROFILE,
  UserProfileSchema,
  type UserProfile,
} from "./brain/memory.js";
import { GeminiProvider } from "./brain/providers/geminiProvider.js";
import { GroqProvider } from "./brain/providers/groqProvider.js";
import { MockLLMProvider } from "./brain/providers/mockProvider.js";
import type { LLMProvider } from "./brain/types.js";
import { GoogleAuthManager } from "./integrations/googleAuth.js";
import {
  HomeAssistantProvider,
  VirtualHomeProvider,
  WebhookBridgeSmartHomeProvider,
  type SmartHomeProvider,
} from "./integrations/smartHome.js";
import { SpotifyAuthManager } from "./integrations/spotifyAuth.js";
import {
  ClientMessageSchema,
  type ServerMessage,
} from "./protocol/messages.js";
import {
  KIKI_SESSION_COOKIE,
  authorizeRequest,
  buildSessionSetCookieHeader,
  isForeignOrigin,
  pinRejectedResponse,
  renderPinUnlockHtml,
  verifyPinAttempt,
} from "./security/pinAuth.js";
import {
  PinRateLimiter,
  normalizeClientKey,
  type AttemptMap,
  type PinGuard,
} from "./security/pinRateLimiter.js";
import { ReminderService } from "./session/reminders.js";
import { AssistantSession } from "./session/sessionManager.js";
import { dateTimeTool } from "./tools/dateTimeTool.js";
import { createGoogleCalendarTools } from "./tools/google/calendarTools.js";
import { createGmailReadTool } from "./tools/google/gmailTools.js";
import { createGoogleTasksTools } from "./tools/google/tasksTools.js";
import { createLongTermMemoryTools } from "./tools/memoryTools.js";
import { ToolRegistry } from "./tools/registry.js";
import { createPcControlTool } from "./tools/pcTools.js";
import { createSelfConfigTools } from "./tools/selfConfigTools.js";
import { createSmartHomeTools } from "./tools/smartHomeTools.js";
import { createSpotifyTools } from "./tools/spotify/spotifyTools.js";
import { timerTool } from "./tools/timerTool.js";
import { assistantVolumeTool } from "./tools/volumeTool.js";
import { weatherTool } from "./tools/weatherTool.js";
import { createWebSearchTool } from "./tools/webSearchTool.js";
import { GoogleCloudTtsProvider } from "./voice/googleCloudTtsProvider.js";
import { GroqSttProvider } from "./voice/groqSttProvider.js";
import { DEFAULT_KIKI_VOICE, type STTProvider, type TTSProvider } from "./voice/types.js";
import {
  SqliteGoogleTokenStore,
  SqliteKvStore,
  SqliteMochiGifStore,
  SqliteNoteStore,
  SqliteReminderStore,
  SqliteSpotifyTokenStore,
  SqliteTtsUsageStore,
  SqliteVirtualHomeStore,
  initKikiSqliteSchema,
} from "./worker/sqliteStores.js";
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
  private readonly reminders: ReminderService;
  private readonly pinLimiter: PinRateLimiter;
  private bundle: RuntimeBundle | null = null;
  private socketSeq = 0;

  constructor(ctx: DurableObjectState, env: WorkerSecretsEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      initKikiSqliteSchema(this.ctx.storage.sql);
    });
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

    // 1. Provedores de IA (Groq -> Gemini -> Mock)
    const providers: LLMProvider[] = [];
    if (env.GROQ_API_KEY?.trim()) {
      providers.push(
        new GroqProvider({
          apiKey: env.GROQ_API_KEY.trim(),
          model: env.GROQ_MODEL?.trim() || undefined,
        }),
      );
    }
    if (env.GEMINI_API_KEY?.trim()) {
      providers.push(
        new GeminiProvider({
          apiKey: env.GEMINI_API_KEY.trim(),
          model: env.GEMINI_MODEL?.trim() || undefined,
        }),
      );
    }
    if (providers.length === 0) {
      providers.push(new MockLLMProvider());
    }
    const router = new LLMRouter({ providers });

    // 2. Voz (Groq Whisper + Google Cloud TTS com cota persistida no SQLite!)
    const stt: STTProvider | undefined = env.GROQ_API_KEY?.trim()
      ? new GroqSttProvider({ apiKey: env.GROQ_API_KEY.trim() })
      : undefined;

    const ttsApiKey =
      env.GOOGLE_CLOUD_TTS_API_KEY?.trim() ||
      env.GOOGLE_TTS_API_KEY?.trim() ||
      env.GEMINI_API_KEY?.trim();
    const maxMonthlyChars = Number(env.GOOGLE_TTS_MAX_MONTHLY_CHARS || 850_000);
    const tts: TTSProvider | undefined = ttsApiKey
      ? new GoogleCloudTtsProvider({
          apiKey: ttsApiKey,
          maxMonthlyChars:
            Number.isFinite(maxMonthlyChars) && maxMonthlyChars > 0
              ? maxMonthlyChars
              : 850_000,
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
        : new VirtualHomeProvider(new SqliteVirtualHomeStore(this.kv));
    const smartHome: SmartHomeProvider = env.ANDROID_BRIDGE_WEBHOOK_URL?.trim()
      ? new WebhookBridgeSmartHomeProvider(baseHome, {
          webhookUrl: env.ANDROID_BRIDGE_WEBHOOK_URL.trim(),
        })
      : baseHome;

    // 4. Catálogo completo de ferramentas da Kiki
    const tools = new ToolRegistry();
    tools.register(dateTimeTool);
    tools.register(weatherTool);
    tools.register(
      createWebSearchTool({
        tavilyApiKey: env.TAVILY_API_KEY?.trim(),
        geminiApiKey: env.GEMINI_API_KEY?.trim(),
        geminiModel: env.GEMINI_MODEL?.trim(),
      }),
    );
    tools.register(timerTool);
    tools.register(assistantVolumeTool);
    for (const memTool of createLongTermMemoryTools(new SqliteNoteStore(this.kv))) {
      tools.register(memTool);
    }
    const [listEvents, createEvent] = createGoogleCalendarTools(googleAuth);
    const gmailRead = createGmailReadTool(googleAuth);
    const [listTasks, createTask] = createGoogleTasksTools(googleAuth);
    tools.register(listEvents);
    tools.register(createEvent);
    tools.register(gmailRead);
    tools.register(listTasks);
    tools.register(createTask);
    for (const spTool of createSpotifyTools(spotifyAuth)) {
      tools.register(spTool);
    }
    for (const shTool of createSmartHomeTools(smartHome)) {
      tools.register(shTool);
    }
    tools.register(createPcControlTool(this.pcBridge));
    for (const selfTool of createSelfConfigTools({
      hasTavilySearch: Boolean(env.TAVILY_API_KEY?.trim()),
      hasGeminiSearch: Boolean(env.GEMINI_API_KEY?.trim()),
      googleAuth,
      spotifyAuth,
      smartHome,
      pcControl: this.pcBridge,
    })) {
      tools.register(selfTool);
    }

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

    const session = new AssistantSession(send, {
      brain: bundle.createBrain(),
      stt: bundle.stt,
      tts: bundle.tts,
      defaultVoice: bundle.defaultVoice,
      reminders: this.reminders,
    });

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

      if (parsed.data.type === "pc_command_result") {
        this.pcBridge.handleResult(parsed.data);
        return;
      }

      void session.handleMessage(parsed.data);
    });

    server.addEventListener("close", () => {
      this.pcBridge.detach(socketId);
      session.dispose();
    });

    server.addEventListener("error", () => {
      this.pcBridge.detach(socketId);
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

const PUBLIC_ASSET_PATHS = new Set(["/manifest.json", "/icon.svg"]);
const PROTECTED_ASSET_PATHS = new Set([
  "/",
  "/index.html",
  "/kiki-face.js",
  "/kiki-app.js",
  "/voice",
  "/voice.html",
]);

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
      const guard: PinGuard = {
        retryAfter: (client) => stub.pinRetryAfter(client),
        recordFailure: (client, guess) => stub.pinFailed(client, guess),
        recordSuccess: (client) => stub.pinSucceeded(client),
      };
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
        const check = await authorizeRequest(request, expectedPin, guard, client);
        if (!check.ok) {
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
      if (PROTECTED_ASSET_PATHS.has(path)) {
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
