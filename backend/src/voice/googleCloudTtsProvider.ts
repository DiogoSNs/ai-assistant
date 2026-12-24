import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { PersonaMode } from "../protocol/messages.js";
import {
  DEFAULT_KIKI_VOICE,
  sanitizeTextForSpeech,
  type TTSProvider,
  type TTSResult,
  type TTSSynthesizeOptions,
} from "./types.js";

export interface TtsUsageRecord {
  monthKey: string;
  charsUsed: number;
}

/** Interface abstrata de persistência da cota mensal (arquivo local -> KV na Etapa 6). */
export interface TtsUsageStore {
  load(): TtsUsageRecord | null;
  save(record: TtsUsageRecord): void;
}

/** Persistência local em `backend/data/tts-usage.json` (protegido pelo .gitignore). */
export class FileTtsUsageStore implements TtsUsageStore {
  private readonly filePath: string;

  constructor(
    filePath: string = resolve(process.cwd(), "data", "tts-usage.json"),
  ) {
    this.filePath = filePath;
  }

  public load(): TtsUsageRecord | null {
    try {
      const raw = readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<TtsUsageRecord>;
      if (
        typeof parsed.monthKey === "string" &&
        typeof parsed.charsUsed === "number" &&
        Number.isFinite(parsed.charsUsed)
      ) {
        return { monthKey: parsed.monthKey, charsUsed: parsed.charsUsed };
      }
      return null;
    } catch {
      return null;
    }
  }

  public save(record: TtsUsageRecord): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(record, null, 2), "utf-8");
  }
}

export interface GoogleCloudTtsProviderOptions {
  apiKey: string;
  /** Código de idioma BCP-47 (padrão: pt-BR). */
  languageCode?: string;
  /**
   * Trava de segurança de caracteres por mês abaixo do free tier
   * oficial de 1.000.000 caracteres/mês do Chirp 3: HD (padrão: 450.000).
   */
  maxMonthlyChars?: number;
  /** Store opcional para persistir o contador mensal entre reinícios do servidor. */
  usageStore?: TtsUsageStore;
}

const CLOUD_TTS_URL = "https://texttospeech.googleapis.com/v1/text:synthesize";
/**
 * O PC (modo local) e a nuvem contam separados e usam a mesma conta do Google:
 * 450 mil em cada um garante que a soma nunca passe do 1 milhão gratuito.
 */
export const DEFAULT_MAX_MONTHLY_CHARS = 450_000;
/** Trava por frase individual para impedir que uma resposta longa anômala queime cota. */
const MAX_CHARS_PER_UTTERANCE = 1_200;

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
 * (ex.: "pt-BR-Chirp3-HD-Leda"). IDs completos só valem se forem Chirp 3: HD: outras
 * famílias de voz têm preço e cota gratuita diferentes, que a trava não cobre.
 */
