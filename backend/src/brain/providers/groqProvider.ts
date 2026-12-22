import type { LLMToolCall, LLMToolSpec } from "../../tools/types.js";
import {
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

    const payload: Record<string, unknown> = {
      model: this.model,
      messages: toGroqMessages(messages),
      temperature: 0.7,
      max_tokens: 900,
    };

    if (hasTools && tools) {
      payload.tools = tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      payload.tool_choice = "auto";
    } else {
      // Sem ferramentas pendentes, força saída JSON estrita
      payload.response_format = { type: "json_object" };
    }

    const response = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Groq API erro ${response.status}: ${errorText.slice(0, 200)}`,
      );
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
