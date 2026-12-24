import { Temper } from "./temper.js";
import type {
  AiProviderPreference,
  AssistantActivity,
  AssistantMood,
  PersonaMode,
  Speaker,
} from "../protocol/messages.js";
import type { ConfirmationManager } from "../tools/confirmationManager.js";
import type { ToolRegistry } from "../tools/registry.js";
import type {
  DeviceLocation,
  KikiSelfStatus,
  KikiUiConfigPatch,
} from "../tools/types.js";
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
import { describeSpeaker, dropOwnerName, isOwner, labelSpeech } from "./speaker.js";
import type { ChatMessage } from "./types.js";

const MAX_TOOL_ITERATIONS = 3;
const TOOL_TIMEOUT_MS = 10_000;

/** Fica por último porque é o que a IA mais respeita, e no meio da briga ela esquecia o formato. */
const REPLY_REMINDER = `

LEMBRETE FINAL: ao responder, devolva só o JSON {"text", "mood", "mode"}. Em "text" vai apenas o que sai da sua boca, em português.`;

export interface BrainServiceOptions {
  router: LLMRouter;
  profile?: UserProfile;
  memoryLimit?: number;
  /** Registro opcional de ferramentas (Bloco 3A/3B/3C e futuros servidores MCP). */
  tools?: ToolRegistry;
  timeZone?: string;
}

export interface RespondRuntimeOptions {
  /** Localização em tempo real do dispositivo (usada pelo clima/contexto). */
  location?: DeviceLocation;
  /** De quem é a voz. Sem conferência (texto digitado, por exemplo), presume o dono. */
  speaker?: Speaker;
  /** Callback disparado sempre que a Kiki acionar uma ferramenta com atividade visual. */
  onActivity?: (activity: AssistantActivity, toolName: string) => void;
  /** Callback para agendar timers/lembretes na sessão ativa. */
  scheduleTimer?: (delayMs: number, label: string) => void;
  /** Consulta e cancelamento de lembretes. */
  reminders?: {
    list: () => Array<{ id: string; label: string; dueAt: number }>;
    cancel: (id: string) => void;
  };
  /** Volume atual da voz da Kiki (0-100). */
  currentVolumePercent?: number;
  /** Volume anterior da voz da Kiki antes da última mudança. */
  previousVolumePercent?: number;
  /** Callback para ajustar o volume da voz da Kiki no dispositivo. */
  setAssistantVolume?: (volumePercent: number) => void;
  /** Gerenciador de confirmação de ações críticas da sessão. */
  confirmation?: ConfirmationManager;
  /** Preferência de provedor de IA da sessão ("auto" | "groq" | "gemini"). */
  preferredAiProvider?: AiProviderPreference;
  /** Consulta o estado real da Kiki na sessão (para get_kiki_capabilities). */
  getSelfStatus?: () => KikiSelfStatus;
  /** Troca o provedor de IA preferido da sessão por voz. */
  setAiProvider?: (provider: AiProviderPreference) => {
    ok: boolean;
    activeOrder: string[];
    message: string;
  };
  /** Troca a voz TTS da Kiki na sessão por voz. */
  setVoice?: (voice: string) => {
    ok: boolean;
    voice: string;
    message: string;
  };
  /** Ajusta moldura, modo visual ou legendas no Corpo Virtual por voz. */
  setUiConfig?: (patch: KikiUiConfigPatch) => void;
  /** Sinal de cancelamento do turno (ex.: usuário interrompeu ou mandou dormir). */
  signal?: AbortSignal;
}

export interface BrainTurnResult {
  text: string;
  mood: AssistantMood;
  mode: PersonaMode;
  modeLocked: boolean;
  activity?: AssistantActivity;
  toolsUsed: string[];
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
 * - Loop de Tool Calling (máx. 3 iterações) com feedback de `activity` em tempo real;
 * - Chamada resiliente ao LLMRouter (Groq -> Gemini).
 */
export class BrainService {
  public currentMode: PersonaMode = DEFAULT_PERSONA_MODE;
  public modeLocked = false;
  public lastMood: AssistantMood = "neutral";