export function resolveChirp3VoiceName(
  voice: string,
  languageCode: string = "pt-BR",
): string {
  const trimmed = voice.trim();
  if (!trimmed) return `${languageCode}-Chirp3-HD-${DEFAULT_KIKI_VOICE}`;
  if (trimmed.includes("-")) {
    return /^[a-z]{2,3}-[A-Z]{2}-Chirp3-HD-\w+$/.test(trimmed)
      ? trimmed
      : `${languageCode}-Chirp3-HD-${DEFAULT_KIKI_VOICE}`;
  }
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
  private readonly usageStore?: TtsUsageStore;
  private charsUsedInCurrentMonth = 0;
  private currentMonthKey = GoogleCloudTtsProvider.getMonthKey();

  constructor(options: GoogleCloudTtsProviderOptions) {
    this.apiKey = options.apiKey;
    this.languageCode = options.languageCode ?? "pt-BR";
    this.maxMonthlyChars = options.maxMonthlyChars ?? DEFAULT_MAX_MONTHLY_CHARS;
    this.usageStore = options.usageStore;

    // Restaura contador persistido do mês atual para sobreviver a reinícios
    const saved = this.usageStore?.load();
    if (saved && saved.monthKey === this.currentMonthKey) {
      this.charsUsedInCurrentMonth = Math.max(0, saved.charsUsed);
    }
  }

  /**
   * Usa o fuso de faturamento oficial do Google Cloud (America/Los_Angeles)
   * para o reset mensal ficar sincronizado com o relógio real de cobrança.
   */
  private static getMonthKey(): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      timeZone: "America/Los_Angeles",
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === "year")?.value ?? String(new Date().getUTCFullYear());
    const m = parts.find((p) => p.type === "month")?.value ?? String(new Date().getUTCMonth() + 1);
    return `${y}-${Number(m)}`;
  }

  /** Retorna quantos caracteres já foram sintetizados neste mês (persistido em disco). */
  public getCharsUsed(): number {
    this.resetIfNewMonth();
    return this.charsUsedInCurrentMonth;
  }

  /** Limite mensal configurado abaixo do free tier de 1M caracteres. */
  public getMaxMonthlyChars(): number {
    return this.maxMonthlyChars;
  }

  private resetIfNewMonth(): void {
    const key = GoogleCloudTtsProvider.getMonthKey();
    if (key !== this.currentMonthKey) {
      this.currentMonthKey = key;
      this.charsUsedInCurrentMonth = 0;
      this.usageStore?.save({ monthKey: key, charsUsed: 0 });
    }
  }

  public async synthesize(
    text: string,
    options: TTSSynthesizeOptions,
    signal: AbortSignal,
  ): Promise<TTSResult> {
    this.resetIfNewMonth();

    const cleanedText = sanitizeTextForSpeech(text);
    const baseText = cleanedText || text.trim();
    const safeText =
      baseText.length > MAX_CHARS_PER_UTTERANCE
        ? `${baseText.slice(0, MAX_CHARS_PER_UTTERANCE).trimEnd()}...`
        : baseText;

    // Mede em bytes UTF-8 (conservador: em pt-BR com acentos é >= text.length, alinhado ao billing do Google)
    const billableUnits = Buffer.byteLength(safeText, "utf8");

    // Trava rígida de segurança reservada ANTES do fetch (bloqueia corridas simultâneas)
    if (this.charsUsedInCurrentMonth + billableUnits > this.maxMonthlyChars) {
      throw new Error(
        `Trava de segurança atingida (${this.charsUsedInCurrentMonth}/${this.maxMonthlyChars} bytes no mês).`,
      );
    }

    this.charsUsedInCurrentMonth += billableUnits;
    this.usageStore?.save({
      monthKey: this.currentMonthKey,
      charsUsed: this.charsUsedInCurrentMonth,
    });

    const startedAt = Date.now();
    const voiceName = resolveChirp3VoiceName(
      options.voice || DEFAULT_KIKI_VOICE,
      this.languageCode,
    );
    const speakingRate = MODE_SPEAKING_RATE[options.mode];

    let response: Response;
    try {
      response = await fetch(CLOUD_TTS_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": this.apiKey,
        },
        body: JSON.stringify({
          input: { text: safeText },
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
    } catch (err) {
      // Falha local/rede antes de o Google faturar -> devolve a reserva
      this.charsUsedInCurrentMonth = Math.max(
        0,
        this.charsUsedInCurrentMonth - billableUnits,
      );
      this.usageStore?.save({
        monthKey: this.currentMonthKey,
        charsUsed: this.charsUsedInCurrentMonth,
      });
      throw err;
    }

    if (!response.ok) {
      this.charsUsedInCurrentMonth = Math.max(
        0,
        this.charsUsedInCurrentMonth - billableUnits,
      );
      this.usageStore?.save({
        monthKey: this.currentMonthKey,
        charsUsed: this.charsUsedInCurrentMonth,
      });
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Google Cloud TTS erro ${response.status}: ${errorText.slice(0, 200)}`,
      );
    }

    const data = (await response.json()) as { audioContent?: string };
    if (!data.audioContent) {
      throw new Error("Google Cloud TTS não retornou audioContent.");
    }

    return {
      audio: Uint8Array.from(Buffer.from(data.audioContent, "base64")),
      mimeType: "audio/mpeg",
      voice: options.voice || DEFAULT_KIKI_VOICE,
      provider: `${this.name}/${voiceName}`,
      latencyMs: Date.now() - startedAt,
    };
  }
}
