import { randomUUID } from "node:crypto";
import { BrainService } from "../brain/brainService.js";
import { AllProvidersFailedError, LLMRouter } from "../brain/llmRouter.js";
import { MockLLMProvider } from "../brain/providers/mockProvider.js";
import {
  PROTOCOL_VERSION,
  type AiProviderPreference,
  type AssistantActivity,
  type AssistantMood,
  type AssistantState,
  type ClientMessage,
  type PersonaMode,
  type ServerMessage,
  type Speaker,
} from "../protocol/messages.js";
import { ConfirmationManager } from "../tools/confirmationManager.js";
import type { DeviceLocation } from "../tools/types.js";
import type { PreferenceStore } from "./preferences.js";
import type { ReminderService } from "./reminders.js";
import {
  DEFAULT_KIKI_VOICE,
  KIKI_VOICES,
  type STTProvider,
  type TTSProvider,
} from "../voice/types.js";
import { pickGoodbye } from "./goodbyes.js";

/** Configurações de temporização da sessão de conversa. */
export interface SessionConfig {
  /** Tempo em 'listening' após uma resposta para continuar sem repetir a palavra-chave. */
  followUpWindowMs: number;
  /** Tempo máximo em 'standby' sem interação antes de voltar para 'sleeping'. */
  standbyTimeoutMs: number;
  /** Timeout de segurança para chamadas STT/TTS (ms). */
  voiceTimeoutMs: number;
}

export const DEFAULT_SESSION_CONFIG: SessionConfig = {
  followUpWindowMs: 8_000,
  standbyTimeoutMs: 5 * 60_000,
  voiceTimeoutMs: 15_000,
};

/** Tempo máximo ouvindo sem nenhum sinal do cliente (ex.: microfone travou). */
const LISTENING_WATCHDOG_MS = 60_000;

/** Quanto esperar pela conferência de voz depois que a transcrição ficou pronta. */
const SPEAKER_WAIT_MS = 1_500;
/** Folga + tempo por caractere para o áudio tocar antes de desistir do `playback_end`. */
const PLAYBACK_WATCHDOG_BASE_MS = 15_000;
const PLAYBACK_WATCHDOG_PER_CHAR_MS = 120;

/**
 * Comando DIRETO para a Kiki dormir. A frase inteira precisa ser o comando (com
 * vocativos/cortesias em volta), senão "que horas meu irmão vai dormir?" a desligaria.
 * Avaliado sobre texto sem acentos, em minúsculas e sem pontuação.
 */
const SLEEP_COMMAND_PATTERN =
  /^(?:(?:ok|ta|bom|beleza|entao|valeu|obrigad[oa]|tchau|boa noite|e|kiki|agora|ja|voce)\s+)*(?:(?:voce\s+)?(?:ja\s+)?pode\s+(?:ir\s+)?(?:descansar|dormir)|vai\s+(?:descansar|dormir)|(?:(?:entra|entrar|ativa|ativar|liga|ligar)\s+)?(?:(?:em|no|o)\s+)?modo\s+soneca)(?:\s+(?:kiki|agora|ja|entao|um pouco|um pouquinho|por favor|por hoje|ta|bem|viu|valeu|obrigad[oa]|tchau|boa noite|ate amanha|ate mais|ate logo))*$/;

/** Ferramentas de reprodução de música após as quais NÃO devemos abrir os 5s de microfone (evita captar a música). */
const SKIP_FOLLOW_UP_TOOLS = new Set([
  "spotify_play_search",
  "spotify_control",
]);

/** Expressões que o Whisper costuma alucinar quando capta só música/ruído ambiente. */
const NON_SPEECH_TRANSCRIPT_PATTERNS = [
  /^[\s.,!?…♪♫♬♩\-–—_~*]+$/,
  /^\s*[\[(]\s*(?:m[úu]sica|music|aplausos|applause|som\s+ambiente|sil[êe]ncio|risos|ru[íi]do|instrumenta[ls]?|cantando|singing)[^\])]*[\])]\s*$/i,
  /^\s*(?:obrigad[oa]\s+por\s+assistir|legendas?\s+pel[ao]\s+comunidade|inscreva-se\s+no\s+canal|thank\s+you\s+for\s+watching|thanks?\s+for\s+watching|subtitles?\s+by)\b[\s.!?,]*$/i,
];

