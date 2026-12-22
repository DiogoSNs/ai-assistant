import type { STTProvider, STTResult } from "./types.js";

export interface GroqSttProviderOptions {
  apiKey: string;
  model?: string;
  language?: string;
}

const GROQ_STT_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const DEFAULT_STT_MODEL = "whisper-large-v3-turbo";

/** Mapeia MIME types comuns de gravação para a extensão esperada pelo Whisper. */
function extensionFromMime(mimeType: string): string {
  const clean = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  switch (clean) {
    case "audio/webm":
      return "webm";
    case "audio/ogg":
      return "ogg";
    case "audio/mp4":
    case "audio/m4a":
      return "m4a";
    case "audio/mpeg":
      return "mp3";
    case "audio/wav":
    case "audio/wave":
      return "wav";
    default:
      return "webm";
  }
}

/**
 * Provedor de transcrição (STT) via Groq Whisper usando Web Standards
 * (`fetch` + `FormData` + `Blob`), 100% compatível com Node.js e Cloudflare Workers.
 */
export class GroqSttProvider implements STTProvider {
  public readonly name = "groq-whisper";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly language: string;

  constructor(options: GroqSttProviderOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_STT_MODEL;
    this.language = options.language ?? "pt";
  }

  public async transcribe(
    audio: Uint8Array,
    mimeType: string,
    signal: AbortSignal,
  ): Promise<STTResult> {
    const startedAt = Date.now();
    const ext = extensionFromMime(mimeType);
    const cleanMime = mimeType.split(";")[0]?.trim() || "audio/webm";

    const form = new FormData();
    const audioCopy = new Uint8Array(audio);
    form.append("file", new Blob([audioCopy], { type: cleanMime }), `speech.${ext}`);
    form.append("model", this.model);
    form.append("language", this.language);
    form.append("temperature", "0");
    form.append("response_format", "json");

    const response = await fetch(GROQ_STT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: form,
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(
        `Groq STT erro ${response.status}: ${errorText.slice(0, 200)}`,
      );
    }

    const data = (await response.json()) as { text?: string };
    return {
      text: (data.text ?? "").trim(),
      provider: this.name,
      latencyMs: Date.now() - startedAt,
    };
  }
}
