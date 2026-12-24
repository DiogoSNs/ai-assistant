import type { AiProviderPreference } from "../protocol/messages.js";
import type { LLMToolSpec } from "../tools/types.js";
import {
  ProviderHttpError,
  type ChatMessage,
  type LLMGenerationResult,
  type LLMProvider,
} from "./types.js";

export interface LLMRouterOptions {
  /** Lista ordenada de provedores (ex.: [Groq, Gemini]). O primeiro é o principal. */
  providers: LLMProvider[];
  /** Timeout rígido por tentativa em ms (evita travamentos de minutos em filas lentas). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 800;
/** Depois disso não vale insistir: o usuário já esperou demais. */
const MAX_TOTAL_MS = 20_000;
const MAX_COOLDOWN_MS = 60 * 60_000;

/** Nenhuma IA respondeu. `message` é para o usuário; `details` é para o registro técnico. */
export class AllProvidersFailedError extends Error {
  constructor(
    public readonly details: string,
    retryInMs?: number,
  ) {
    super(
      retryInMs === undefined
        ? "Não consegui falar com a IA agora. Tenta de novo em alguns instantes."
        : `Atingi o limite gratuito das IAs. Tenta de novo em ${formatWait(retryInMs)}.`,
    );
    this.name = "AllProvidersFailedError";
  }
}

export function formatWait(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  return minutes <= 1 ? "1 minuto" : `uns ${minutes} minutos`;
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Roteador de LLMs com Timeout curto e Fallback automático (Chain of Responsibility).
 *
 * Se o provedor principal estourar o tempo limite (ex.: 10s), retornar 429 (cota)
 * ou falhar na rede, o roteador tenta imediatamente o próximo provedor configurado.
 */
export class LLMRouter {
  private readonly providers: LLMProvider[];
  private readonly timeoutMs: number;
  /** Provedor sem cota -> horário em que vale tentar de novo. */
  private readonly cooldownUntil = new Map<LLMProvider, number>();

  constructor(options: LLMRouterOptions) {
    if (options.providers.length === 0) {
      throw new Error("LLMRouter precisa de pelo menos um provedor configurado.");
    }
    this.providers = options.providers;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Lista os nomes dos provedores configurados neste roteador (ex.: ["groq", "gemini"]). */
  public getAvailableProviders(): string[] {
    return [...new Set(this.providers.map((p) => p.name))];
  }

  /**
   * Retorna os provedores na ordem de tentativa para o turno atual,
   * respeitando `preferredProvider` sem mutar o estado compartilhado do roteador.
   */
  public resolveOrder(preferredProvider?: AiProviderPreference): LLMProvider[] {
    if (!preferredProvider || preferredProvider === "auto") {
      return this.providers;
    }
    const preferred = this.providers.filter((p) => p.name === preferredProvider);
    if (preferred.length === 0) {
      return this.providers;
    }
    const rest = this.providers.filter((p) => p.name !== preferredProvider);
    return [...preferred, ...rest];
  }

  public async generate(
    messages: ChatMessage[],
    tools?: LLMToolSpec[],
    externalSignal?: AbortSignal,
    preferredProvider?: AiProviderPreference,
  ): Promise<LLMGenerationResult> {
    const errors: string[] = [];
    const order = this.resolveOrder(preferredProvider);
    const now = Date.now();
    const ready = order.filter((p) => (this.cooldownUntil.get(p) ?? 0) <= now);
    // Sem nenhum liberado, tenta todos mesmo assim: a cota pode ter voltado antes do previsto
    const queue = (ready.length > 0 ? ready : order).map((provider) => ({
      provider,
      isRetry: false,
    }));

    // A fila cresce com novas tentativas para quem falhou por instabilidade passageira
    for (const { provider, isRetry } of queue) {
      if (isRetry) {
        if (Date.now() - now > MAX_TOTAL_MS) break;
        await sleep(RETRY_DELAY_MS);
      }
      if (externalSignal?.aborted) {
        const abortErr = new Error("Chamada de IA cancelada.");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      const startedAt = Date.now();
      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), this.timeoutMs);
      const combinedSignal = externalSignal
        ? AbortSignal.any([timeoutController.signal, externalSignal])
        : timeoutController.signal;

      try {
        const output = await provider.generate(messages, combinedSignal, tools);
        this.cooldownUntil.delete(provider);
        return {
          output,
          provider: provider.name,
          model: provider.model,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        // Se foi cancelamento explícito do turno (barge-in/sleep), não tenta fallback
        if (externalSignal?.aborted) {
          const abortErr = new Error("Chamada de IA cancelada.");
          abortErr.name = "AbortError";
          throw abortErr;
        }

        const reason =
          err instanceof Error && err.name === "AbortError"
            ? `timeout após ${this.timeoutMs}ms`
            : err instanceof Error
              ? err.message
              : String(err);

        errors.push(`[${provider.name}/${provider.model}] ${reason}`);

        const status = err instanceof ProviderHttpError ? err.status : undefined;
        if (status === 429) {
          const wait = (err as ProviderHttpError).retryAfterMs ?? 60_000;
          this.cooldownUntil.set(provider, Date.now() + Math.min(wait, MAX_COOLDOWN_MS));
        } else if (!isRetry && (status === undefined || status >= 500)) {
          queue.push({ provider, isRetry: true });
        }
      } finally {
        clearTimeout(timer);
      }
    }

    const waits = order.map((p) => (this.cooldownUntil.get(p) ?? 0) - Date.now());
    throw new AllProvidersFailedError(
      errors.join(" | "),
      waits.every((ms) => ms > 0) ? Math.min(...waits) : undefined,
    );
  }
}
