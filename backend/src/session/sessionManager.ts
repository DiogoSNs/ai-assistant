import { randomUUID } from "node:crypto";
import {
  PROTOCOL_VERSION,
  type AssistantActivity,
  type AssistantMood,
  type AssistantState,
  type ClientMessage,
  type ServerMessage,
} from "../protocol/messages.js";

export interface SessionConfig {
  followUpWindowMs: number;
  standbyTimeoutMs: number;
}

export const DEFAULT_SESSION_CONFIG: SessionConfig = {
  followUpWindowMs: 5_000,
  standbyTimeoutMs: 5 * 60_000,
};

const SLEEP_COMMAND_PATTERNS = [
  /\bpode\s+descansar\b/i,
  /\bvai\s+dormir\b/i,
  /\bmodo\s+soneca\b/i,
];

export function isSleepCommand(text: string): boolean {
  return SLEEP_COMMAND_PATTERNS.some((pattern) => pattern.test(text));
}

export class AssistantSession {
  public readonly sessionId: string;
  public state: AssistantState = "sleeping";
  public mood: AssistantMood = "neutral";
  public deviceId?: string;

  private readonly config: SessionConfig;
  private readonly emit: (message: ServerMessage) => void;
  private followUpTimer: ReturnType<typeof setTimeout> | null = null;
  private standbyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    emit: (message: ServerMessage) => void,
    config: Partial<SessionConfig> = {},
  ) {
    this.sessionId = randomUUID();
    this.emit = emit;
    this.config = { ...DEFAULT_SESSION_CONFIG, ...config };
  }

  public handleMessage(message: ClientMessage): void {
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
        if (this.state === "sleeping") {
          this.emit({
            type: "error",
            code: "INVALID_TRANSITION",
            message: "Assistente está em sleeping; envie 'wake' antes da palavra-chave.",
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
        if (this.state === "speaking" || this.state === "thinking") {
          this.enterListening(true, "interrupt");
        }
        return;

      case "user_text":
        this.handleUserText(message.text);
        return;
    }
  }

  private handleUserText(text: string): void {
    if (this.state === "sleeping") {
      this.emit({
        type: "error",
        code: "INVALID_TRANSITION",
        message: "Assistente está em sleeping; acorde-o antes de enviar texto.",
      });
      return;
    }

    this.clearTimers();

    if (isSleepCommand(text)) {
      this.transition("speaking", "tired", undefined, false, "sleep_ack");
      this.emit({
        type: "assistant_text",
        text: "Tudo bem, vou descansar. É só me tocar quando precisar!",
        mood: "tired",
      });
      this.enterSleeping("user_command");
      return;
    }

    // Fluxo base da Etapa 0 (stub até plugarmos a LLM na Etapa 1)
    this.transition("thinking", "curious", undefined, false, "processing_text");

    const reply = `[Etapa 0] Recebi: "${text}"`;
    this.transition("speaking", "happy", undefined, false, "responding");
    this.emit({
      type: "assistant_text",
      text: reply,
      mood: "happy",
    });

    // Abre a janela de continuação (~5s) sem precisar repetir a palavra-chave
    this.enterListening(true, "follow_up_window");
  }

  private enterStandby(reason: string): void {
    this.clearTimers();
    this.transition("standby", "neutral", undefined, false, reason);

    this.standbyTimer = setTimeout(() => {
      if (this.state === "standby") {
        this.enterSleeping("idle_timeout");
      }
    }, this.config.standbyTimeoutMs);
  }

  private enterListening(followUp: boolean, reason: string): void {
    this.clearTimers();
    this.transition("listening", "curious", undefined, followUp, reason);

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

  public dispose(): void {
    this.clearTimers();
  }
}
