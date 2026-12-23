import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LLMRouter } from "../brain/llmRouter.js";
import {
  DEFAULT_USER_PROFILE,
  UserProfileSchema,
  type UserProfile,
} from "../brain/memory.js";
import { GeminiProvider } from "../brain/providers/geminiProvider.js";
import { GroqProvider } from "../brain/providers/groqProvider.js";
import { MockLLMProvider } from "../brain/providers/mockProvider.js";
import type { LLMProvider } from "../brain/types.js";
import { GoogleAuthManager } from "../integrations/googleAuth.js";
import {
  WindowsPcControlProvider,
  type PcControlProvider,
} from "../integrations/pcControl.js";
import {
  FileVirtualHomeStore,
  HomeAssistantProvider,
  VirtualHomeProvider,
  WebhookBridgeSmartHomeProvider,
  type SmartHomeProvider,
} from "../integrations/smartHome.js";
import { SpotifyAuthManager } from "../integrations/spotifyAuth.js";
import { dateTimeTool } from "../tools/dateTimeTool.js";
import { createGoogleCalendarTools } from "../tools/google/calendarTools.js";
import { createGmailReadTool } from "../tools/google/gmailTools.js";
import { createGoogleTasksTools } from "../tools/google/tasksTools.js";
import { createLongTermMemoryTools } from "../tools/memoryTools.js";
import { createPcControlTool } from "../tools/pcTools.js";
import { ToolRegistry } from "../tools/registry.js";
import { createSelfConfigTools } from "../tools/selfConfigTools.js";
import { createSmartHomeTools } from "../tools/smartHomeTools.js";
import { createSpotifyTools } from "../tools/spotify/spotifyTools.js";
import { timerTool } from "../tools/timerTool.js";
import { assistantVolumeTool } from "../tools/volumeTool.js";
import { weatherTool } from "../tools/weatherTool.js";
import { createWebSearchTool } from "../tools/webSearchTool.js";
import { GeminiTtsProvider } from "../voice/geminiTtsProvider.js";
import {
  FileTtsUsageStore,
  GoogleCloudTtsProvider,
} from "../voice/googleCloudTtsProvider.js";
import { GroqSttProvider } from "../voice/groqSttProvider.js";
import {
  DEFAULT_KIKI_VOICE,
  type STTProvider,
  type TTSProvider,
} from "../voice/types.js";

/**
 * Carrega o arquivo .env local usando a API nativa do Node.js 22
 * (sem precisar instalar bibliotecas extras como dotenv).
 */
export function loadLocalEnv(
  envPath: string = resolve(process.cwd(), ".env"),
): void {
  try {
    process.loadEnvFile(envPath);
  } catch {
    // Arquivo .env é opcional (pode rodar só com variáveis do sistema ou em modo mock)
  }
}

/** Lê um número positivo do ambiente; vazio ou inválido vira `undefined` (usa o padrão seguro). */
export function readPositiveNumber(
  value: string | undefined,
  name: string,
): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  console.warn(`[config] ${name}="${value}" não é um número válido; usando o padrão.`);
  return undefined;
}

/**
 * Carrega o perfil fixo do usuário a partir de `data/profile.json`.
 * Caso o arquivo não exista ou falhe na validação, retorna o perfil padrão seguro.
 */
export function loadUserProfile(
  profilePath: string = resolve(process.cwd(), "data", "profile.json"),
): UserProfile {
  try {
    const raw = readFileSync(profilePath, "utf-8");
    const parsed = UserProfileSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      return parsed.data;
    }
    console.warn("[config] profile.json inválido; usando perfil padrão.");
  } catch {
    console.warn("[config] profile.json não encontrado; usando perfil padrão.");
  }
  return DEFAULT_USER_PROFILE;
}

/**
 * Monta o LLMRouter respeitando a ordem escolhida em `LLM_PRIMARY_PROVIDER`
 * (padrão: Groq primeiro pela velocidade, Gemini como fallback automático).
 *
 * Se nenhuma chave estiver preenchida no `.env`, usa `MockLLMProvider` para
 * permitir testar toda a estrutura sem travar o servidor.
 */