/** Retorna `true` se o texto transcrito for apenas ruído/música/alucinação típica do Whisper. */
export function isNonSpeechTranscript(text: string): boolean {
  const clean = text.trim();
  if (!clean) return true;
  return NON_SPEECH_TRANSCRIPT_PATTERNS.some((pattern) => pattern.test(clean));
}

/** Verifica se o texto do usuário é um comando direto de descanso. */
export function isSleepCommand(text: string): boolean {
  const clean = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return SLEEP_COMMAND_PATTERN.test(clean);
}

export interface AssistantSessionOptions {
  config?: Partial<SessionConfig>;
  /** Instância do Cérebro (LLM + Personalidade + Memória). Se omitido, usa Mock offline. */
  brain?: BrainService;
  /** Provedor opcional de transcrição (STT). */
  stt?: STTProvider;
  /** Provedor opcional de síntese de voz (TTS). */
  tts?: TTSProvider;
  /** Voz inicial da sessão (padrão: pt-BR-FranciscaNeural). */
  defaultVoice?: string;
  /** Lembretes persistentes compartilhados. Se omitido, vivem só nesta conexão. */
  reminders?: ReminderService;
  /** Onde ficam a voz e o volume escolhidos. Se omitido, valem só nesta conexão. */
  preferences?: PreferenceStore;
  /** Outro aparelho já está conversando: quem ouviu "Kiki" depois dele fica quieto. */
  isBusyElsewhere?: () => boolean;
}

/**
 * Gerencia o ciclo de vida (máquina de estados) de uma única conexão ativa.
 *
 * Isolar a lógica de sessão fora das rotas HTTP/WebSocket segue o padrão de
 * separação de responsabilidades: permite testar toda a máquina de estados
 * (texto, áudio, janela de 5s e barge-in) diretamente com Vitest.
 */
export class AssistantSession {
  public readonly sessionId: string;
  public state: AssistantState = "sleeping";
  public mood: AssistantMood = "neutral";
  public deviceId?: string;
  public voice: string;
  public aiProviderPreference: AiProviderPreference = "auto";
  public audioEnabled = false;
  public alwaysStandby = false;
  public volumePercent = 100;
  public previousVolumePercent?: number;
  public location?: DeviceLocation;

  private readonly config: SessionConfig;
  private readonly brain: BrainService;
  private readonly stt?: STTProvider;
  private readonly tts?: TTSProvider;
  private readonly reminders?: ReminderService;
  private readonly preferences?: PreferenceStore;
  private readonly isBusyElsewhere: () => boolean;
  private unsubscribeReminders: (() => void) | null = null;
  private readonly emit: (message: ServerMessage) => void;

  private followUpTimer: ReturnType<typeof setTimeout> | null = null;
  private standbyTimer: ReturnType<typeof setTimeout> | null = null;
  private voiceCheck: { id: number; resolve: (who: Speaker) => void } | null = null;
  private playbackTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly scheduledTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly confirmation = new ConfirmationManager();
  private activeAbortController: AbortController | null = null;
  /** Identificador monotônico do turno ativo (evita corridas entre comandos/barge-in). */
  private activeTurnId = 0;
  private pendingSleepAfterPlayback = false;
  private pendingStandbyAfterPlayback = false;
  private disposed = false;

