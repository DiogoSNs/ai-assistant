import { ProviderHttpError } from "../brain/types.js";
import type { STTProvider, STTResult } from "./types.js";

export interface GeminiSttProviderOptions {
  apiKey: string;
  model?: string;
}

/** O mais rápido dos gratuitos para transcrever. */
const DEFAULT_MODEL = "gemini-3.1-flash-lite";

const INSTRUCTION =
  "Você é um transcritor de áudio em português do Brasil. Primeiro decida se alguém fala no áudio. Silêncio, chiado, ruído e música não são fala. Se alguém fala, escreva exatamente o que foi dito, sem responder nem completar. Se ninguém fala, deixe o texto vazio.";
/** Decidir antes se há fala: sem isso o modelo inventa uma frase quando o áudio é só silêncio. */
const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: { alguemFala: { type: "BOOLEAN" }, texto: { type: "STRING" } },
  required: ["alguemFala", "texto"],
  propertyOrdering: ["alguemFala", "texto"],
};

function readTranscript(raw: string): string {
  try {
    const reply = JSON.parse(raw) as { alguemFala?: boolean; texto?: string };
    return reply.alguemFala ? (reply.texto ?? "").trim() : "";
  } catch {
    return "";
  }
}

/** Transcrição de reserva pelo Gemini, para quando a cota diária da Groq acabar. */
export class GeminiSttProvider implements STTProvider {
  public readonly name = "gemini-stt";
  private readonly apiKey: string;
  private readonly model: string;

  constructor(options: GeminiSttProviderOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_MODEL;
  }

  public async transcribe(
    audio: Uint8Array,
    mimeType: string,
    signal: AbortSignal,
  ): Promise<STTResult> {
    const startedAt = Date.now();
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: INSTRUCTION }] },
          contents: [
            {
              role: "user",
              parts: [
                {
                  inlineData: {
                    mimeType: mimeType.split(";")[0]?.trim() || "audio/webm",
                    data: Buffer.from(audio).toString("base64"),
                  },
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0,
            maxOutputTokens: 1000,
            responseMimeType: "application/json",
            responseSchema: RESPONSE_SCHEMA,
          },
        }),
        signal,
      },
    );
    if (!response.ok) throw await ProviderHttpError.from("Gemini STT", response);

    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const parts = data.candidates?.[0]?.content?.parts ?? [];
    return {
      text: readTranscript(parts.map((part) => part.text ?? "").join("")),
      provider: this.name,
      latencyMs: Date.now() - startedAt,
    };
  }
}
