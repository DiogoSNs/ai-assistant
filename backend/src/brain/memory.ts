import { z } from "zod";
import type { ChatMessage } from "./types.js";

// ============================================================================
// Memória de Curto Prazo (Janela Deslizante) + Perfil Fixo do Usuário
// ============================================================================

/** Quantidade padrão de mensagens recentes mantidas (5 trocas = ~350-500 tokens). */
export const DEFAULT_MEMORY_LIMIT = 10;

export const UserProfileSchema = z
  .object({
    fullName: z.string().min(1),
    nickname: z.string().min(1),
    language: z.string().default("pt-BR"),
    location: z
      .object({
        city: z.string().optional(),
        state: z.string().optional(),
        country: z.string().optional(),
      })
      .optional(),
    occupation: z.string().default(""),
    summary: z.string().optional(),
    education: z
      .object({
        institution: z.string().optional(),
        degree: z.string().optional(),
        currentStatus: z.string().optional(),
      })
      .passthrough()
      .optional(),
    techStack: z.record(z.string(), z.array(z.string())).optional(),
    setupAndHardware: z.record(z.string(), z.string()).optional(),
    interests: z.array(z.string()).default([]),
    preferences: z.array(z.string()).default([]),
    notes: z.array(z.string()).default([]),
  })
  .passthrough();
export type UserProfile = z.infer<typeof UserProfileSchema>;

/** Perfil padrão seguro caso o arquivo profile.json não exista em ambiente de teste. */
export const DEFAULT_USER_PROFILE: UserProfile = {
  fullName: "Diogo",
  nickname: "Didi",
  language: "pt-BR",
  occupation: "Desenvolvedor",
  interests: ["programação", "IA", "projetos maker"],
  preferences: ["prefere ser chamado de Didi", "respostas naturais e concisas"],
  notes: [],
};

/** Comandos explícitos para o usuário limpar a memória recente quando quiser. */
const CLEAR_MEMORY_PATTERNS = [
  /^\s*(?:kiki[,!\s]+)?apagar(?:\s+(?:a\s+)?(?:conversa|mem[oó]ria|hist[oó]rico))?\s*[.!?]*$/i,
  /\b(?:apagar|limpar)\s+(?:a\s+)?(?:conversa|mem[oó]ria\s+recente|hist[oó]rico)\b/i,
  /\b(?:kiki[,!\s]+)?esquec(?:er|a)\s+(?:isso|essa\s+conversa)\b/i,
  /\b(?:kiki[,!\s]+)?nova\s+conversa\b/i,
];

/** Verifica se o usuário pediu explicitamente para limpar a memória recente. */
export function isClearMemoryCommand(text: string): boolean {
  return CLEAR_MEMORY_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Gerencia o histórico recente de mensagens usando uma janela deslizante fixa.
 *
 * Mantém no máximo `maxMessages` entradas (padrão: 10), garantindo:
 * 1. Continuidade mesmo depois que a Kiki dorme e acorda novamente;
 * 2. Custo de tokens sempre previsível e controlado (~350-500 tokens).
 */
export class ConversationMemory {
  private readonly maxMessages: number;
  private messages: ChatMessage[] = [];

  constructor(maxMessages: number = DEFAULT_MEMORY_LIMIT) {
    this.maxMessages = maxMessages;
  }

  public add(role: "user" | "assistant", content: string): void {
    this.messages.push({ role, content });
    if (this.messages.length > this.maxMessages) {
      this.messages = this.messages.slice(-this.maxMessages);
    }
  }

  public getHistory(): ChatMessage[] {
    return [...this.messages];
  }

  public clear(): void {
    this.messages = [];
  }

  public size(): number {
    return this.messages.length;
  }
}