  constructor(
    emit: (message: ServerMessage) => void,
    options: AssistantSessionOptions | Partial<SessionConfig> = {},
  ) {
    this.sessionId = randomUUID();
    this.emit = emit;

    // Aceita tanto { config, brain, stt, tts } quanto Partial<SessionConfig> diretamente
    const isOptionsObject =
      "config" in options ||
      "brain" in options ||
      "stt" in options ||
      "tts" in options ||
      "defaultVoice" in options ||
      "reminders" in options ||
      "preferences" in options ||
      "isBusyElsewhere" in options;

    const opts = isOptionsObject
      ? (options as AssistantSessionOptions)
      : { config: options as Partial<SessionConfig> };

    this.config = { ...DEFAULT_SESSION_CONFIG, ...opts.config };
    this.brain =
      opts.brain ??
      new BrainService({
        router: new LLMRouter({ providers: [new MockLLMProvider()] }),
      });
    this.stt = opts.stt;
    this.tts = opts.tts;
    this.reminders = opts.reminders;
    this.preferences = opts.preferences;
    this.isBusyElsewhere = opts.isBusyElsewhere ?? (() => false);
    const savedVoice = this.preferences?.load().voice;
    this.voice =
      KIKI_VOICES.find((v) => v.id === savedVoice)?.id ??
      opts.defaultVoice ??
      DEFAULT_KIKI_VOICE;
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
        this.audioEnabled = Boolean(message.capabilities?.audio);
        this.alwaysStandby = Boolean(message.capabilities?.alwaysStandby);
        if (this.alwaysStandby && this.state === "sleeping") {
          this.state = "standby";
          this.mood = "neutral";
        }
        this.emit({
          type: "welcome",
          sessionId: this.sessionId,
          protocolVersion: PROTOCOL_VERSION,
          state: this.state,
          mood: this.mood,
          voice: this.voice,
          availableVoices: KIKI_VOICES,
          config: {
            followUpWindowMs: this.config.followUpWindowMs,
            standbyTimeoutMs: this.config.standbyTimeoutMs,
          },
        });
        this.restoreVolume(message.deviceId);
        this.unsubscribeReminders?.();
        this.unsubscribeReminders =
          this.reminders?.subscribe({
            deviceId: this.deviceId,
            deliver: (labels, late) => void this.triggerTimerAlert(labels, late),
          }) ?? null;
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
        // Em 'sleeping' no ESP32 precisa acordar primeiro (economia de bateria);
        // no PC Desktop (`alwaysStandby`), dizer "Kiki" acorda direto sem precisar tocar!
        if (message.keyword === "kiki" && this.isBusyElsewhere()) {
          this.enterStandby("answered_elsewhere");
          return;
        }
        if (this.state === "sleeping") {
          if (this.alwaysStandby) {
            this.enterListening(false, "wake_word");
            return;
          }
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

      case "speech_start":
        // Usuário começou a falar dentro da janela de 5s -> cancela o timer para não cortar frases longas!
        if (this.state === "listening") {
          this.clearTimers();
          this.transition("listening", "curious", undefined, false, "speech_detected");
          this.armListeningTimeout(LISTENING_WATCHDOG_MS, "listening_timeout");
        }
        return;

      case "listen_stop":
        if (this.state === "listening") {
          this.enterStandby(message.reason ?? "manual");
        }
        return;

      case "set_voice":
        this.voice = message.voice;
        return;

      case "set_location":
        this.location = {
          latitude: message.latitude,
          longitude: message.longitude,
          city: message.city,
        };
        return;

      case "playback_end":
        this.handlePlaybackEnd();
        return;

      case "interrupt":
        // Permite cortar a fala ou o pensamento do assistente (barge-in) e voltar direto a ouvir
        if (this.state === "speaking" || this.state === "thinking") {
          this.activeTurnId += 1;
          this.cancelActiveWork();
          this.pendingSleepAfterPlayback = false;
          this.enterListening(true, "interrupt");
        }
        return;

      case "user_text":
        await this.handleUserText(message.text, undefined, message.speaker);
        return;

      case "user_audio":
        await this.handleUserAudio(message.audioBase64, message.mimeType, message.voiceCheck);
        return;

      case "speaker":
        if (this.voiceCheck?.id === message.voiceCheck) this.voiceCheck.resolve(message.who);
        return;

      case "pc_command_result":
      case "light_command_result":
        return;
    }
  }

  /** Conversando agora, ou seja, em qualquer estado fora do repouso. */
  public get isEngaged(): boolean {
    return ["listening", "thinking", "speaking"].includes(this.state);
  }

  private restoreVolume(deviceId: string): void {
    const saved = this.preferences?.load().volumes?.[deviceId];
    if (saved === undefined || saved === this.volumePercent) return;
    this.volumePercent = saved;
    this.emit({ type: "set_volume", volumePercent: saved });
  }

  private saveVolume(volumePercent: number): void {
    if (!this.preferences || !this.deviceId) return;
    const saved = this.preferences.load();
    this.preferences.save({
      ...saved,
      volumes: { ...saved.volumes, [this.deviceId]: volumePercent },
    });
  }

  // ==========================================================================
  // Pipeline de Voz: Áudio -> STT -> Cérebro -> TTS -> Playback
  // ==========================================================================

