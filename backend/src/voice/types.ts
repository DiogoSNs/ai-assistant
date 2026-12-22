import type { PersonaMode } from "../protocol/messages.js";

// ============================================================================
// Tipos e Catálogo do Pipeline de Voz (STT e TTS)
// ============================================================================

export interface VoiceOption {
  id: string;
  label: string;
  description: string;
}

/**
 * Vozes femininas oficiais do Gemini TTS (`gemini-3.8-flash-lite-tts`), todas
 * falando português do Brasil natural com controle expressivo de estilo.
 */
export const KIKI_VOICES: VoiceOption[] = [
  {
    id: "Sulafat",
    label: "Sulafat (Voz Oficial da Kiki)",
    description: "Calorosa, natural e equilibrada em todos os modos",
  },
  {
    id: "Leda",
    label: "Leda (Jovem e Expressiva)",
    description: "Tom jovial, leve e expressiva",
  },
  {
    id: "Callirrhoe",
    label: "Callirrhoe (Descontraída)",
    description: "Easy-going, bem natural e solta",
  },
  {
    id: "Autonoe",
    label: "Autonoe (Brilhante)",
    description: "Clara, brilhante e animada",
  },
  {
    id: "Laomedeia",
    label: "Laomedeia (Bem Animada)",
    description: "Upbeat, energética e simpática",
  },
  {
    id: "Vindemiatrix",
    label: "Vindemiatrix (Gentil)",
    description: "Gentil, acolhedora e suave",
  },
  {
    id: "Erinome",
    label: "Erinome (Clara)",
    description: "Dicção limpa e nítida",
  },
  {
    id: "Achernar",
    label: "Achernar (Suave)",
    description: "Tom macio e tranquilo",
  },
  {
    id: "Pulcherrima",
    label: "Pulcherrima (Direta)",
    description: "Expressiva e com presença",
  },
  {
    id: "Gacrux",
    label: "Gacrux (Madura)",
    description: "Voz mais madura e estável",
  },
];

export const DEFAULT_KIKI_VOICE = "Sulafat";

/**
 * Direção vocal em linguagem natural aplicada ao Gemini TTS conforme o modo
 * ativo da Kiki — permite adaptar cadência e emoção de forma muito natural.
 */
export const MODE_VOICE_STYLE: Record<PersonaMode, string> = {
  playful: "em português do Brasil de forma leve, simpática e natural",
  serious: "em português do Brasil com calma, firmeza, clareza e confiança",
  creative: "em português do Brasil de forma curiosa, animada e expressiva",
  focus: "em português do Brasil de forma objetiva, clara e em ritmo ágil",
  chill: "em português do Brasil de forma suave, calma, acolhedora e tranquila",
};

/** Resultado normalizado de uma transcrição STT (voz -> texto). */
export interface STTResult {
  text: string;
  provider: string;
  latencyMs: number;
}

/** Interface comum (padrão Adapter) para qualquer motor de transcrição de voz. */
export interface STTProvider {
  readonly name: string;
  transcribe(
    audio: Uint8Array,
    mimeType: string,
    signal: AbortSignal,
  ): Promise<STTResult>;
}

/** Resultado normalizado de uma síntese TTS (texto -> áudio). */
export interface TTSResult {
  audio: Uint8Array;
  mimeType: string;
  voice: string;
  provider: string;
  latencyMs: number;
}

export interface TTSSynthesizeOptions {
  voice: string;
  mode: PersonaMode;
}

/** Interface comum (padrão Adapter) para qualquer motor de síntese de voz. */
export interface TTSProvider {
  readonly name: string;
  synthesize(
    text: string,
    options: TTSSynthesizeOptions,
    signal: AbortSignal,
  ): Promise<TTSResult>;
}
