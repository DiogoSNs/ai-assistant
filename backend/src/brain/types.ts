import { z } from "zod";
import {
  AssistantMoodSchema,
  PersonaModeSchema,
  type AssistantMood,
} from "../protocol/messages.js";
import type { LLMToolCall, LLMToolSpec } from "../tools/types.js";

// ============================================================================
// Tipos do Cérebro (LLM Provider, Mensagens de Chat, Tool Calling e JSON)
// ============================================================================

/** Mensagem de conversa enviada aos provedores de LLM (incluindo turnos de ferramentas). */
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: LLMToolCall[] }
  | { role: "tool"; toolCallId: string; toolName: string; content: string };

/**
 * Formato estruturado esperado de toda resposta final da LLM.
 * Validar com Zod garante que a Kiki nunca quebre o contrato de humores/modos.
 */
export const BrainReplySchema = z.object({
  text: z.string().trim().min(1),
  mood: AssistantMoodSchema.catch("neutral"),
  mode: PersonaModeSchema.optional(),
});
export type BrainReply = z.infer<typeof BrainReplySchema>;

/** Retorno de uma chamada à LLM: ou resposta final, ou pedido de ferramentas. */
export type LLMProviderOutput =
  | { kind: "reply"; reply: BrainReply }
  | { kind: "tool_calls"; toolCalls: LLMToolCall[]; assistantText?: string };

/** Resultado completo retornado pelo LLMRouter (útil para logs e latência). */
export interface LLMGenerationResult {
  output: LLMProviderOutput;
  provider: string;
  model: string;
  latencyMs: number;
}

/**
 * Interface comum (padrão Adapter/Strategy) para qualquer provedor de IA.
 * Suporta tanto respostas diretas quanto Tool Calling nativo.
 */
export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  generate(
    messages: ChatMessage[],
    signal: AbortSignal,
    tools?: LLMToolSpec[],
  ): Promise<LLMProviderOutput>;
}

/**
 * Faz o parse seguro de uma string JSON vinda da LLM (inclusive se vier
 * envolvida em blocos ```json ... ``` ou texto ao redor) e valida com Zod.
 */
export function parseBrainReplyJson(
  rawText: string,
  fallbackMood: AssistantMood = "neutral",
): BrainReply {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  // Tenta JSON direto ou extrai o primeiro objeto JSON balanceado do texto
  const candidates = [cleaned];
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const validated = BrainReplySchema.safeParse(parsed);
      if (validated.success) {
        return validated.data;
      }
    } catch {
      // Tenta próximo candidato
    }
  }

  return {
    text: cleaned || "Desculpa, me perdi por um segundo. Pode repetir?",
    mood: fallbackMood,
  };
}

/** Erro HTTP de um provedor de IA, com o tempo de espera quando a cota acabou (429). */
export class ProviderHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }

  /** Lê o corpo de uma resposta com erro. A Groq informa a espera no cabeçalho; a Gemini, no texto. */
  public static async from(
    label: string,
    response: Response,
  ): Promise<ProviderHttpError> {
    const body = await response.text().catch(() => "");
    const seconds =
      Number(response.headers.get("retry-after")) ||
      Number(/"retryDelay":\s*"([\d.]+)s"/.exec(body)?.[1]);
    return new ProviderHttpError(
      `${label} erro ${response.status}: ${body.slice(0, 300)}`,
      response.status,
      seconds > 0 ? seconds * 1000 : undefined,
    );
  }
}
