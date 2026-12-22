import {
  parseBrainReplyJson,
  type BrainReply,
  type ChatMessage,
  type LLMProvider,
} from "../types.js";

export interface GroqProviderOptions {
  apiKey: string;
  model?: string;
}

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

/**
 * Provedor de IA usando a Groq Cloud API via `fetch` nativo (padrão OpenAI).
 *
 * Usar `fetch` puro evita dependências presas ao Node.js e garante
 * compatibilidade direta quando migrarmos para Cloudflare Workers na Etapa 6.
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
  ): Promise<BrainReply> {
    const response = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        messages,
        temperature: 0.7,
        max_tokens: 800,
        response_format: { type: "json_object" },
      }),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Groq API erro ${response.status}: ${errorText.slice(0, 200)}`,
      );
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? "";
    return parseBrainReplyJson(content);
  }
}
