import { z } from "zod";

/**
 * Contrato oficial de comunicação WebSocket (Corpo <-> Cérebro).
 *
 * Princípio "Contract-First": este arquivo é a única fonte de verdade.
 * O Zod valida todas as mensagens em tempo de execução e gera os tipos
 * TypeScript automaticamente, garantindo segurança entre simulador, ESP32 e backend.
 */
export const PROTOCOL_VERSION = 1 as const;

// ============================================================================
// Domínios do Assistente (Estado, Atividade, Humor e Personalidade)
// ============================================================================

/**
 * Ciclo de vida operacional do dispositivo (máquina de estados finita).
 * O dispositivo ocupa apenas um estado por vez.
 */
export const AssistantStateSchema = z.enum([
  "sleeping", // Modo soneca / economia de bateria (acorda via toque 'wake')
  "standby", // Acordado na mesa, ouvindo localmente apenas a palavra-chave
  "listening", // Captando fala do usuário (após palavra-chave ou janela de 5s)
  "thinking", // Processando na IA ou executando ferramenta (pode trazer 'activity')
  "speaking", // Reproduzindo resposta (aceita 'interrupt' / barge-in)
  "error", // Falha temporária; retorna para standby após feedback
]);
export type AssistantState = z.infer<typeof AssistantStateSchema>;

/**
 * Atividade opcional exibida durante o estado 'thinking' para enriquecer
 * o feedback visual da carinha (ex.: pesquisando na web ou lendo e-mail).
 */
export const AssistantActivitySchema = z.enum([
  "searching_web",
  "checking_weather",
  "setting_timer",
  "reading_email",
  "checking_calendar",
  "checking_tasks",
  "controlling_music",
  "smart_home",
]);
export type AssistantActivity = z.infer<typeof AssistantActivitySchema>;

/**
 * Emoção / expressão facial do assistente, independente do estado operacional.
 * Organizada em escalas emocionais (ADR #006) para animações ricas e humanas.
 */
export const AssistantMoodSchema = z.enum([
  "neutral",
  "happy",
  "laughing",
  "loving",
  "kissy",
  "cool",
  "curious",
  "focused",
  "surprised",
  "shocked",
  "confused",
  "embarrassed",
  "silly",
  "winking",
  "sad",
  "crying",
  "angry",
  "furious",
  "eyeroll",
  "tired",
]);
export type AssistantMood = z.infer<typeof AssistantMoodSchema>;

/** De quem é a voz, segundo o aparelho: do dono, de outra pessoa, ou não deu para saber. */
export const SpeakerSchema = z.enum(["owner", "other", "unsure"]);
export type Speaker = z.infer<typeof SpeakerSchema>;

/**
 * Para que serve a voz neste aparelho: nada (`off`), saber quando é o dono (`recognize`)
 * ou só responder a ele, o "modo segurança" (`owner_only`).
 */
export const VoiceModeSchema = z.enum(["off", "recognize", "owner_only"]);
export type VoiceMode = z.infer<typeof VoiceModeSchema>;

/** Preferência de provedor de IA na sessão (autonomia de voz da Kiki). */
export const AiProviderPreferenceSchema = z.enum(["auto", "groq", "gemini"]);
export type AiProviderPreference = z.infer<typeof AiProviderPreferenceSchema>;

/** Identifica qual tipo de "Corpo" está conectado ao Cérebro. */
export const ClientTypeSchema = z.enum(["simulator", "esp32", "cli"]);
export type ClientType = z.infer<typeof ClientTypeSchema>;

/** Modos de personalidade adaptativa da Kiki (ADR #002). */
export const PersonaModeSchema = z.enum([
  "playful", // Padrão: descontraída, natural, piadas só quando surgir brecha
  "serious", // Calma, organizada, confiante e objetiva (assuntos importantes)
  "creative", // Curiosa e colaborativa para brainstorming e ideias de projetos
  "focus", // Ultra-direta (1 frase curta, só fatos e ações)
  "chill", // Tranquila, acolhedora e empática (ritmo leve)
]);
export type PersonaMode = z.infer<typeof PersonaModeSchema>;

/** Comandos suportados pela ponte segura Cérebro (Nuvem) -> PC Desktop Windows. */
export const PcBridgeCommandSchema = z.enum([
  "get_status",
  "set_volume",
  "adjust_volume",
  "restore_volume",
  "set_mute",
  "media_control",
  "open_app",
  "close_app",
  "quit_kiki",
  "lock",
  "sleep",
  "shutdown",
]);
export type PcBridgeCommand = z.infer<typeof PcBridgeCommandSchema>;

