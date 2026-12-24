import { formatWait } from "../brain/llmRouter.js";
import { ProviderHttpError } from "../brain/types.js";
import { GeminiSttProvider } from "./geminiSttProvider.js";
import { GroqSttProvider } from "./groqSttProvider.js";
import type { STTProvider, STTResult } from "./types.js";

/** Cada modelo da Groq tem a própria cota gratuita (100 falas por dia em dezembro de 2026). */
const GROQ_BACKUP_MODEL = "whisper-large-v3";
/** Uma transcrição leva cerca de 1 s; passou disso, vale mais tentar a próxima. */
const ATTEMPT_TIMEOUT_MS = 6_000;
const DEFAULT_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 60 * 60_000;

/** Nenhuma transcrição respondeu. `message` é para o usuário; `details` é para o registro. */
export class AllSttFailedError extends Error {
  constructor(
    public readonly details: string,
    retryInMs?: number,
  ) {
    super(
      retryInMs === undefined
        ? "Não consegui entender o áudio agora. Tenta de novo em alguns instantes."
        : `Acabou o limite gratuito para eu ouvir você. Tenta de novo em ${formatWait(retryInMs)}.`,
    );
    this.name = "AllSttFailedError";
  }
}

/** Tenta as transcrições em ordem e pula, até a cota voltar, quem avisou que ela acabou. */
export class FallbackSttProvider implements STTProvider {
  public readonly name: string;
  private readonly cooldownUntil = new Map<STTProvider, number>();

  constructor(private readonly providers: STTProvider[]) {
    this.name = [...new Set(providers.map((p) => p.name))].join(" -> ");
  }

  public async transcribe(
    audio: Uint8Array,
    mimeType: string,
    signal: AbortSignal,
  ): Promise<STTResult> {
    const waitOf = (p: STTProvider) => (this.cooldownUntil.get(p) ?? 0) - Date.now();
    const ready = this.providers.filter((p) => waitOf(p) <= 0);
    const errors: string[] = [];

    // Sem nenhum liberado, tenta todos: a cota pode ter voltado antes do previsto
    for (const provider of ready.length > 0 ? ready : this.providers) {
      try {
        const result = await provider.transcribe(
          audio,
          mimeType,
          AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]),
        );
        this.cooldownUntil.delete(provider);
        return result;
      } catch (err) {
        if (signal.aborted) throw err;
        errors.push(`[${provider.name}] ${err instanceof Error ? err.message : String(err)}`);
        if (err instanceof ProviderHttpError && err.status === 429) {
          const wait = Math.min(err.retryAfterMs ?? DEFAULT_COOLDOWN_MS, MAX_COOLDOWN_MS);
          this.cooldownUntil.set(provider, Date.now() + wait);
        }
      }
    }

    const waits = this.providers.map(waitOf);
    throw new AllSttFailedError(
      errors.join(" | "),
      waits.every((ms) => ms > 0) ? Math.min(...waits) : undefined,
    );
  }
}

/** Mesma ordem no PC e na nuvem: Groq, o modelo de reserva dela e, por fim, o Gemini. */
export function createSttProvider(options: {
  groqApiKey?: string;
  groqModel?: string;
  geminiApiKey?: string;
}): STTProvider | undefined {
  const groqKey = options.groqApiKey?.trim();
  const geminiKey = options.geminiApiKey?.trim();
  const groqModel = options.groqModel?.trim() || undefined;

  const providers: STTProvider[] = [];
  if (groqKey) {
    providers.push(new GroqSttProvider({ apiKey: groqKey, model: groqModel }));
    if (groqModel !== GROQ_BACKUP_MODEL) {
      providers.push(new GroqSttProvider({ apiKey: groqKey, model: GROQ_BACKUP_MODEL }));
    }
  }
  if (geminiKey) providers.push(new GeminiSttProvider({ apiKey: geminiKey }));
  return providers.length > 0 ? new FallbackSttProvider(providers) : undefined;
}
