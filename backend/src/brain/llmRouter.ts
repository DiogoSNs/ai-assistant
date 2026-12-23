import type { LLMToolSpec } from "../tools/types.js";
import type {
  ChatMessage,
  LLMGenerationResult,
  LLMProvider,
} from "./types.js";

export interface LLMRouterOptions {
  /** Lista ordenada de provedores (ex.: [Groq, Gemini]). O primeiro é o principal. */
  providers: LLMProvider[];
  /** Timeout rígido por tentativa em ms (evita travamentos de minutos em filas lentas). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Roteador de LLMs com Timeout curto e Fallback automático (Chain of Responsibility).
 *
 * Se o provedor principal estourar o tempo limite (ex.: 10s), retornar 429 (cota)
 * ou falhar na rede, o roteador tenta imediatamente o próximo provedor configurado.
 */
export class LLMRouter {
  private readonly providers: LLMProvider[];
  private readonly timeoutMs: number;

  constructor(options: LLMRouterOptions) {
    if (options.providers.length === 0) {
      throw new Error("LLMRouter precisa de pelo menos um provedor configurado.");
    }
    this.providers = options.providers;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  public async generate(
    messages: ChatMessage[],
    tools?: LLMToolSpec[],
    externalSignal?: AbortSignal,
  ): Promise<LLMGenerationResult> {
    const errors: string[] = [];

    for (const provider of this.providers) {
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
      } finally {
        clearTimeout(timer);
      }
    }

    throw new Error(
      `Todos os provedores de IA falharam: ${errors.join(" | ")}`,
    );
  }
}