export function createRouterFromEnv(env: NodeJS.ProcessEnv = process.env): {
  router: LLMRouter;
  activeProviders: string[];
} {
  const timeoutMs =
    readPositiveNumber(env.LLM_TIMEOUT_MS, "LLM_TIMEOUT_MS") ?? 10_000;
  const primary = (env.LLM_PRIMARY_PROVIDER ?? "groq").toLowerCase();

  const groqKey = env.GROQ_API_KEY?.trim();
  const geminiKey = env.GEMINI_API_KEY?.trim();

  const groq: LLMProvider | null = groqKey
    ? new GroqProvider({
        apiKey: groqKey,
        model: env.GROQ_MODEL?.trim() || undefined,
      })
    : null;

  const gemini: LLMProvider | null = geminiKey
    ? new GeminiProvider({
        apiKey: geminiKey,
        model: env.GEMINI_MODEL?.trim() || undefined,
      })
    : null;

  const ordered: LLMProvider[] =
    primary === "gemini"
      ? [gemini, groq].filter((p): p is LLMProvider => p !== null)
      : [groq, gemini].filter((p): p is LLMProvider => p !== null);

  if (ordered.length === 0) {
    console.warn(
      "[brain] Nenhuma chave GROQ_API_KEY ou GEMINI_API_KEY configurada no .env — rodando em modo MOCK offline.",
    );
    ordered.push(new MockLLMProvider());
  }

  return {
    router: new LLMRouter({ providers: ordered, timeoutMs }),
    activeProviders: ordered.map((p) => `${p.name}(${p.model})`),
  };
}

/**
 * Instancia os provedores de voz (STT e TTS) a partir do ambiente.
 * - STT: Groq Whisper (`whisper-large-v3-turbo`) quando GROQ_API_KEY estiver presente.
 * - TTS: prioriza Google Cloud TTS (Chirp 3: HD — 1M chars/mês grátis) quando
 *   GOOGLE_CLOUD_TTS_API_KEY estiver configurada; caso contrário usa Gemini TTS.
 */
export function createVoiceProvidersFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): {
  stt?: STTProvider;
  tts?: TTSProvider;
  defaultVoice: string;
} {
  const groqKey = env.GROQ_API_KEY?.trim();
  const cloudTtsKey = env.GOOGLE_CLOUD_TTS_API_KEY?.trim();
  const geminiKey = env.GEMINI_API_KEY?.trim();

  const stt = groqKey
    ? new GroqSttProvider({
        apiKey: groqKey,
        model: env.GROQ_STT_MODEL?.trim() || undefined,
      })
    : undefined;

  let tts: TTSProvider | undefined;
  if (cloudTtsKey) {
    tts = new GoogleCloudTtsProvider({
      apiKey: cloudTtsKey,
      maxMonthlyChars: readPositiveNumber(
        env.TTS_MAX_MONTHLY_CHARS,
        "TTS_MAX_MONTHLY_CHARS",
      ),
      usageStore: new FileTtsUsageStore(),
    });
  } else if (geminiKey) {
    tts = new GeminiTtsProvider({
      apiKey: geminiKey,
      models: env.GEMINI_TTS_MODEL?.trim()
        ? [
            env.GEMINI_TTS_MODEL.trim(),
            "gemini-3.8-flash-tts",
            "gemini-3.1-flash-tts-preview",
          ].filter((v, i, arr) => arr.indexOf(v) === i)
        : undefined,
    });
  }

  const defaultVoice = env.KIKI_VOICE?.trim() || DEFAULT_KIKI_VOICE;

  return { stt, tts, defaultVoice };
}

/** Cria o gerenciador OAuth 2.0 multi-contas do Google a partir do `.env`. */
export function createGoogleAuthFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GoogleAuthManager {
  return new GoogleAuthManager({
    clientId: env.GOOGLE_OAUTH_CLIENT_ID,
    clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
    redirectUri: env.GOOGLE_OAUTH_REDIRECT_URI,
  });
}

