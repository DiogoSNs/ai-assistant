import type {
  STTProvider,
  STTResult,
  TTSProvider,
  TTSResult,
  TTSSynthesizeOptions,
} from "./types.js";

/** Provedor STT simulado para testes automatizados offline. */
export class MockSttProvider implements STTProvider {
  public readonly name = "mock-stt";
  private readonly fixedText: string;

  constructor(fixedText: string = "Oi Kiki, tudo bem?") {
    this.fixedText = fixedText;
  }

  public async transcribe(): Promise<STTResult> {
    return {
      text: this.fixedText,
      provider: this.name,
      latencyMs: 1,
    };
  }
}

/** Provedor TTS simulado para testes automatizados offline. */
export class MockTtsProvider implements TTSProvider {
  public readonly name = "mock-tts";

  public async synthesize(
    _text: string,
    options: TTSSynthesizeOptions,
  ): Promise<TTSResult> {
    return {
      // Cabeçalho simbólico de teste (não é reproduzido em testes unitários)
      audio: new Uint8Array([0x49, 0x44, 0x33, 0x03]),
      mimeType: "audio/mpeg",
      voice: options.voice,
      provider: this.name,
      latencyMs: 1,
    };
  }
}