  private readonly router: LLMRouter;
  private readonly profile: UserProfile;
  private readonly memory: ConversationMemory;
  /** Conversa das visitas, separada para uma não ouvir o que foi dito ao dono. */
  private readonly guestMemory: ConversationMemory;
  private readonly tools?: ToolRegistry;
  private readonly timeZone: string;
  private readonly temper = new Temper();

  constructor(options: BrainServiceOptions) {
    this.router = options.router;
    this.profile = options.profile ?? DEFAULT_USER_PROFILE;
    this.memory = new ConversationMemory(options.memoryLimit);
    this.guestMemory = new ConversationMemory(options.memoryLimit);
    this.tools = options.tools;
    this.timeZone = options.timeZone ?? "America/Sao_Paulo";
  }

  /**
   * Chamado quando a Kiki entra em 'sleeping'.
   * Solta a trava de personalidade e volta ao modo padrão ('playful'),
   * MAS preserva a janela recente de 10 mensagens para continuidade ao acordar.
   */
  public onSleep(): void {
    this.currentMode = DEFAULT_PERSONA_MODE;
    this.modeLocked = false;
    this.lastMood = "neutral";
    this.temper.calmDown();
  }

  /** Está no meio de uma briga com o usuário. */
  public get isFuming(): boolean {
    return this.temper.isFuming;
  }

  /** Ajusta uma fala a quem vai ouvi-la: o nome do dono é só dele. */
  public addressTo(speaker: Speaker | undefined, text: string): string {
    return isOwner(speaker) ? text : dropOwnerName(text, this.profile);
  }

  /** Quantidade atual de mensagens guardadas na memória recente. */
  public getMemorySize(): number {
    return this.memory.size();
  }

  /** Lista os provedores de IA configurados no roteador. */
  public getAvailableProviders(): string[] {
    return this.router.getAvailableProviders();
  }