/** Opção de voz disponível para síntese TTS. */
export const VoiceOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
});

// ============================================================================
// Mensagens: Cliente (Corpo) -> Servidor (Cérebro)
// ============================================================================

export const ClientMessageSchema = z.discriminatedUnion("type", [
  /** Handshake inicial obrigatório para registrar o dispositivo na sessão. */
  z.object({
    type: z.literal("hello"),
    deviceId: z.string().min(1),
    clientType: ClientTypeSchema,
    protocolVersion: z.literal(PROTOCOL_VERSION),
    capabilities: z
      .object({
        audio: z.boolean().optional(),
        pcControl: z.boolean().optional(),
        alwaysStandby: z.boolean().optional(),
        /** O app Android consegue acionar a luz do quarto por Bluetooth. */
        lightControl: z.boolean().optional(),
      })
      .optional(),
  }),

  /** Keep-alive para checar latência e manter o túnel WebSocket ativo. */
  z.object({
    type: z.literal("ping"),
    ts: z.number().optional(),
  }),

  /** Toque/botão físico ou virtual para tirar o assistente de 'sleeping'. */
  z.object({
    type: z.literal("wake"),
  }),

  /** Coloca o assistente explicitamente em modo soneca ('sleeping'). */
  z.object({
    type: z.literal("sleep"),
    reason: z.enum(["user_command", "idle_timeout", "manual"]).optional(),
  }),

  /** Disparado pelo cliente quando a palavra-chave é reconhecida em 'standby'. */
  z.object({
    type: z.literal("wake_word"),
    keyword: z.string().min(1).optional(),
  }),

  /** Avisa o servidor que o usuário começou a falar (cancela o timer de 5s). */
  z.object({
    type: z.literal("speech_start"),
  }),

  /** Sinaliza o fim da captura de voz ou expiração da janela de escuta. */
  z.object({
    type: z.literal("listen_stop"),
    reason: z
      .enum([
        "speech_end",
        "follow_up_timeout",
        "no_speech_timeout",
        "max_recording_timeout",
        "mic_unavailable",
        "tap_cancel",
        "manual",
      ])
      .optional(),
  }),

  /** Entrada textual do usuário (usada em testes, CLI, fallback ou frase com wake word). */
  z.object({
    type: z.literal("user_text"),
    text: z.string().trim().min(1).max(4_000),
    /** Só vem quando o texto foi ditado e o aparelho sabe conferir vozes. */
    speaker: SpeakerSchema.optional(),
  }),

  /** Áudio gravado da fala do usuário (Base64) para transcrição STT no backend. */
  z.object({
    type: z.literal("user_audio"),
    audioBase64: z.string().min(1).max(10_000_000),
    mimeType: z.string().default("audio/webm"),
    /** Número desta conferência de voz: o resultado chega depois, em `speaker`. */
    voiceCheck: z.number().int().nonnegative().optional(),
  }),

  /** Resultado da conferência de voz, feita no aparelho enquanto a fala é transcrita. */
  z.object({
    type: z.literal("speaker"),
    voiceCheck: z.number().int().nonnegative(),
    who: SpeakerSchema,
  }),

  /** O aparelho já conhece a voz do dono? Sem isso o modo segurança não pode ser ligado. */
  z.object({
    type: z.literal("voice_id_status"),
    taught: z.boolean(),
  }),

  /** Troca o uso da voz pelo menu. Sair do modo segurança por aqui exige o PIN. */
  z.object({
    type: z.literal("set_voice_mode"),
    mode: VoiceModeSchema,
    pin: z.string().trim().max(64).optional(),
  }),

  /** Avisa que o alto-falante terminou de tocar a resposta (inicia a janela de 5s). */
  z.object({
    type: z.literal("playback_end"),
  }),

  /** Altera a voz TTS ativa da sessão em tempo real. */
  z.object({
    type: z.literal("set_voice"),
    voice: z.string().min(1),
  }),

  /** Informa a localização atual do dispositivo (usada em clima e contexto local). */
  z.object({
    type: z.literal("set_location"),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    city: z.string().trim().min(1).optional(),
  }),

  /** Interrupção da fala do assistente pelo usuário (barge-in). */
  z.object({
    type: z.literal("interrupt"),
  }),

  /** Resposta do app Desktop Windows para um comando de controle do PC enviado pela nuvem. */
  z.object({
    type: z.literal("pc_command_result"),
    requestId: z.string().min(1),
    ok: z.boolean(),
    data: z.record(z.string(), z.unknown()).optional(),
    error: z.string().optional(),
  }),

  /** Resposta do app Android: `ok` significa que a lâmpada confirmou o comando. */
  z.object({
    type: z.literal("light_command_result"),
    requestId: z.string().min(1),
    ok: z.boolean(),
    error: z.string().optional(),
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// ============================================================================
// Mensagens: Servidor (Cérebro) -> Cliente (Corpo)
// ============================================================================

export const ServerMessageSchema = z.discriminatedUnion("type", [
  /** Resposta ao 'hello' com o ID da sessão, estado inicial, tempos e vozes. */
  z.object({
    type: z.literal("welcome"),
    sessionId: z.string(),
    protocolVersion: z.literal(PROTOCOL_VERSION),
    state: AssistantStateSchema,
    mood: AssistantMoodSchema,
    voice: z.string(),
    availableVoices: z.array(VoiceOptionSchema),
    voiceMode: VoiceModeSchema,
    config: z.object({
      followUpWindowMs: z.number().int().positive(),
      standbyTimeoutMs: z.number().int().positive(),
    }),
  }),

  /** Resposta ao 'ping' com timestamp do servidor. */
  z.object({
    type: z.literal("pong"),
    ts: z.number().optional(),
    serverTs: z.number(),
  }),

  /** Notifica o Corpo sobre qualquer mudança de estado, humor, modo ou atividade. */
  z.object({
    type: z.literal("state"),
    state: AssistantStateSchema,
    mood: AssistantMoodSchema,
    mode: PersonaModeSchema.optional(),
    modeLocked: z.boolean().optional(),
    activity: AssistantActivitySchema.optional(),
    followUp: z.boolean().optional(),
    reason: z.string().optional(),
  }),

  /** Texto transcrito pelo STT a partir do áudio enviado pelo usuário. */
  z.object({
    type: z.literal("transcript"),
    text: z.string(),
  }),

  /** Texto gerado pelo assistente acompanhado do humor e modo para sincronizar a carinha. */
  z.object({
    type: z.literal("assistant_text"),
    text: z.string(),
    mood: AssistantMoodSchema,
    mode: PersonaModeSchema.optional(),
    modeLocked: z.boolean().optional(),
    activity: AssistantActivitySchema.optional(),
  }),

  /** Áudio sintetizado (TTS) da resposta da Kiki para reprodução no dispositivo. */
  z.object({
    type: z.literal("assistant_audio"),
    audioBase64: z.string(),
    mimeType: z.string(),
    voice: z.string(),
  }),

  /** Ajusta o volume da voz da Kiki no dispositivo (navegador hoje -> ESP32 MAX98357A na Etapa 7). */
  z.object({
    type: z.literal("set_volume"),
    volumePercent: z.number().int().min(0).max(100),
  }),

  /** Aplica ajustes visuais/UI no Corpo Virtual por comando de voz da Kiki. */
  z.object({
    type: z.literal("ui_config"),
    frameMode: z.enum(["round", "fullscreen"]).optional(),
    visualMode: z.enum(["hybrid", "vector", "mochi"]).optional(),
    subtitles: z.boolean().optional(),
    talkButton: z.boolean().optional(),
  }),

  /** Como a voz está sendo usada neste aparelho; `error` explica por que a troca não valeu. */
  z.object({
    type: z.literal("voice_mode"),
    mode: VoiceModeSchema,
    error: z.string().optional(),
  }),

  /** Envia um comando de controle local do PC Windows para o app Desktop conectado. */
  z.object({
    type: z.literal("pc_command"),
    requestId: z.string().min(1),
    command: PcBridgeCommandSchema,
    args: z.record(z.string(), z.unknown()).optional(),
  }),

  /** Pede ao app Android para ligar ou desligar a luz do quarto por Bluetooth. */
  z.object({
    type: z.literal("light_command"),
    requestId: z.string().min(1),
    on: z.boolean(),
  }),

  /** Erro estruturado para evitar quedas silenciosas ou mensagens inválidas. */
  z.object({
    type: z.literal("error"),
    code: z.string(),
    message: z.string(),
  }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
