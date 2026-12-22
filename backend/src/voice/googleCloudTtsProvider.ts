import type { PersonaMode } from "../protocol/messages.js";
import {
  DEFAULT_KIKI_VOICE,
  type TTSProvider,
  type TTSResult,
  type TTSSynthesizeOptions,
} from "./types.js";

export interface GoogleCloudTtsProviderOptions {
  apiKey: string;
  /** Código de idioma BCP-47 (padrão: pt-BR). */
  languageCode?: string;
  /**
   * Trava de segurança de caracteres por execução/mês abaixo do free tier
   * oficial de 1.000.000 caracteres/mês do Chirp 3: HD (padrão: 850.000).
   */
  maxMonthlyChars?: number;
}

const CLOUD_TTS_URL = "https://texttospeech.googleapis.com/v1/text:synthesize";
const DEFAULT_MAX_MONTHLY_CHARS = 850_000;

/**
 * Velocidade de fala (`speakingRate`) adaptada aos 5 modos da Kiki.
 * Valores sutis preservam 100% do timbre natural da voz escolhida (Sulafat).
 */
export const MODE_SPEAKING_RATE: Record<PersonaMode, number> = {
  playful: 1.04,
  serious: 1.0,
  creative: 1.06,
  focus: 1.15,
  chill: 0.92,
};

/**
 * Converte nomes curtos (ex.: "Leda") para o ID completo Chirp 3: HD
 * (ex.: "pt-BR-Chirp3-HD-Leda"), aceitando também IDs já completos.
 */
export function resolveChirp3VoiceName(
  voice: string,
  languageCode: string = "pt-BR",
): string {
  const trimmed = voice.trim();
  if (!trimmed) return `${languageCode}-Chirp3-HD-${DEFAULT_KIKI_VOICE}`;
  if (trimmed.includes("-")) return trimmed;
  return `${languageCode}-Chirp3-HD-${trimmed}`;
}

/**
 * Provedor oficial de síntese de voz usando Google Cloud Text-to-Speech (Chirp 3: HD).
 *
 * Benefícios:
 * - 1.000.000 de caracteres/mês gratuitos no Free Tier oficial;
 * - Mesma voz "Leda" (`pt-BR-Chirp3-HD-Leda`) com timbre 100% estável;
 * - Devolve MP3 leve (~25 KB por frase), ideal para Web e futuro ESP32-S3;
 * - Usa `fetch` puro (zero dependências externas, 100% pronto para Cloudflare Workers).
 */
export class GoogleCloudTtsProvider implements TTSProvider {
  public readonly name = "google-cloud-tts";
  private readonly apiKey: string;
  private readonly languageCode: string;
  private readonly maxMonthlyChars: number;
  private charsUsedInCurrentMonth = 0;
  private currentMonthKey = GoogleCloudTtsProvider.getMonthKey();

  constructor(options: GoogleCloudTtsProviderOptions) {
    this.apiKey = options.apiKey;
    this.languageCode = options.languageCode ?? "pt-BR";
    this.maxMonthlyChars = options.maxMonthlyChars ?? DEFAULT_MAX_MONTHLY_CHARS;
  }

  private static getMonthKey(): string {
    const now = new Date();
    return `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}`;
  }

  /** Retorna quantos caracteres já foram sintetizados neste mês pelo processo atual. */
  public getCharsUsed(): number {
    this.resetIfNewMonth();
    return this.charsUsedInCurrentMonth;
  }

  private resetIfNewMonth(): void {
    const key = GoogleCloudTtsProvider.getMonthKey();
    if (key !== this.currentMonthKey) {
      this.currentMonthKey = key;
      this.charsUsedInCurrentMonth = 0;
    }
  }

  public async synthesize(
    text: string,
    options: TTSSynthesizeOptions,
    signal: AbortSignal,
  ): Promise<TTSResult> {
    this.resetIfNewMonth();

    // Trava rígida de segurança para nunca ultrapassar o free tier de 1M caracteres/mês
    if (this.charsUsedInCurrentMonth + text.length > this.maxMonthlyChars) {
      throw new Error(
        `Trava de segurança atingida (${this.charsUsedInCurrentMonth}/${this.maxMonthlyChars} caracteres no mês).`,
      );
    }

    const startedAt = Date.now();
    const voiceName = resolveChirp3VoiceName(
      options.voice || DEFAULT_KIKI_VOICE,
      this.languageCode,
    );
    const speakingRate = MODE_SPEAKING_RATE[options.mode];

    const response = await fetch(CLOUD_TTS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": this.apiKey,
      },
      body: JSON.stringify({
        input: { text },
        voice: {
          languageCode: this.languageCode,
          name: voiceName,
        },
        audioConfig: {
          audioEncoding: "MP3",
          speakingRate,
        },
      }),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Google Cloud TTS erro ${response.status}: ${errorText.slice(0, 200)}`,
      );
    }

    const data = (await response.json()) as { audioContent?: string };
    if (!data.audioContent) {
      throw new Error("Google Cloud TTS não retornou audioContent.");
    }

    this.charsUsedInCurrentMonth += text.length;

    return {
      audio: Uint8Array.from(Buffer.from(data.audioContent, "base64")),
      mimeType: "audio/mpeg",
      voice: options.voice || DEFAULT_KIKI_VOICE,
      provider: `${this.name}/${voiceName}`,
      latencyMs: Date.now() - startedAt,
    };
  }
}
