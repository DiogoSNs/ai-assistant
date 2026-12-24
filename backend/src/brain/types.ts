import { z } from "zod";
import {
  AssistantMoodSchema,
  PersonaModeSchema,
  type AssistantMood,
} from "../protocol/messages.js";
import type { LLMToolCall, LLMToolSpec } from "../tools/types.js";
import { cleanSpokenText, findLooseFields } from "./replyText.js";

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
  mode: PersonaModeSchema.optional().catch(undefined),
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

const LOST_REPLY = "Desculpa, me perdi por um segundo. Pode repetir?";

/** Os objetos `{...}` do texto, com as chaves casadas e sem contar as que estão entre aspas. */
function findJsonObjects(text: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let start = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === "\\") i++;
      else if (char === '"') inString = false;
    } else if (char === '"' && depth > 0) inString = true;
    else if (char === "{") {
      if (depth++ === 0) start = i;
    } else if (char === "}" && depth > 0 && --depth === 0) found.push(text.slice(start, i + 1));
  }
  return found;
}

/** O campo "text" de um JSON com defeito: cortado no meio, com aspas ou quebra de linha soltas. */
function readBrokenText(raw: string): string | undefined {
  const match =
    /"text"\s*:\s*"([\s\S]*?)(?:"\s*(?:,\s*(?:"(?:mood|mode)"|"?m?o{0,2}d?e?$)|\}|$)|$)/i.exec(raw);
  return match?.[1]
    ?.replace(/\\u([\da-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\[nrt]/g, " ")
    .replace(/\\(.)/g, "$1")
    .replace(/\\$/, "");
}

/**
 * Lê a resposta da LLM. Ela deveria ser só o JSON, mas às vezes vem em texto solto, cortada
 * ou com o humor escrito no fim da fala: o que sai daqui em `text` pode sempre ser falado.
 */
export function parseBrainReplyJson(
  rawText: string,
  fallbackMood: AssistantMood = "neutral",
): BrainReply {
  const raw = rawText.trim();
  const objects = findJsonObjects(raw);

  for (const candidate of [raw, ...objects]) {
    try {
      const validated = BrainReplySchema.safeParse(JSON.parse(candidate));
      if (validated.success) {
        return { ...validated.data, text: cleanSpokenText(validated.data.text) || LOST_REPLY };
      }
    } catch {
      // Tenta próximo candidato
    }
  }

  const broken = readBrokenText(raw);
  const loose = objects.reduce((text, object) => text.replace(object, " "), raw);
  const { mood = fallbackMood, mode } = findLooseFields(raw);
  return {
    text: cleanSpokenText(broken ?? loose) || LOST_REPLY,
    mood,
    ...(mode ? { mode } : {}),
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
