import type { AiProviderPreference, VoiceMode } from "../protocol/messages.js";

/** Escolhas feitas por voz que precisam sobreviver a quedas de conexão e reinícios. */
export interface SessionPreferences {
  voice?: string;
  /** IA escolhida por voz ("usa o Gemini"). */
  aiProvider?: AiProviderPreference;
  /** Volume da voz em cada aparelho (0 a 100): o ideal no celular não é o do PC. */
  volumes?: Record<string, number>;
  /** Uso da voz em cada aparelho: cada um aprende a voz separadamente. */
  voiceModes?: Record<string, VoiceMode>;
}

export interface PreferenceStore {
  load(): SessionPreferences;
  save(preferences: SessionPreferences): void;
}

/** Guarda só enquanto o processo estiver de pé (servidor local e testes). */
export function createMemoryPreferences(): PreferenceStore {
  let saved: SessionPreferences = {};
  return {
    load: () => saved,
    save: (preferences) => {
      saved = preferences;
    },
  };
}