/** Cria o gerenciador OAuth 2.0 do Spotify a partir do `.env`. */
export function createSpotifyAuthFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SpotifyAuthManager {
  return new SpotifyAuthManager({
    clientId: env.SPOTIFY_CLIENT_ID,
    clientSecret: env.SPOTIFY_CLIENT_SECRET,
    redirectUri: env.SPOTIFY_REDIRECT_URI,
  });
}

/** Cria o provedor de Casa Inteligente: Home Assistant real se configurado, ou Simulador Virtual (com ponte webhook opcional pro Android antigo). */
export function createSmartHomeFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SmartHomeProvider {
  const haUrl = env.HA_URL?.trim();
  const haToken = env.HA_TOKEN?.trim();
  const base: SmartHomeProvider =
    haUrl && haToken
      ? new HomeAssistantProvider({ baseUrl: haUrl, token: haToken })
      : new VirtualHomeProvider(new FileVirtualHomeStore());

  const bridgeWebhook = env.ANDROID_BRIDGE_WEBHOOK_URL?.trim();
  return bridgeWebhook
    ? new WebhookBridgeSmartHomeProvider(base, { webhookUrl: bridgeWebhook })
    : base;
}

/** Cria o provedor de controle local do PC Windows (opt-in por padrão no Windows). */
export function createPcControlFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): PcControlProvider {
  const enabled =
    (env.ENABLE_WINDOWS_PC_CONTROL ?? "true").trim().toLowerCase() !== "false";
  return new WindowsPcControlProvider(enabled);
}

/**
 * Monta o catálogo de ferramentas da Kiki (Etapa 3 + Etapa 4 Casa Inteligente & PC).
 * - 3A: Data/Hora, Clima (Open-Meteo), Busca Web (Tavily -> Gemini), Timer e Volume da Kiki
 * - 3B: Google Agenda (ler/criar), Gmail (somente leitura) e Google Tasks (ler/criar)
 * - 3C: Spotify Premium (4 ferramentas completas) + Memória Longa (3 ferramentas)
 * - 4: Casa Inteligente (Home Assistant / Simulador + Cenas + Confirmação) + Controle Windows
 */
export function createToolsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  googleAuth?: GoogleAuthManager,
  spotifyAuth?: SpotifyAuthManager,
  smartHome?: SmartHomeProvider,
  pcControl?: PcControlProvider,
): {
  tools: ToolRegistry;
  activeTools: string[];
} {
  const tools = new ToolRegistry();
  tools.register(dateTimeTool);
  tools.register(weatherTool);
  tools.register(
    createWebSearchTool({
      tavilyApiKey: env.TAVILY_API_KEY,
      geminiApiKey: env.GEMINI_API_KEY,
      geminiModel: env.GEMINI_MODEL,
    }),
  );
  tools.register(timerTool);
  tools.register(assistantVolumeTool);

  // Memória de longo prazo local ("Kiki, lembra que...")
  for (const memTool of createLongTermMemoryTools()) {
    tools.register(memTool);
  }

  if (googleAuth) {
    const [listEvents, createEvent] = createGoogleCalendarTools(googleAuth);
    const gmailRead = createGmailReadTool(googleAuth);
    const [listTasks, createTask] = createGoogleTasksTools(googleAuth);
    tools.register(listEvents);
    tools.register(createEvent);
    tools.register(gmailRead);
    tools.register(listTasks);
    tools.register(createTask);
  }

  if (spotifyAuth) {
    for (const spTool of createSpotifyTools(spotifyAuth)) {
      tools.register(spTool);
    }
  }

  if (smartHome) {
    for (const shTool of createSmartHomeTools(smartHome)) {
      tools.register(shTool);
    }
  }

  if (pcControl) {
    tools.register(createPcControlTool(pcControl));
  }

  // Auto-conhecimento dinâmico e autoconfiguração da Kiki por voz
  for (const selfTool of createSelfConfigTools({
    hasTavilySearch: Boolean(env.TAVILY_API_KEY?.trim()),
    hasGeminiSearch: Boolean(env.GEMINI_API_KEY?.trim()),
    googleAuth,
    spotifyAuth,
    smartHome,
    pcControl,
  })) {
    tools.register(selfTool);
  }

  return {
    tools,
    activeTools: tools.getSpecs().map((t) => t.name),
  };
}
