import type { LLMToolCall, LLMToolSpec } from "../../tools/types.js";
import {
  ProviderHttpError,
  parseBrainReplyJson,
  type ChatMessage,
  type LLMProvider,
  type LLMProviderOutput,
} from "../types.js";

export interface GeminiProviderOptions {
  apiKey: string;
  model?: string;
}

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

/** Converte nosso histórico agnóstico para o formato `contents` do Gemini. */
function toGeminiContents(messages: ChatMessage[]): Array<Record<string, unknown>> {
  const contents: Array<Record<string, unknown>> = [];

  // Verifica se todas as toolCalls do histórico pertencem ao próprio Gemini (têm thoughtSignature)
  const hasForeignToolCall = messages.some(
    (m) =>
      m.role === "assistant" &&
      m.toolCalls?.some((tc) => !tc.thoughtSignature),
  );

  for (const msg of messages) {
    if (msg.role === "system") continue;

    if (msg.role === "user") {
      contents.push({ role: "user", parts: [{ text: msg.content }] });
      continue;
    }

    if (msg.role === "assistant") {
      if (hasForeignToolCall && msg.toolCalls && msg.toolCalls.length > 0) {
        // Fallback cross-provider (ex.: Groq chamou a tool, Gemini vai sintetizar a resposta)
        if (msg.content) {
          contents.push({ role: "model", parts: [{ text: msg.content }] });
        }
        continue;
      }

      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) parts.push({ text: msg.content });
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          parts.push({
            functionCall: { name: tc.name, args: tc.arguments },
            ...(tc.thoughtSignature
              ? { thoughtSignature: tc.thoughtSignature }
              : {}),
          });
        }
      }
      if (parts.length > 0) {
        contents.push({ role: "model", parts });
      }
      continue;
    }

    if (msg.role === "tool") {
      if (hasForeignToolCall) {
        contents.push({
          role: "user",
          parts: [
            {
              text: `[Resultado da ferramenta ${msg.toolName}]: ${msg.content}\nAgora responda ao usuário em JSON conforme as instruções.`,
            },
          ],
        });
        continue;
      }

      let responseObj: Record<string, unknown>;
      try {
        const parsed = JSON.parse(msg.content);
        responseObj =
          typeof parsed === "object" && parsed !== null
            ? (parsed as Record<string, unknown>)
            : { result: parsed };
      } catch {
        responseObj = { result: msg.content };
      }

      contents.push({
        role: "user",
        parts: [
          {
            functionResponse: {
              name: msg.toolName,
              response: responseObj,
            },
          },
        ],
      });
    }
  }

  return contents;
}

/**
 * Provedor de IA usando a Google Gemini API (AI Studio) via `fetch` nativo,
 * com suporte a Tool Calling (`functionDeclarations`) e compatibilidade com Workers.
 */
export class GeminiProvider implements LLMProvider {
  public readonly name = "gemini";
  public readonly model: string;
  private readonly apiKey: string;

  constructor(options: GeminiProviderOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_GEMINI_MODEL;
  }

  public async generate(
    messages: ChatMessage[],
    signal: AbortSignal,
    tools?: LLMToolSpec[],
  ): Promise<LLMProviderOutput> {
    const systemMessage = messages.find((m) => m.role === "system")?.content;
    const hasTools = Boolean(tools && tools.length > 0);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;

    const generationConfig: Record<string, unknown> = {
      temperature: 0.75,
      maxOutputTokens: 1200,
    };
    if (!hasTools) {
      generationConfig.responseMimeType = "application/json";
    }

    const body: Record<string, unknown> = {
      ...(systemMessage
        ? { systemInstruction: { parts: [{ text: systemMessage }] } }
        : {}),
      contents: toGeminiContents(messages),
      generationConfig,
    };

    if (hasTools && tools) {
      body.tools = [
        {
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
    }

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": this.apiKey,
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok) {
      throw await ProviderHttpError.from("Gemini API", response);
    }

    const data = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            thought?: boolean;
            thoughtSignature?: string;
            functionCall?: { name?: string; args?: Record<string, unknown> };
          }>;
        };
      }>;
    };

    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const fnCalls = parts.filter((p) => Boolean(p.functionCall?.name));

    if (fnCalls.length > 0) {
      const toolCalls: LLMToolCall[] = fnCalls.map((p, idx) => ({
        id: `gemini_call_${idx}`,
        name: p.functionCall!.name!,
        arguments: p.functionCall!.args ?? {},
        ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {}),
      }));
      return { kind: "tool_calls", toolCalls };
    }

    // Os pedaços são contínuos ("Já" + " tô"), e os de raciocínio não fazem parte da resposta
    const content = parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim();
    return {
      kind: "reply",
      reply: parseBrainReplyJson(content),
    };
  }
}
