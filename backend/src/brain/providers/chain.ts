import type { LLMProvider } from "../types.js";
import { GeminiProvider } from "./geminiProvider.js";
import { GroqProvider } from "./groqProvider.js";

/** Modelos de reserva: cada um tem cota gratuita própria, separada do modelo principal. */
const GROQ_BACKUP_MODEL = "openai/gpt-oss-20b";
const GEMINI_BACKUP_MODEL = "gemini-3.1-flash-lite";

export interface ProviderChainOptions {
  groqApiKey?: string;
  groqModel?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  primary?: "groq" | "gemini";
}

/**
 * Ordem das IAs, igual no PC e na nuvem: principal, o outro provedor e, por fim,
 * os modelos de reserva para quando a cota diária dos dois primeiros acabar.
 */
export function createProviderChain(options: ProviderChainOptions): LLMProvider[] {
  const groqKey = options.groqApiKey?.trim();
  const geminiKey = options.geminiApiKey?.trim();

  const groq = groqKey
    ? [options.groqModel?.trim() || undefined, GROQ_BACKUP_MODEL].map(
        (model) => new GroqProvider({ apiKey: groqKey, model }),
      )
    : [];
  const gemini = geminiKey
    ? [options.geminiModel?.trim() || undefined, GEMINI_BACKUP_MODEL].map(
        (model) => new GeminiProvider({ apiKey: geminiKey, model }),
      )
    : [];

  const [first, second] =
    options.primary === "gemini" ? [gemini, groq] : [groq, gemini];
  const chain: Array<LLMProvider | undefined> = [first[0], second[0], first[1], second[1]];
  return chain.filter(
    (p, i): p is LLMProvider =>
      p !== undefined && chain.findIndex((q) => q?.model === p.model) === i,
  );
}
