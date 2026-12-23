import { z } from "zod";
import type { PcControlProvider } from "../integrations/pcControl.js";
import type { ToolDefinition } from "./types.js";

const PcControlArgsSchema = z.object({
  action: z.enum([
    "get_volume",
    "set_volume",
    "volume_up",
    "volume_down",
    "restore_volume",
    "mute",
    "unmute",
    "media_play_pause",
    "media_next",
    "media_previous",
    "open_app",
    "close_app",
    "close_kiki",
    "lock",
    "sleep",
    "shutdown",
  ]),
  volumePercent: z.number().int().min(0).max(100).optional(),
  step: z.number().int().min(5).max(50).default(15),
  appName: z.string().trim().min(1).max(60).optional(),
});

/**
 * Ferramenta de controle do PC Windows (volume master, mudo, mídia geral e energia).
 * Ações críticas (`close_app`, `close_kiki`, `lock`, `sleep`, `shutdown`) SEMPRE exigem confirmação verbal
 * antes de executar (hierarquia de segurança inspirada no OpenUltron).
 */
export function createPcControlTool(
  pc: PcControlProvider,
): ToolDefinition<z.infer<typeof PcControlArgsSchema>> {
  return {
    name: "pc_control",
    description:
      "Controla o computador/notebook Windows do Didi: ler/mudar/restaurar volume do Windows (use restore_volume quando ele pedir 'volta o volume como estava antes'), mutar/desmutar, pausar/retomar/avançar mídia geral (YouTube/vídeos), abrir aplicativos (Spotify, Chrome, Edge, VS Code, Discord, WhatsApp, Calculadora, Bloco de Notas, Explorador, Terminal, YouTube), fechar esses mesmos aplicativos (close_app), fechar a própria Kiki no computador (close_kiki, quando ele disser 'fecha a Kiki', 'pode se fechar' ou 'fecha você'), bloquear tela (lock), suspender (sleep) ou desligar (shutdown). Ações críticas (close_app/close_kiki/lock/sleep/shutdown) pedem confirmação automática.",
    activity: "smart_home",
    jsonSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description: "Ação desejada no computador/notebook.",
          enum: [
            "get_volume",
            "set_volume",
            "volume_up",
            "volume_down",
            "restore_volume",
            "mute",
            "unmute",
            "media_play_pause",
            "media_next",
            "media_previous",
            "open_app",
            "close_app",
            "close_kiki",
            "lock",
            "sleep",
            "shutdown",
          ],
        },
        volumePercent: {
          type: "integer",
          description:
            "Volume exato do Windows de 0 a 100 (usado em action='set_volume').",
        },
        step: {
          type: "integer",
          description:
            "Quanto subir ou baixar em 'volume_up'/'volume_down' (padrão: 15).",
        },
        appName: {
          type: "string",
          description:
            "Nome do aplicativo quando action='open_app' ou 'close_app' (ex.: 'spotify', 'vscode', 'chrome', 'discord', 'whatsapp', 'calculadora', 'youtube').",
        },
      },
      required: ["action"],
    },
    argsSchema: PcControlArgsSchema,

    async execute(args, ctx) {
      if (!pc.isAvailable()) {
        throw new Error(
          "Controle local do computador não está disponível neste ambiente.",
        );
      }

      const closeKiki = async () => {
        if (!pc.quitKiki) {
          throw new Error("Só dá para fechar a Kiki por voz no app do PC.");
        }
        const quit = async () =>
          JSON.stringify({
            ...(await pc.quitKiki!()),
            instruction:
              "A Kiki vai fechar assim que terminar de falar. Despeça-se em uma frase curta e carinhosa, sem fazer perguntas.",
          });
        return ctx.confirmation
          ? JSON.stringify(ctx.confirmation.request("fechar a Kiki no computador", quit))
          : quit();
      };

      switch (args.action) {
        case "get_volume":
          return JSON.stringify(await pc.getAudioStatus());

        case "set_volume":
          return JSON.stringify(await pc.setVolume(args.volumePercent ?? 50));

        case "volume_up":
          return JSON.stringify(await pc.adjustVolume(args.step));

        case "volume_down":
          return JSON.stringify(await pc.adjustVolume(-args.step));

        case "restore_volume":
          return JSON.stringify(await pc.restoreVolume());

        case "mute":
          return JSON.stringify(await pc.setMute(true));

        case "unmute":
          return JSON.stringify(await pc.setMute(false));

        case "media_play_pause":
          return JSON.stringify(await pc.mediaControl("play_pause"));

        case "media_next":
          return JSON.stringify(await pc.mediaControl("next"));

        case "media_previous":
          return JSON.stringify(await pc.mediaControl("previous"));

        case "open_app": {
          if (!pc.openApp) {
            throw new Error(
              "Abrir aplicativos não é suportado pelo conector de PC atual.",
            );
          }
          if (!args.appName) {
            throw new Error("Informe o nome do aplicativo em appName.");
          }
          return JSON.stringify(await pc.openApp(args.appName));
        }

        case "close_app": {
          const { appName } = args;
          if (!appName) {
            throw new Error("Informe o nome do aplicativo em appName.");
          }
          if (/^(?:a\s+)?kiki$/i.test(appName)) return closeKiki();
          if (!pc.closeApp) {
            throw new Error("Fechar aplicativos só funciona com o app da Kiki aberto no PC.");
          }
          const close = async () => JSON.stringify(await pc.closeApp!(appName));
          return ctx.confirmation
            ? JSON.stringify(ctx.confirmation.request(`fechar o aplicativo ${appName}`, close))
            : close();
        }

        case "close_kiki":
          return closeKiki();

        case "lock":
          if (ctx.confirmation) {
            return JSON.stringify(
              ctx.confirmation.request("bloquear a tela do computador", async () =>
                JSON.stringify(await pc.lockScreen()),
              ),
            );
          }
          return JSON.stringify(await pc.lockScreen());

        case "sleep":
          if (ctx.confirmation) {
            return JSON.stringify(
              ctx.confirmation.request("colocar o computador em suspensão", async () =>
                JSON.stringify(await pc.sleepPc()),
              ),
            );
          }
          return JSON.stringify(await pc.sleepPc());

        case "shutdown":
          if (ctx.confirmation) {
            return JSON.stringify(
              ctx.confirmation.request("desligar o computador", async () =>
                JSON.stringify(await pc.shutdownPc()),
              ),
            );
          }
          return JSON.stringify(await pc.shutdownPc());
      }
    },
  };
}
