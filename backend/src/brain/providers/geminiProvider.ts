import {
  parseBrainReplyJson,
  type BrainReply,
  type ChatMessage,
  type LLMProvider,
} from "../types.js";

export interface GeminiProviderOptions {
  apiKey: string;
  model?: string;
}

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

/**
 * Provedor de IA usando a Google Gemini API (AI Studio) via `fetch` nativo.
 *
 * Configurado com `responseMimeType: "application/json"` para garantir saída
 * estruturada confiável ({ text, mood, mode }) e compatibilidade com Workers.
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
  ): Promise<BrainReply> {
    const systemMessage = messages.find((m) => m.role === "system")?.content;
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": this.apiKey,
      },
      body: JSON.stringify({
        ...(systemMessage
          ? { systemInstruction: { parts: [{ text: systemMessage }] } }
          : {}),
        contents,
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 600,
          responseMimeType: "application/json",
        },
      }),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Gemini API erro ${response.status}: ${errorText.slice(0, 200)}`,
      );
    }

    const data = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    const content = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    return parseBrainReplyJson(content);
  }
}
