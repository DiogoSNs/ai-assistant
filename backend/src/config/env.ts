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

/**
 * Carrega o arquivo .env local usando a API nativa do Node.js 22
 * (sem precisar instalar bibliotecas extras como dotenv).
 */
export function loadLocalEnv(envPath: string = resolve(process.cwd(), ".env")): void {
  try {
    process.loadEnvFile(envPath);
  } catch {
    // Arquivo .env é opcional (pode rodar só com variáveis do sistema ou em modo mock)
  }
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
  const timeoutMs = Number(env.LLM_TIMEOUT_MS ?? 10_000);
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
