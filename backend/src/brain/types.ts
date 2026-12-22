import { z } from "zod";
import {
  AssistantMoodSchema,
  PersonaModeSchema,
  type AssistantMood,
  type PersonaMode,
} from "../protocol/messages.js";

// ============================================================================
// Tipos do Cérebro (LLM Provider, Mensagens de Chat e Saída Estruturada)
// ============================================================================

/** Mensagem genérica de conversa enviada aos provedores de LLM. */
export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Formato estruturado esperado de toda resposta da LLM.
 * Validar com Zod garante que a Kiki nunca quebre o contrato de humores/modos
 * mesmo se o modelo devolver algo fora do esperado.
 */
export const BrainReplySchema = z.object({
  text: z.string().trim().min(1),
  mood: AssistantMoodSchema.catch("neutral"),
  mode: PersonaModeSchema.optional(),
});
export type BrainReply = z.infer<typeof BrainReplySchema>;

/** Resultado completo retornado pelo LLMRouter (útil para logs e latência). */
export interface LLMGenerationResult {
  reply: BrainReply;
  provider: string;
  model: string;
  latencyMs: number;
}

/**
 * Interface comum (padrão Adapter/Strategy) para qualquer provedor de IA.
 * Permite plugar Groq, Gemini, Cloudflare Workers AI ou Mock sem mudar a sessão.
 */
export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  generate(
    messages: ChatMessage[],
    signal: AbortSignal,
  ): Promise<BrainReply>;
}

/**
 * Faz o parse seguro de uma string JSON vinda da LLM (inclusive se vier
 * envolvida em blocos ```json ... ```) e valida contra o BrainReplySchema.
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

  try {
    const parsed = JSON.parse(cleaned);
    const validated = BrainReplySchema.safeParse(parsed);
    if (validated.success) {
      return validated.data;
    }
  } catch {
    // Fallback seguro: se o modelo respondeu texto puro, ainda entregamos a fala
  }

  return {
    text: cleaned || "Desculpa, me perdi por um segundo. Pode repetir?",
    mood: fallbackMood,
  };
}
