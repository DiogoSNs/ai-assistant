import {
  DEFAULT_KIKI_VOICE,
  sanitizeTextForSpeech,
  type TTSProvider,
  type TTSResult,
  type TTSSynthesizeOptions,
} from "./types.js";

export interface GeminiTtsProviderOptions {
  apiKey: string;
  /** Lista ordenada de modelos Gemini TTS (fallback automático se algum der 429 RPM). */
  models?: string[];
}

/**
 * Pool de modelos Gemini TTS validados com as mesmas vozes (ex.: Leda).
 * Como cada modelo tem seu próprio limite de requisições/minuto no free tier,
 * fazer fallback automático entre eles triplica a capacidade em conversas rápidas
 * mantendo EXATAMENTE a mesma voz da Kiki.
 */
const DEFAULT_GEMINI_TTS_MODELS = [
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
  "gemini-3.1-flash-tts-preview",
];

/**
 * Envolve PCM linear 16-bit mono em um cabeçalho WAV RIFF (44 bytes) caso o modelo
 * devolva `audio/L16` bruto (como o gemini-3.1-flash-tts-preview) em vez de `audio/wav`.
 */
function wrapPcmAsWav(pcm: Uint8Array, sampleRate: number = 24_000): Uint8Array {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate = sampleRate * channels * bytesPerSample
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeStr(36, "data");
  view.setUint32(40, pcm.byteLength, true);

  const wav = new Uint8Array(44 + pcm.byteLength);
  wav.set(new Uint8Array(header), 0);
  wav.set(pcm, 44);
  return wav;
}

/**
 * Provedor de síntese de voz (TTS) usando a API oficial Gemini TTS via `fetch` nativo,
 * com fallback automático entre modelos compatíveis para evitar limites de RPM.
 */
export class GeminiTtsProvider implements TTSProvider {
  public readonly name = "gemini-tts";
  private readonly apiKey: string;
  private readonly models: string[];

  constructor(options: GeminiTtsProviderOptions) {
    this.apiKey = options.apiKey;
    this.models =
      options.models && options.models.length > 0
        ? options.models
        : DEFAULT_GEMINI_TTS_MODELS;
  }

  public async synthesize(
    text: string,
    options: TTSSynthesizeOptions,
    signal: AbortSignal,
  ): Promise<TTSResult> {
    const startedAt = Date.now();
    const voice = options.voice || DEFAULT_KIKI_VOICE;
    const cleanText = sanitizeTextForSpeech(text) || text.trim();
    const errors: string[] = [];

    for (const model of this.models) {
      if (signal.aborted) {
        const abortErr = new Error("Síntese TTS cancelada.");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              // Envia apenas o texto puro higienizado para o modelo nunca ler instruções ou emojis em voz alta
              parts: [{ text: cleanText }],
            },
          ],
          generationConfig: {
            temperature: 0.3,
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: voice,
                },
              },
            },
          },
        }),
        signal,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "");
        errors.push(`[${model}] HTTP ${response.status}: ${errorText.slice(0, 140)}`);
        continue;
      }

      const data = (await response.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              inlineData?: { mimeType?: string; data?: string };
            }>;
          };
        }>;
      };

      const inline = data.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!inline?.data) {
        errors.push(`[${model}] resposta sem áudio`);
        continue;
      }

      const rawBytes = Uint8Array.from(Buffer.from(inline.data, "base64"));
      const returnedMime = inline.mimeType ?? "audio/wav";

      if (returnedMime.toLowerCase().startsWith("audio/l16")) {
        const rateMatch = returnedMime.match(/rate=(\d+)/i);
        const sampleRate = rateMatch ? Number(rateMatch[1]) : 24_000;
        return {
          audio: wrapPcmAsWav(rawBytes, sampleRate),
          mimeType: "audio/wav",
          voice,
          provider: `${this.name}/${model}`,
          latencyMs: Date.now() - startedAt,
        };
      }

      return {
        audio: rawBytes,
        mimeType: returnedMime,
        voice,
        provider: `${this.name}/${model}`,
        latencyMs: Date.now() - startedAt,
      };
    }

    throw new Error(`Gemini TTS falhou em todos os modelos: ${errors.join(" | ")}`);
  }
}
