import type { AssistantMood, PersonaMode } from "../protocol/messages.js";
import type { LLMRouter } from "./llmRouter.js";
import {
  ConversationMemory,
  DEFAULT_USER_PROFILE,
  isClearMemoryCommand,
  type UserProfile,
} from "./memory.js";
import {
  DEFAULT_PERSONA_MODE,
  PERSONA_MODES,
  buildSystemPrompt,
  detectExplicitModeLock,
} from "./personality.js";
import type { ChatMessage } from "./types.js";

export interface BrainServiceOptions {
  router: LLMRouter;
  profile?: UserProfile;
  memoryLimit?: number;
}

export interface BrainTurnResult {
  text: string;
  mood: AssistantMood;
  mode: PersonaMode;
  modeLocked: boolean;
  provider: string;
  latencyMs: number;
}

/**
 * Orquestrador principal da mente da Kiki.
 *
 * Reúne em um só lugar:
 * - Memória de curto prazo (10 últimas mensagens, preservadas entre sonecas);
 * - Perfil fixo do Didi;
 * - Máquina de modos de personalidade (troca automática + trava manual + reset ao dormir);
 * - Chamada resiliente ao LLMRouter (Groq -> Gemini).
 */
export class BrainService {
  public currentMode: PersonaMode = DEFAULT_PERSONA_MODE;
  public modeLocked = false;

  private readonly router: LLMRouter;
  private readonly profile: UserProfile;
  private readonly memory: ConversationMemory;

  constructor(options: BrainServiceOptions) {
    this.router = options.router;
    this.profile = options.profile ?? DEFAULT_USER_PROFILE;
    this.memory = new ConversationMemory(options.memoryLimit);
  }

  /**
   * Chamado quando a Kiki entra em 'sleeping'.
   * Solta a trava de personalidade e volta ao modo padrão ('playful'),
   * MAS preserva a janela recente de 10 mensagens para continuidade ao acordar.
   */
  public onSleep(): void {
    this.currentMode = DEFAULT_PERSONA_MODE;
    this.modeLocked = false;
  }

  /** Quantidade atual de mensagens guardadas na memória recente. */
  public getMemorySize(): number {
    return this.memory.size();
  }

  /** Processa uma fala do usuário e devolve resposta, humor e modo atualizado. */
  public async respond(userText: string): Promise<BrainTurnResult> {
    // 1. Verifica comando explícito de limpeza de memória ("kiki apagar / esquecer isso / nova conversa")
    if (isClearMemoryCommand(userText)) {
      this.memory.clear();
      return {
        text: `Pronto, ${this.profile.nickname}! Apaguei nossa conversa recente. Pode mandar o próximo assunto!`,
        mood: "happy",
        mode: this.currentMode,
        modeLocked: this.modeLocked,
        provider: "local-command",
        latencyMs: 0,
      };
    }

    // 2. Verifica se o usuário pediu explicitamente para trocar/travar um dos 5 modos
    // Obs.: voltar para o modo padrão ("playful") destrava a troca automática
    const explicitLock = detectExplicitModeLock(userText);
    if (explicitLock) {
      this.currentMode = explicitLock;
      this.modeLocked = explicitLock !== DEFAULT_PERSONA_MODE;
    }

    // 3. Monta o histórico completo (System Prompt atualizado + 10 últimas mensagens + fala atual)
    const systemPrompt = buildSystemPrompt({
      profile: this.profile,
      currentMode: this.currentMode,
      modeLocked: this.modeLocked,
    });

    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      ...this.memory.getHistory(),
      { role: "user", content: userText },
    ];

    // 4. Consulta o LLMRouter (com timeout e fallback automático)
    const result = await this.router.generate(messages);

    // 5. Atualiza o modo automaticamente se NÃO estiver travado pelo usuário
    if (!this.modeLocked && result.reply.mode) {
      this.currentMode = result.reply.mode;
    }

    // 6. Registra o turno na memória deslizante (mantém no máximo 10 mensagens)
    this.memory.add("user", userText);
    this.memory.add("assistant", result.reply.text);

    return {
      text: result.reply.text,
      mood: result.reply.mood,
      mode: this.currentMode,
      modeLocked: this.modeLocked,
      provider: result.provider,
      latencyMs: result.latencyMs,
    };
  }

  /** Retorna o rótulo amigável do modo atual (útil para logs/CLI). */
  public getCurrentModeLabel(): string {
    return PERSONA_MODES[this.currentMode].label;
  }
}