  private async handleUserAudio(
    audioBase64: string,
    mimeType: string,
    voiceCheckId?: number,
  ): Promise<void> {
    const speakerCheck = voiceCheckId === undefined ? undefined : this.expectSpeaker(voiceCheckId);
    if (this.state === "sleeping") {
      this.emit({
        type: "error",
        code: "INVALID_TRANSITION",
        message: "Assistente está em sleeping; acorde-o antes de enviar áudio.",
      });
      return;
    }

    if (!this.stt) {
      this.emit({
        type: "error",
        code: "STT_NOT_CONFIGURED",
        message: "Nenhum provedor STT configurado (verifique GROQ_API_KEY).",
      });
      this.enterStandby("stt_unavailable");
      return;
    }

    this.clearTimers();
    this.activeTurnId += 1;
    const turnId = this.activeTurnId;
    this.cancelActiveWork();
    this.transition("thinking", "curious", undefined, false, "transcribing");

    const controller = new AbortController();
    this.activeAbortController = controller;
    const timeout = setTimeout(
      () => controller.abort(),
      this.config.voiceTimeoutMs,
    );

    try {
      const audioBytes = Uint8Array.from(Buffer.from(audioBase64, "base64"));
      const sttResult = await this.stt.transcribe(
        audioBytes,
        mimeType,
        controller.signal,
      );

      clearTimeout(timeout);
      if (this.isTurnStale(turnId)) return;

      const text = sttResult.text.trim();
      if (isNonSpeechTranscript(text)) {
        // Silêncio, música de fundo ou alucinação do Whisper -> retorna suavemente para standby
        this.enterStandby("empty_transcript");
        return;
      }

      this.emit({ type: "transcript", text });
      const speaker = await this.waitForSpeaker(speakerCheck);
      if (this.isTurnStale(turnId)) return;
      await this.handleUserText(text, turnId, speaker);
    } catch (err) {
      // Todo cancelamento intencional troca o turno; abortado com turno ativo = estourou o tempo
      if (this.isTurnStale(turnId)) return;
      const message = controller.signal.aborted
        ? "A transcrição demorou demais. Pode repetir?"
        : err instanceof Error
          ? err.message
          : "Falha na transcrição de áudio.";
      this.transition("error", "confused", undefined, false, "stt_error");
      this.emit({ type: "error", code: "STT_ERROR", message });
      this.enterStandby("error_recovery");
    } finally {
      clearTimeout(timeout);
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  private expectSpeaker(id: number): Promise<Speaker> {
    return new Promise((resolve) => {
      this.voiceCheck = { id, resolve };
    });
  }

  /** A conferência corre junto com a transcrição; se demorar demais, segue sem saber quem é. */
  private async waitForSpeaker(check?: Promise<Speaker>): Promise<Speaker | undefined> {
    if (!check) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<Speaker>((resolve) => {
      timer = setTimeout(() => resolve("unsure"), SPEAKER_WAIT_MS);
    });
    try {
      return await Promise.race([check, tooLate]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Processa uma fala/texto do usuário usando o BrainService (LLM + Personalidade + Memória)
   * e, se o cliente suportar áudio, sintetiza a resposta em MP3 via TTSProvider.
   */
  private async handleUserText(
    text: string,
    inheritedTurnId?: number,
    speaker?: Speaker,
  ): Promise<void> {
    if (this.state === "sleeping") {
      this.emit({
        type: "error",
        code: "INVALID_TRANSITION",
        message: "Assistente está em sleeping; acorde-o antes de enviar texto.",
      });
      return;
    }

    this.clearTimers();
    this.pendingSleepAfterPlayback = false;
    this.pendingStandbyAfterPlayback = false;
    const turnId = inheritedTurnId ?? ++this.activeTurnId;
    if (inheritedTurnId === undefined) {
      this.cancelActiveWork();
    }

    // Comando explícito de descanso encerra a conversa e vai para 'sleeping'
    if (isSleepCommand(text)) {
      const currentMode = this.brain.currentMode;
      const { text, mood } = pickGoodbye(currentMode, this.brain.isFuming);
      const goodbye = this.brain.addressTo(speaker, text);

      this.transition("speaking", mood, undefined, false, "sleep_ack");
      this.emit({
        type: "assistant_text",
        text: goodbye,
        mood,
        mode: currentMode,
        modeLocked: this.brain.modeLocked,
      });

      // Se houver áudio ativo, deixa a Kiki falar a despedida antes de dormir
      this.pendingSleepAfterPlayback = true;
      const willPlay = await this.speakOnClient(goodbye, currentMode, turnId);
      if (this.isTurnStale(turnId)) return;

      if (!willPlay) {
        this.enterSleeping("user_command");
      }
      return;
    }

    // 1. Sinaliza que a Kiki está pensando (evita duplicar se já veio de 'transcribing')
    if (this.state !== "thinking") {
      this.transition("thinking", "curious", undefined, false, "processing_text");
    }

    const controller = new AbortController();
    this.activeAbortController = controller;

    try {
      // 2. Consulta o cérebro (Groq -> Gemini) com suporte a ferramentas, atividade e cancelamento real
      const turn = await this.brain.respond(text, {
        location: this.location,
        speaker,
        signal: controller.signal,
        onActivity: (activity, toolName) => {
          if (this.isTurnStale(turnId)) return;
          this.transition("thinking", "focused", activity, false, `tool:${toolName}`);
        },
        scheduleTimer: (delayMs, label) => {
          this.scheduleProactiveTimer(delayMs, label);
        },
        currentVolumePercent: this.volumePercent,
        previousVolumePercent: this.previousVolumePercent,
        setAssistantVolume: (volumePercent) => {
          if (volumePercent !== this.volumePercent) {
            this.previousVolumePercent = this.volumePercent;
          }
          this.volumePercent = volumePercent;
          this.emit({ type: "set_volume", volumePercent });
          this.saveVolume(volumePercent);
        },
        confirmation: this.confirmation,
        preferredAiProvider: this.aiProviderPreference,
        getSelfStatus: () => {
          const quotaTts = this.tts as
            | (TTSProvider & {
                getCharsUsed?: () => number;
                getMaxMonthlyChars?: () => number;
              })
            | undefined;
          return {
            aiProviderPreference: this.aiProviderPreference,
            availableAiProviders: this.brain.getAvailableProviders(),
            voice: this.voice,
            availableVoices: KIKI_VOICES.map((v) => v.id),
            volumePercent: this.volumePercent,
            ...(quotaTts?.getCharsUsed
              ? {
                  ttsCharsUsedThisMonth: quotaTts.getCharsUsed(),
                  ttsMaxMonthlyChars: quotaTts.getMaxMonthlyChars?.(),
                }
              : {}),
          };
        },
        setAiProvider: (provider) => {
          const available = this.brain.getAvailableProviders();
          if (provider !== "auto" && !available.includes(provider)) {
            return {
              ok: false,
              activeOrder: available,
              message: `O provedor "${provider}" não está configurado agora. Disponíveis: ${available.join(", ")}.`,
            };
          }
          this.aiProviderPreference = provider;
          const activeOrder =
            provider === "auto"
              ? available
              : [provider, ...available.filter((p) => p !== provider)];
          return {
            ok: true,
            activeOrder,
            message:
              provider === "auto"
                ? `IA voltada para o modo automático (${activeOrder.join(" -> ")}).`
                : `IA principal alterada para ${provider} (ordem: ${activeOrder.join(" -> ")}).`,
          };
        },
        setVoice: (requestedVoice) => {
          const clean = requestedVoice.trim().toLowerCase();
          const matched = KIKI_VOICES.find(
            (v) => v.id.toLowerCase() === clean,
          );
          if (!matched) {
            return {
              ok: false,
              voice: this.voice,
              message: `Voz "${requestedVoice}" não encontrada. Vozes disponíveis: ${KIKI_VOICES.map((v) => v.id).join(", ")}.`,
            };
          }
          this.voice = matched.id;
          this.preferences?.save({ ...this.preferences.load(), voice: matched.id });
          return {
            ok: true,
            voice: matched.id,
            message: `Voz da Kiki alterada para ${matched.id}.`,
          };
        },
        setUiConfig: (patch) => {
          this.emit({
            type: "ui_config",
            ...patch,
          });
        },
      });
      if (this.isTurnStale(turnId) || controller.signal.aborted) return;

      // 3. Emite o texto com o humor, modo e atividade usados
      this.transition(
        "speaking",
        turn.mood,
        turn.activity,
        false,
        "responding",
      );
      this.emit({
        type: "assistant_text",
        text: turn.text,
        mood: turn.mood,
        mode: turn.mode,
        modeLocked: turn.modeLocked,
        ...(turn.activity ? { activity: turn.activity } : {}),
      });

      // Se o turno iniciou/controlou música, pula a janela de 5s de microfone aberto para não gravar a própria música!
      const shouldSkipFollowUp = turn.toolsUsed.some((name) =>
        SKIP_FOLLOW_UP_TOOLS.has(name),
      );
      this.pendingStandbyAfterPlayback = shouldSkipFollowUp;

      // 4. Se o cliente suporta áudio, gera MP3 e aguarda 'playback_end' antes de abrir os 5s (ou ir para standby)
      if (this.audioEnabled) {
        const willPlay = await this.speakOnClient(turn.text, turn.mode, turnId);
        if (this.isTurnStale(turnId) || willPlay) return;
      }

      // Sem áudio (CLI de texto ou nenhum TTS configurado): vai direto para standby após música ou abre janela de 5s
      if (this.pendingStandbyAfterPlayback) {
        this.pendingStandbyAfterPlayback = false;
        this.enterStandby("music_started");
        return;
      }
      this.enterListening(true, "follow_up_window");
    } catch (err) {
      if (this.isTurnStale(turnId) || controller.signal.aborted) return;
      const message =
        err instanceof Error ? err.message : "Falha inesperada ao consultar a IA.";
      // O usuário vê a frase simples; o motivo de cada IA fica no registro do servidor
      console.error(
        "[brain]",
        err instanceof AllProvidersFailedError ? err.details : message,
      );

      this.transition("error", "confused", undefined, false, "llm_error");
      this.emit({
        type: "error",
        code: "LLM_ERROR",
        message,
      });
      this.enterStandby("error_recovery");
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  /**
   * Sintetiza a resposta em áudio quando o cliente suporta áudio e há TTSProvider.
   * Retorna `true` se o cliente vai falar (MP3 enviado, ou voz local após `TTS_ERROR`) e
   * depois mandará `playback_end`. Um temporizador de segurança cobre o aviso perdido.
   */
  private async speakOnClient(
    text: string,
    mode: PersonaMode,
    turnId: number,
  ): Promise<boolean> {
    if (!this.audioEnabled || !this.tts) {
      return false;
    }

    const controller = new AbortController();
    this.activeAbortController = controller;
    const timeout = setTimeout(
      () => controller.abort(),
      this.config.voiceTimeoutMs,
    );

    try {
      const ttsResult = await this.tts.synthesize(
        text,
        { voice: this.voice, mode },
        controller.signal,
      );

      if (this.isTurnStale(turnId)) return false;

      this.armPlaybackTimeout(text);
      this.emit({
        type: "assistant_audio",
        audioBase64: Buffer.from(ttsResult.audio).toString("base64"),
        mimeType: ttsResult.mimeType,
        voice: ttsResult.voice,
      });
      return true;
    } catch (err) {
      if (this.isTurnStale(turnId)) return false;
      const message = controller.signal.aborted
        ? "A voz demorou demais; usando a voz do aparelho."
        : err instanceof Error
          ? err.message
          : "Falha ao sintetizar voz (TTS).";
      // Avisa o cliente para falar com a voz local. Continuamos em 'speaking' até ele
      // terminar, senão o microfone abriria e gravaria a própria Kiki.
      this.armPlaybackTimeout(text);
      this.emit({
        type: "error",
        code: "TTS_ERROR",
        message,
      });
      return true;
    } finally {
      clearTimeout(timeout);
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  /** Chamado pelo cliente quando o áudio da Kiki termina de tocar no alto-falante. */
  private handlePlaybackEnd(): void {
    if (this.state !== "speaking") return;
    this.clearTimers();

    if (this.pendingSleepAfterPlayback) {
      this.pendingSleepAfterPlayback = false;
      this.enterSleeping("user_command");
      return;
    }

    if (this.pendingStandbyAfterPlayback) {
      this.pendingStandbyAfterPlayback = false;
      this.enterStandby("music_started");
      return;
    }

    // Só agora começa a contar a janela real de 5 segundos de continuação
    this.enterListening(true, "follow_up_window");
  }

  // ==========================================================================
  // Transições de Estado e Controle de Temporizadores
  // ==========================================================================

  private enterStandby(reason: string): void {
    this.clearTimers();
    this.pendingSleepAfterPlayback = false;
    this.pendingStandbyAfterPlayback = false;
    this.transition("standby", "neutral", undefined, false, reason);

    // No ESP32/navegador, se ninguém interagir durante o tempo de standby, entra em modo soneca.
    // No PC Desktop (`alwaysStandby`), fica sempre em standby pronta para ouvir "Kiki" sem exigir toque!
    if (!this.alwaysStandby) {
      this.standbyTimer = setTimeout(() => {
        if (this.state === "standby") {
          this.enterSleeping("idle_timeout");
        }
      }, this.config.standbyTimeoutMs);
    }
  }

  private enterListening(followUp: boolean, reason: string): void {
    this.clearTimers();
    this.transition("listening", "curious", undefined, followUp, reason);

    // Sem fala na janela de continuação, ou sem sinal do cliente, retorna para standby
    if (followUp) {
      this.armListeningTimeout(this.config.followUpWindowMs, "follow_up_timeout");
    } else {
      this.armListeningTimeout(LISTENING_WATCHDOG_MS, "listening_timeout");
    }
  }

  private armListeningTimeout(delayMs: number, reason: string): void {
    this.followUpTimer = setTimeout(() => {
      if (this.state === "listening") this.enterStandby(reason);
    }, delayMs);
  }

  /** Segue a conversa se o cliente nunca avisar que terminou de falar. */
  private armPlaybackTimeout(text: string): void {
    if (this.playbackTimer) clearTimeout(this.playbackTimer);
    this.playbackTimer = setTimeout(
      () => this.handlePlaybackEnd(),
      PLAYBACK_WATCHDOG_BASE_MS + text.length * PLAYBACK_WATCHDOG_PER_CHAR_MS,
    );
  }

  private enterSleeping(reason: string): void {
    this.activeTurnId += 1;
    this.clearTimers();
    this.cancelActiveWork();
    this.confirmation.clear();
    this.pendingSleepAfterPlayback = false;
    // Ao dormir, solta a trava de personalidade mas mantém as 10 últimas mensagens
    this.brain.onSleep();
    this.transition("sleeping", "tired", undefined, false, reason);
  }

  private isTurnStale(turnId: number): boolean {
    return this.disposed || turnId !== this.activeTurnId;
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

  private cancelActiveWork(): void {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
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
    if (this.playbackTimer) {
      clearTimeout(this.playbackTimer);
      this.playbackTimer = null;
    }
  }

  /** Agenda um timer/lembrete proativo que faz a Kiki avisar o Didi quando o tempo acaba. */
  private scheduleProactiveTimer(delayMs: number, label: string): void {
    if (this.reminders) {
      this.reminders.schedule(delayMs, label, this.deviceId);
      return;
    }
    const handle = setTimeout(() => {
      this.scheduledTimers.delete(handle);
      void this.triggerTimerAlert([label], false);
    }, delayMs);
    this.scheduledTimers.add(handle);
  }

  private async triggerTimerAlert(labels: string[], late: boolean): Promise<void> {
    if (this.disposed) return;
    const what = labels.join("; ");
    const alertText = late
      ? `Ei Didi! Enquanto eu estava desconectada, passou a hora de: ${what}.`
      : `Ei Didi! O seu lembrete acabou: ${what}!`;

    this.activeTurnId += 1;
    const turnId = this.activeTurnId;
    this.clearTimers();
    this.cancelActiveWork();
    this.pendingSleepAfterPlayback = false;
    this.pendingStandbyAfterPlayback = false;
    this.transition("speaking", "surprised", "setting_timer", false, "timer_alert");
    this.emit({
      type: "assistant_text",
      text: alertText,
      mood: "surprised",
      mode: this.brain.currentMode,
      modeLocked: this.brain.modeLocked,
      activity: "setting_timer",
    });

    if (this.audioEnabled) {
      const willPlay = await this.speakOnClient(
        alertText,
        this.brain.currentMode,
        turnId,
      );
      if (this.isTurnStale(turnId) || willPlay) return;
    }

    if (!this.isTurnStale(turnId)) {
      this.enterListening(true, "timer_alert_follow_up");
    }
  }

  /** Deve ser chamado ao encerrar a conexão para evitar vazamento de timers/requests. */
  public dispose(): void {
    this.disposed = true;
    this.cancelActiveWork();
    this.clearTimers();
    this.confirmation.clear();
    this.unsubscribeReminders?.();
    this.unsubscribeReminders = null;
    for (const t of this.scheduledTimers) {
      clearTimeout(t);
    }
    this.scheduledTimers.clear();
  }
}
