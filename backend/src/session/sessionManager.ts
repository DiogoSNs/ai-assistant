import { randomUUID } from "node:crypto";
import { BrainService } from "../brain/brainService.js";
import { LLMRouter } from "../brain/llmRouter.js";
import { MockLLMProvider } from "../brain/providers/mockProvider.js";
import {
  PROTOCOL_VERSION,
  type AssistantActivity,
  type AssistantMood,
  type AssistantState,
  type ClientMessage,
  type PersonaMode,
  type ServerMessage,
} from "../protocol/messages.js";

/** Configurações de temporização da sessão de conversa. */
export interface SessionConfig {
  /** Tempo em 'listening' após uma resposta para continuar sem repetir a palavra-chave. */
  followUpWindowMs: number;
  /** Tempo máximo em 'standby' sem interação antes de voltar para 'sleeping'. */
  standbyTimeoutMs: number;
}

export const DEFAULT_SESSION_CONFIG: SessionConfig = {
  followUpWindowMs: 5_000,
  standbyTimeoutMs: 5 * 60_000,
};

/** Expressões naturais que colocam a Kiki em modo soneca imediatamente. */
const SLEEP_COMMAND_PATTERNS = [
  /\bpode\s+descansar\b/i,
  /\bvai\s+dormir\b/i,
  /\bmodo\s+soneca\b/i,
];

/** Verifica se o texto do usuário contém uma intenção explícita de descanso. */
export function isSleepCommand(text: string): boolean {
  return SLEEP_COMMAND_PATTERNS.some((pattern) => pattern.test(text));
}

export interface AssistantSessionOptions {
  config?: Partial<SessionConfig>;
  /** Instância do Cérebro (LLM + Personalidade + Memória). Se omitido, usa Mock offline. */
  brain?: BrainService;
}

/**
 * Gerencia o ciclo de vida (máquina de estados) de uma única conexão ativa.
 *
 * Isolar a lógica de sessão fora das rotas HTTP/WebSocket segue o padrão de
 * separação de responsabilidades: permite testar a máquina de estados
 * diretamente com Vitest e facilita rodar no Node.js ou Cloudflare Workers.
 */
export class AssistantSession {
  public readonly sessionId: string;
  public state: AssistantState = "sleeping";
  public mood: AssistantMood = "neutral";
  public deviceId?: string;