  /** Processa uma fala do usuário, executando ferramentas se a IA solicitar. */
  public async respond(
    userText: string,
    runtime: RespondRuntimeOptions = {},
  ): Promise<BrainTurnResult> {
    // Uma nova fala do usuário libera a confirmação de ações pedidas em falas anteriores
    const isGuest = !isOwner(runtime.speaker);
    const memory = isGuest ? this.guestMemory : this.memory;
    if (!isGuest) runtime.confirmation?.beginTurn();

    // 1. Verifica comando explícito de limpeza de memória ("kiki apagar / esquecer isso / nova conversa")
    if (isClearMemoryCommand(userText)) {
      memory.clear();
      return {
        text: this.addressTo(
          runtime.speaker,
          `Pronto, ${this.profile.nickname}! Apaguei nossa conversa recente. Pode mandar o próximo assunto!`,
        ),
        mood: "happy",
        mode: this.currentMode,
        modeLocked: this.modeLocked,
        toolsUsed: [],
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

    this.temper.hear(userText);

    // 3. Monta o histórico completo (System Prompt + 10 últimas mensagens + fala atual)
    const pendingDesc = isGuest ? null : runtime.confirmation?.getPendingDescription();
    const pendingSafetyNotice = pendingDesc
      ? `\n\nAÇÃO CRÍTICA PENDENTE DE CONFIRMAÇÃO: "${pendingDesc}".\nSe o usuário concordar ("sim", "pode fazer", "confirmo", "vai"), chame OBRIGATORIAMENTE a ferramenta confirm_sensitive_action com approve=true (NÃO chame a ferramenta original novamente!). Se ele recusar ("não", "cancela"), chame confirm_sensitive_action com approve=false.`
      : "";

    const systemPrompt =
      buildSystemPrompt({
        profile: this.profile,
        currentMode: this.currentMode,
        modeLocked: this.modeLocked,
        lastMood: this.lastMood,
        timeZone: this.timeZone,
        isGuest,
      }) +
      this.temper.describe(this.currentMode, this.modeLocked) +
      describeSpeaker(runtime.speaker, this.profile) +
      pendingSafetyNotice +
      REPLY_REMINDER;

    const labeledText = labelSpeech(runtime.speaker, userText, this.profile);
    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      ...memory.getHistory(),
      { role: "user", content: labeledText },
    ];

    const toolSpecs = this.tools?.hasTools() ? this.tools.getSpecs({ isGuest }) : undefined;
    const defaultCity = [
      this.profile.location?.city,
      this.profile.location?.state,
    ]
      .filter(Boolean)
      .join(", ");

    const toolsUsed: string[] = [];
    let lastActivity: AssistantActivity | undefined;
    let totalLatencyMs = 0;
    let lastProvider = "unknown";

    // 4. Loop de agente (etapa 0 permite chamar 1 ou mais ferramentas em paralelo;
    //    etapa 1 sintetiza a resposta final em JSON estrito sem risco de tool falsa "json")
    for (let step = 0; step <= MAX_TOOL_ITERATIONS; step++) {
      const canCallTools = Boolean(toolSpecs && step === 0);
      const generation = await this.router.generate(
        messages,
        canCallTools ? toolSpecs : undefined,
        runtime.signal,
        runtime.preferredAiProvider,
      );

      totalLatencyMs += generation.latencyMs;
      lastProvider = generation.provider;

      if (generation.output.kind === "reply") {
        const reply = generation.output.reply;

        // Atualiza o modo automaticamente se NÃO estiver travado pelo usuário
        if (!this.modeLocked && reply.mode) {
          this.currentMode = reply.mode;
        }

        // Registra apenas o turno final na memória deslizante (mantém no máximo 10 mensagens)
        const text = this.addressTo(runtime.speaker, reply.text);
        memory.add("user", labeledText);
        const mood = this.temper.matchMood(reply.mood);
        // No formato pedido: vendo as próprias falas em texto solto, a IA passava a responder assim
        memory.add("assistant", JSON.stringify({ text, mood, mode: this.currentMode }));
        this.lastMood = mood;

        return {
          text,
          mood,
          mode: this.currentMode,
          modeLocked: this.modeLocked,
          activity: lastActivity,
          toolsUsed,
          provider: lastProvider,
          latencyMs: totalLatencyMs,
        };
      }

      // Modelo pediu para executar uma ou mais ferramentas -> executa em paralelo!
      const toolCalls = generation.output.toolCalls;
      messages.push({
        role: "assistant",
        content: generation.output.assistantText ?? "",
        toolCalls,
      });

      const toolResults = await Promise.all(
        toolCalls.map(async (call) => {
          toolsUsed.push(call.name);
          const activity = this.tools?.getActivity(call.name);
          if (activity) {
            lastActivity = activity;
            runtime.onActivity?.(activity, call.name);
          }

          const timeoutController = new AbortController();
          const timer = setTimeout(
            () => timeoutController.abort(),
            TOOL_TIMEOUT_MS,
          );
          const toolSignal = runtime.signal
            ? AbortSignal.any([timeoutController.signal, runtime.signal])
            : timeoutController.signal;

          try {
            const content = this.tools
              ? await this.tools.execute(call, {
                  location: runtime.location,
                  defaultCity: defaultCity || undefined,
                  timeZone: this.timeZone,
                  scheduleTimer: runtime.scheduleTimer,
                  reminders: runtime.reminders,
                  currentVolumePercent: runtime.currentVolumePercent,
                  previousVolumePercent: runtime.previousVolumePercent,
                  setAssistantVolume: runtime.setAssistantVolume,
                  confirmation: runtime.confirmation,
                  isGuest,
                  getSelfStatus: runtime.getSelfStatus,
                  setAiProvider: runtime.setAiProvider,
                  setVoice: runtime.setVoice,
                  setUiConfig: runtime.setUiConfig,
                  signal: toolSignal,
                })
              : JSON.stringify({ error: "Nenhuma ferramenta registrada." });
            return { call, content };
          } finally {
            clearTimeout(timer);
          }
        }),
      );

      if (runtime.signal?.aborted) {
        const abortErr = new Error("Turno cancelado durante execução de ferramentas.");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      for (const { call, content } of toolResults) {
        messages.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content,
        });
      }
    }

    throw new Error("Limite máximo de chamadas de ferramentas atingido.");
  }

  /** Retorna o rótulo amigável do modo atual (útil para logs/CLI). */
  public getCurrentModeLabel(): string {
    return PERSONA_MODES[this.currentMode].label;
  }
}
