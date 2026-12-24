import type { z } from "zod";
import type {
  AiProviderPreference,
  AssistantActivity,
} from "../protocol/messages.js";
import type { ConfirmationManager } from "./confirmationManager.js";

// ============================================================================
// Tipos do Motor de Ferramentas (Tool Calling / base pronta para MCP)
// ============================================================================

/** Coordenadas/cidade atuais informadas pelo dispositivo (navegador ou Cloudflare). */
export interface DeviceLocation {
  latitude: number;
  longitude: number;
  city?: string;
}

/** Patch de preferências visuais do Corpo Virtual controlado por voz. */
export interface KikiUiConfigPatch {
  frameMode?: "round" | "fullscreen";
  visualMode?: "hybrid" | "vector" | "mochi";
  subtitles?: boolean;
  /** Botão de microfone que aparece no celular. */
  talkButton?: boolean;
}

/** Estado atual da própria Kiki na sessão (para auto-conhecimento honesto). */
export interface KikiSelfStatus {
  aiProviderPreference: AiProviderPreference;
  availableAiProviders: string[];
  voice: string;
  availableVoices: string[];
  volumePercent: number;
  ttsCharsUsedThisMonth?: number;
  ttsMaxMonthlyChars?: number;
}

/** Contexto de execução injetado em cada ferramenta durante uma conversa. */
export interface ToolExecutionContext {
  /** Localização em tempo real do dispositivo (se disponível). */
  location?: DeviceLocation;
  /** Cidade padrão do perfil local (profile.json) usada como fallback. */
  defaultCity?: string;
  /** Fuso horário IANA (padrão: "America/Sao_Paulo"). */
  timeZone: string;
  /** Agenda um timer/lembrete proativo na sessão ativa. */
  scheduleTimer?: (delayMs: number, label: string) => void;
  /** Consulta e cancela o que foi agendado. */
  reminders?: {
    list: () => Array<{ id: string; label: string; dueAt: number }>;
    cancel: (id: string) => void;
  };
  /** Volume atual da voz da Kiki na sessão (0 a 100). */
  currentVolumePercent?: number;
  /** Volume anterior da voz da Kiki antes da última mudança (para "volta como estava"). */
  previousVolumePercent?: number;
  /** Ajusta o volume da voz da Kiki no dispositivo conectado (0 a 100). */
  setAssistantVolume?: (volumePercent: number) => void;
  /** Gerenciador de confirmação de segurança para ações críticas da sessão. */
  confirmation?: ConfirmationManager;
  /** Quem fala não é o dono (ou não foi reconhecido). */
  isGuest?: boolean;
  /** Consulta estado real da Kiki na sessão (IA, voz, cota TTS, volume). */
  getSelfStatus?: () => KikiSelfStatus;
  /** Troca o provedor de IA preferido da sessão ("auto" | "groq" | "gemini"). */
  setAiProvider?: (provider: AiProviderPreference) => {
    ok: boolean;
    activeOrder: string[];
    message: string;
  };
  /** Troca a voz TTS da Kiki na sessão ativa. */
  setVoice?: (voice: string) => {
    ok: boolean;
    voice: string;
    message: string;
  };
  /** Ajusta configurações visuais do Corpo Virtual (moldura, modo visual, legendas). */
  setUiConfig?: (patch: KikiUiConfigPatch) => void;
  /** AbortSignal de timeout/cancelamento. */
  signal: AbortSignal;
}

/** Schema JSON simplificado enviado aos provedores de LLM (Groq / Gemini). */
export interface ToolJsonSchema {
  type: "object";
  properties: Record<
    string,
    {
      type: "string" | "number" | "integer" | "boolean";
      description: string;
      enum?: string[];
    }
  >;
  required?: string[];
}

/** Definição de uma ferramenta plugável na Kiki. */
export interface ToolDefinition<TArgs = Record<string, unknown>> {
  readonly name: string;
  readonly description: string;
  /** Atividade opcional emitida no WebSocket enquanto a ferramenta executa. */
  readonly activity?: AssistantActivity;
  /** Mostra ou muda algo pessoal do dono: não existe para visitas. */
  readonly ownerOnly?: boolean;
  /** Schema JSON enviado ao modelo para decidir argumentos. */
  readonly jsonSchema: ToolJsonSchema;
  /** Schema Zod usado para validar argumentos antes da execução real. */
  readonly argsSchema: z.ZodType<TArgs>;
  execute(args: TArgs, ctx: ToolExecutionContext): Promise<string>;
}

/** Declaração resumida de ferramenta enviada aos LLMProviders. */
export interface LLMToolSpec {
  name: string;
  description: string;
  parameters: ToolJsonSchema;
}

/** Pedido de execução de ferramenta retornado pela LLM. */
export interface LLMToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Assinatura de raciocínio preservada para modelos Gemini 3.x com Tool Calling. */
  thoughtSignature?: string;
}
