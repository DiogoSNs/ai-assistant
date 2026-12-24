import { z } from "zod";
import type { GoogleAuthManager } from "../integrations/googleAuth.js";
import type { PcControlProvider } from "../integrations/pcControl.js";
import type { SmartHomeProvider } from "../integrations/smartHome.js";
import type { SpotifyAuthManager } from "../integrations/spotifyAuth.js";
import { AiProviderPreferenceSchema } from "../protocol/messages.js";
import { KIKI_VOICES } from "../voice/types.js";
import type { ToolDefinition } from "./types.js";

// ============================================================================
// Ferramentas de Auto-Conhecimento e Autoconfiguração da Kiki por Voz
// ============================================================================

export interface SelfConfigToolsDeps {
  hasTavilySearch: boolean;
  hasGeminiSearch: boolean;
  googleAuth?: GoogleAuthManager;
  spotifyAuth?: SpotifyAuthManager;
  smartHome?: SmartHomeProvider;
  pcControl?: PcControlProvider;
}

const VISUAL_MODE_LABELS = { hybrid: "híbrida", vector: "só vetorial", mochi: "só GIFs" };

const EmptyArgsSchema = z.object({});

const ConfigureKikiArgsSchema = z.object({
  aiProvider: AiProviderPreferenceSchema.optional(),
  voice: z.string().trim().min(2).optional(),
  frameMode: z.enum(["round", "fullscreen"]).optional(),
  visualMode: z.enum(["hybrid", "vector", "mochi"]).optional(),
  subtitles: z.boolean().optional(),
  talkButton: z.boolean().optional(),
});

/**
 * Cria ferramentas que dão à Kiki:
 * 1. `get_kiki_capabilities` — auto-conhecimento honesto e dinâmico do que está
 *    ativo agora (IAs, motores de busca, voz, cota mensal, contas conectadas e integrações);
 * 2. `configure_kiki` — autonomia segura para trocar IA, voz, moldura da tela,
 *    modo visual ou legendas quando o usuário pedir por voz.
 */