  private readonly config: SessionConfig;
  private readonly brain: BrainService;
  private readonly emit: (message: ServerMessage) => void;
  private followUpTimer: ReturnType<typeof setTimeout> | null = null;
  private standbyTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    emit: (message: ServerMessage) => void,
    options: AssistantSessionOptions | Partial<SessionConfig> = {},
  ) {
    this.sessionId = randomUUID();
    this.emit = emit;

    // Aceita tanto { config, brain } quanto Partial<SessionConfig> diretamente
    const isOptionsObject = "config" in options || "brain" in options;
    const sessionConfig = isOptionsObject
      ? (options as AssistantSessionOptions).config
      : (options as Partial<SessionConfig>);

    this.config = { ...DEFAULT_SESSION_CONFIG, ...sessionConfig };
    this.brain =
      (isOptionsObject ? (options as AssistantSessionOptions).brain : undefined) ??
      new BrainService({
        router: new LLMRouter({ providers: [new MockLLMProvider()] }),
      });
  }

  /** Modo de personalidade atualmente ativo na Kiki. */
  public get mode(): PersonaMode {
    return this.brain.currentMode;
  }

  /** Indica se o usuário travou manualmente o modo atual. */
  public get modeLocked(): boolean {
    return this.brain.modeLocked;
  }

  /** Ponto único de entrada para todas as mensagens validadas pelo Zod. */
  public async handleMessage(message: ClientMessage): Promise<void> {
    switch (message.type) {
      case "hello":
        this.deviceId = message.deviceId;
        this.emit({
          type: "welcome",
          sessionId: this.sessionId,
          protocolVersion: PROTOCOL_VERSION,
          state: this.state,
          mood: this.mood,
          config: this.config,
        });
        return;

      case "ping":
        this.emit({
          type: "pong",
          ts: message.ts,
          serverTs: Date.now(),
        });
        return;

      case "wake":
        this.enterStandby("wake");
        return;

      case "sleep":
        this.enterSleeping(message.reason ?? "manual");
        return;

      case "wake_word":
        // Em 'sleeping' o dispositivo precisa ser acordado primeiro (economia de energia)
        if (this.state === "sleeping") {
          this.emit({
            type: "error",
            code: "INVALID_TRANSITION",
            message:
              "Assistente está em sleeping; envie 'wake' antes da palavra-chave.",
          });
          return;
        }
        this.enterListening(false, "wake_word");
        return;

      case "listen_stop":
        if (this.state === "listening") {
          this.enterStandby(message.reason ?? "manual");
        }
        return;

      case "interrupt":
        // Permite cortar a fala do assistente (barge-in) e voltar direto a ouvir
        if (this.state === "speaking" || this.state === "thinking") {
          this.enterListening(true, "interrupt");
        }
        return;

      case "user_text":
        await this.handleUserText(message.text);
        return;
    }
  }

  /**
   * Processa uma fala/texto do usuário usando o BrainService (LLM + Personalidade + Memória).
   */
  private async handleUserText(text: string): Promise<void> {
    if (this.state === "sleeping") {
      this.emit({
        type: "error",
        code: "INVALID_TRANSITION",
        message: "Assistente está em sleeping; acorde-o antes de enviar texto.",
      });
      return;
    }

    this.clearTimers();

    // Comando explícito de descanso encerra a conversa e vai direto para 'sleeping'
    if (isSleepCommand(text)) {
      this.transition("speaking", "tired", undefined, false, "sleep_ack");
      this.emit({
        type: "assistant_text",
        text: "Tudo bem, Didi, vou descansar. É só me tocar quando precisar!",
        mood: "tired",
        mode: this.brain.currentMode,
        modeLocked: this.brain.modeLocked,
      });
      this.enterSleeping("user_command");
      return;
    }

    // 1. Sinaliza que a Kiki está pensando
    this.transition("thinking", "curious", undefined, false, "processing_text");

    try {
      // 2. Consulta o cérebro (Groq principal -> Gemini fallback)
      const turn = await this.brain.respond(text);
      if (this.disposed) return;

      // 3. Emite a resposta com o humor e modo escolhidos
      this.transition("speaking", turn.mood, undefined, false, "responding");
      this.emit({
        type: "assistant_text",
        text: turn.text,
        mood: turn.mood,
        mode: turn.mode,
        modeLocked: turn.modeLocked,
      });

      // 4. Abre a janela de continuação (~5s) sem precisar repetir a palavra-chave
      this.enterListening(true, "follow_up_window");
    } catch (err) {
      if (this.disposed) return;
      const message =
        err instanceof Error ? err.message : "Falha inesperada ao consultar a IA.";

      this.transition("error", "confused", undefined, false, "llm_error");
      this.emit({
        type: "error",
        code: "LLM_ERROR",
        message,
      });
      this.enterStandby("error_recovery");
    }
  }

  // ==========================================================================
  // Transições de Estado e Controle de Temporizadores
  // ==========================================================================

  private enterStandby(reason: string): void {
    this.clearTimers();
    this.transition("standby", "neutral", undefined, false, reason);

    // Se ninguém interagir durante o tempo de standby, volta para modo soneca
    this.standbyTimer = setTimeout(() => {
      if (this.state === "standby") {
        this.enterSleeping("idle_timeout");
      }
    }, this.config.standbyTimeoutMs);
  }

  private enterListening(followUp: boolean, reason: string): void {
    this.clearTimers();
    this.transition("listening", "curious", undefined, followUp, reason);

    // Na janela de continuação, se passar o tempo sem fala, retorna para standby
    if (followUp) {
      this.followUpTimer = setTimeout(() => {
        if (this.state === "listening") {
          this.enterStandby("follow_up_timeout");
        }
      }, this.config.followUpWindowMs);
    }
  }

  private enterSleeping(reason: string): void {
    this.clearTimers();
    // Ao dormir, solta a trava de personalidade mas mantém as 10 últimas mensagens
    this.brain.onSleep();
    this.transition("sleeping", "tired", undefined, false, reason);
  }

  private transition(
    state: AssistantState,
    mood: AssistantMood,
    activity?: AssistantActivity,
    followUp?: boolean,
    reason?: string,
  ): void {
    this.state = state;
    this.mood = mood;
    this.emit({
      type: "state",
      state,
      mood,
      mode: this.brain.currentMode,
      modeLocked: this.brain.modeLocked,
      ...(activity ? { activity } : {}),
      ...(followUp !== undefined ? { followUp } : {}),
      ...(reason ? { reason } : {}),
    });
  }

  private clearTimers(): void {
    if (this.followUpTimer) {
      clearTimeout(this.followUpTimer);
      this.followUpTimer = null;
    }
    if (this.standbyTimer) {
      clearTimeout(this.standbyTimer);
      this.standbyTimer = null;
    }
  }

  /** Deve ser chamado ao encerrar a conexão para evitar vazamento de timers. */
  public dispose(): void {
    this.disposed = true;
    this.clearTimers();
  }
}
