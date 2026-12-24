import type { LLMToolCall, LLMToolSpec } from "../../tools/types.js";
import {
  ProviderHttpError,
  parseBrainReplyJson,
  type ChatMessage,
  type LLMProvider,
  type LLMProviderOutput,
} from "../types.js";

export interface GroqProviderOptions {
  apiKey: string;
  model?: string;
}

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

/** Converte nosso histórico agnóstico para o formato OpenAI/Groq. */
function toGroqMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map((msg) => {
    if (msg.role === "tool") {
      return {
        role: "tool",
        tool_call_id: msg.toolCallId,
        content: msg.content,
      };
    }

    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: msg.content || null,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        })),
      };
    }

    return { role: msg.role, content: msg.content };
  });
}

/**
 * Provedor de IA usando a Groq Cloud API via `fetch` nativo (padrão OpenAI),
 * com suporte completo a Tool Calling nativo e 100% compatível com Cloudflare Workers.
 */
export class GroqProvider implements LLMProvider {
  public readonly name = "groq";
  public readonly model: string;
  private readonly apiKey: string;

  constructor(options: GroqProviderOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_GROQ_MODEL;
  }

  public async generate(
    messages: ChatMessage[],
    signal: AbortSignal,
    tools?: LLMToolSpec[],
  ): Promise<LLMProviderOutput> {
    const hasTools = Boolean(tools && tools.length > 0);
    const isReasoningModel = /gpt-oss|deepseek-r1|qwen.*qwq/i.test(this.model);

    const buildPayload = (strictJson: boolean, includeTools: boolean): Record<string, unknown> => {
      const payload: Record<string, unknown> = {
        model: this.model,
        messages: toGroqMessages(messages),
        temperature: 0.75,
        max_tokens: 1400,
      };
      if (isReasoningModel) {
        // Evita que modelos de raciocínio (gpt-oss-120b) estourem max_tokens pensando
        // e devolvam HTTP 400 json_validate_failed com content vazio!
        payload.reasoning_effort = "low";
      }
      if (includeTools && hasTools && tools) {
        payload.tools = tools.map((t) => ({
          type: "function",
          function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          },
        }));
        payload.tool_choice = "auto";
      } else if (strictJson) {
        payload.response_format = { type: "json_object" };
      }
      return payload;
    };

    const callGroq = async (payload: Record<string, unknown>) =>
      fetch(GROQ_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal,
      });

    let response = await callGroq(buildPayload(!hasTools, hasTools));

    // O modelo às vezes escreve o JSON ou a chamada de ferramenta com defeito, e a Groq devolve 400.
    // Com ferramentas, repete com elas: sem elas a IA diria que fez algo que não fez.
    // Sem ferramentas, repete sem o formato rígido: parseBrainReplyJson() extrai o JSON com segurança.
    if (response.status === 400) {
      const firstErr = await response.text().catch(() => "");
      if (
        firstErr.includes("json_validate_failed") ||
        firstErr.includes("tool_use_failed")
      ) {
        response = await callGroq(buildPayload(false, hasTools));
      } else {
        throw new ProviderHttpError(`Groq API erro 400: ${firstErr.slice(0, 300)}`, 400);
      }
    }

    if (!response.ok) {
      throw await ProviderHttpError.from("Groq API", response);
    }

    const data = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };

    const msg = data.choices?.[0]?.message;

    if (msg?.tool_calls && msg.tool_calls.length > 0) {
      const toolCalls: LLMToolCall[] = msg.tool_calls
        .filter((tc) => Boolean(tc.function?.name))
        .map((tc, idx) => {
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = tc.function?.arguments
              ? (JSON.parse(tc.function.arguments) as Record<string, unknown>)
              : {};
          } catch {
            parsedArgs = {};
          }
          return {
            id: tc.id ?? `call_${idx}`,
            name: tc.function!.name!,
            arguments: parsedArgs,
          };
        });

      if (toolCalls.length > 0) {
        return {
          kind: "tool_calls",
          toolCalls,
          assistantText: msg.content ?? undefined,
        };
      }
    }

    const content = msg?.content ?? "";
    return {
      kind: "reply",
      reply: parseBrainReplyJson(content),
    };
  }
}
