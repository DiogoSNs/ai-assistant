/** Escolhas feitas por voz que precisam sobreviver a quedas de conexão e reinícios. */
export interface SessionPreferences {
  voice?: string;
  /** Volume da voz em cada aparelho (0 a 100): o ideal no celular não é o do PC. */
  volumes?: Record<string, number>;
}

export interface PreferenceStore {
  load(): SessionPreferences;
  save(preferences: SessionPreferences): void;
}