export function createSelfConfigTools(
  deps: SelfConfigToolsDeps,
): ToolDefinition<any>[] {
  const getCapabilitiesTool: ToolDefinition<z.infer<typeof EmptyArgsSchema>> = {
    name: "get_kiki_capabilities",
    description:
      "Consulta em tempo real tudo o que a Kiki consegue fazer, a que contas/integrações ela tem acesso agora, qual IA e qual voz estão ativas, quais motores de busca estão disponíveis (rápida via Tavily e profunda via Gemini) e quanto foi gasto da cota mensal de voz.",
    jsonSchema: {
      type: "object",
      properties: {},
      required: [],
    },
    argsSchema: EmptyArgsSchema,
    async execute(_args, ctx) {
      const self = ctx.getSelfStatus?.();
      const googleAccounts = deps.googleAuth?.listConnectedAccounts() ?? [];
      const spotify = deps.spotifyAuth?.getStatus();

      return JSON.stringify({
        ai: {
          preference: self?.aiProviderPreference ?? "auto",
          availableProviders: self?.availableAiProviders ?? [],
          canSwitchByVoice: Boolean(ctx.setAiProvider),
        },
        webSearch: {
          fastEngine: deps.hasTavilySearch ? "tavily" : null,
          deepEngine: deps.hasGeminiSearch ? "gemini-google-search" : null,
          guidance:
            "Usa Tavily para buscas simples/rápidas e Gemini Google Search para perguntas complexas, regulamentos, PDFs ou confirmação em vários sites (ou quando o usuário pedir pelo Gemini).",
        },
        voice: {
          currentVoice: self?.voice ?? "Sulafat",
          availableVoices:
            self?.availableVoices ?? KIKI_VOICES.map((v) => v.id),
          volumePercent: self?.volumePercent ?? 100,
          ttsCharsUsedThisMonth: self?.ttsCharsUsedThisMonth ?? null,
          ttsMaxMonthlyChars: self?.ttsMaxMonthlyChars ?? null,
          canSwitchByVoice: Boolean(ctx.setVoice),
        },
        integrations: {
          google: {
            connected: googleAccounts.length > 0,
            accounts: googleAccounts.map((a) => ({
              label: a.account,
              email: ctx.isGuest ? null : (a.email ?? null),
            })),
            capabilities:
              googleAccounts.length > 0
                ? ["Google Agenda (ler e criar eventos)", "Gmail (somente leitura)", "Google Tasks (ler e criar tarefas)"]
                : [],
          },
          spotify: {
            connected: Boolean(spotify?.connected),
            displayName: spotify?.displayName ?? null,
            embeddedPlayerAvailable: Boolean(spotify?.hasStreamingScope),
            capabilities: spotify?.connected
              ? ["tocar músicas/artistas/playlists", "pausar/pular/volume", "escolher dispositivo (PC, celular ou Kiki Mesa)", "adicionar em playlist"]
              : [],
          },
          smartHome: {
            available: Boolean(deps.smartHome),
            mode: deps.smartHome?.mode ?? "desligado",
            capabilities: !deps.smartHome
              ? []
              : deps.smartHome.mode === "phone-light"
                ? ["ligar/desligar a luz do quarto por Bluetooth, com a Kiki aberta no celular (sem brilho nem cor)", "cenas dormir (desliga) e cheguei (liga)"]
                : ["ligar/desligar luzes e dispositivos", "brilho e cores", "cenas prontas (dormir, foco, relaxar, cinema, festa)"],
          },
          pcControl: {
            available: Boolean(deps.pcControl?.isAvailable()),
            capabilities: deps.pcControl?.isAvailable()
              ? ["volume do PC (com histórico para voltar como estava)", "pausar/pular mídia", "abrir aplicativos", "fechar aplicativos ou a própria Kiki (com confirmação)", "bloquear tela ou desligar (com confirmação)"]
              : [],
          },
          otherBuiltIns: [
            "data e hora",
            "previsão do tempo (com cidade padrão ou GPS)",
            "timers e lembretes proativos",
            "memória de longo prazo (salvar/lembrar/apagar notas pessoais)",
            "5 modos de personalidade (Descontraída, Séria, Criativa, Foco, Tranquila)",
            "reconhecer a voz do dono e modo segurança (só responde a ele), em cada aparelho",
            "ajustar própria tela/moldura, modo visual e legendas por voz",
          ],
        },
      });
    },
  };

  const configureKikiTool: ToolDefinition<
    z.infer<typeof ConfigureKikiArgsSchema>
  > = {
    name: "configure_kiki",
    description:
      "Altera configurações da própria Kiki por comando de voz: trocar o cérebro/IA principal ('auto', 'groq' ou 'gemini'), trocar a voz dela (ex.: 'Sulafat', 'Leda', 'Aoede'), mudar a moldura da tela ('round' ou 'fullscreen'), mudar o modo visual ('hybrid', 'vector', 'mochi') ou ligar/desligar legendas.",
    jsonSchema: {
      type: "object",
      properties: {
        aiProvider: {
          type: "string",
          enum: ["auto", "groq", "gemini"],
          description:
            "Provedor de IA principal da conversa: 'auto' (Groq primeiro com backup Gemini), 'groq' ou 'gemini'.",
        },
        voice: {
          type: "string",
          description:
            "Nome da voz da Kiki (ex.: Sulafat, Leda, Callirrhoe, Autonoe, Laomedeia, Vindemiatrix, Erinome, Achernar, Pulcherrima, Gacrux).",
        },
        frameMode: {
          type: "string",
          enum: ["round", "fullscreen"],
          description: "Moldura da tela: 'round' (redonda) ou 'fullscreen' (tela cheia OLED).",
        },
        visualMode: {
          type: "string",
          enum: ["hybrid", "vector", "mochi"],
          description: "Modo visual em standby: 'hybrid', 'vector' ou 'mochi'.",
        },
        subtitles: {
          type: "boolean",
          description: "Liga (true) ou desliga (false) as legendas na tela da Kiki.",
        },
        talkButton: {
          type: "boolean",
          description:
            "Mostra (true) ou esconde (false) o botão de microfone na tela do celular. Escondido, a conversa é só por voz.",
        },
      },
      required: [],
    },
    argsSchema: ConfigureKikiArgsSchema,
    async execute(args, ctx) {
      const changes: string[] = [];
      const errors: string[] = [];

      if (args.aiProvider !== undefined) {
        if (ctx.setAiProvider) {
          const res = ctx.setAiProvider(args.aiProvider);
          if (res.ok) changes.push(res.message);
          else errors.push(res.message);
        } else {
          errors.push("Troca de IA não está disponível nesta sessão.");
        }
      }

      if (args.voice !== undefined) {
        if (ctx.setVoice) {
          const res = ctx.setVoice(args.voice);
          if (res.ok) changes.push(res.message);
          else errors.push(res.message);
        } else {
          errors.push("Troca de voz não está disponível nesta sessão.");
        }
      }

      if (
        args.frameMode !== undefined ||
        args.visualMode !== undefined ||
        args.subtitles !== undefined ||
        args.talkButton !== undefined
      ) {
        if (ctx.setUiConfig) {
          ctx.setUiConfig({
            ...(args.frameMode !== undefined ? { frameMode: args.frameMode } : {}),
            ...(args.visualMode !== undefined ? { visualMode: args.visualMode } : {}),
            ...(args.subtitles !== undefined ? { subtitles: args.subtitles } : {}),
            ...(args.talkButton !== undefined ? { talkButton: args.talkButton } : {}),
          });
          if (args.frameMode) {
            changes.push(
              args.frameMode === "round"
                ? "Tela colocada em moldura redonda."
                : "Tela cheia ativada.",
            );
          }
          if (args.visualMode) {
            changes.push(`Aparência alterada para ${VISUAL_MODE_LABELS[args.visualMode]}.`);
          }
          if (args.subtitles !== undefined) {
            changes.push(args.subtitles ? "Legendas ativadas." : "Legendas desativadas.");
          }
          if (args.talkButton !== undefined) {
            changes.push(
              args.talkButton
                ? "Botão de microfone do celular visível."
                : "Botão de microfone do celular escondido.",
            );
          }
        } else {
          errors.push("Controle visual da tela não está disponível nesta sessão.");
        }
      }

      if (changes.length === 0 && errors.length === 0) {
        return JSON.stringify({
          ok: false,
          message:
            "Nenhuma configuração foi especificada. Informe aiProvider, voice, frameMode, visualMode, subtitles ou talkButton.",
        });
      }

      return JSON.stringify({
        ok: errors.length === 0,
        changes,
        ...(errors.length > 0 ? { errors } : {}),
      });
    },
  };

  return [getCapabilitiesTool, configureKikiTool];
}
