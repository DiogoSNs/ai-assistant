import { z } from "zod";
import type { ToolDefinition } from "./types.js";

const VolumeArgsSchema = z
  .object({
    volumePercent: z.number().int().min(0).max(100).optional(),
    action: z.enum(["set", "up", "down", "mute", "max", "restore"]).optional(),
    step: z.number().int().min(5).max(50).default(20),
  })
  .refine(
    (data) => data.volumePercent !== undefined || data.action !== undefined,
    { message: "Informe volumePercent (0-100) ou action ('up', 'down', 'mute', 'max', 'restore')." },
  );

/**
 * Ferramenta que ajusta o volume da própria VOZ da Kiki (0% a 100%) na sessão ativa.
 * Emite o evento WebSocket `set_volume`, funcionando tanto no navegador (/voice e PWA)
 * quanto no futuro amplificador MAX98357A do hardware ESP32-S3 (Etapa 7).
 */
export const assistantVolumeTool: ToolDefinition<
  z.infer<typeof VolumeArgsSchema>
> = {
  name: "set_assistant_volume",
  description:
    "Ajusta o volume da PRÓPRIA VOZ da Kiki (não do Spotify nem do Windows). Use quando o Didi pedir 'fala mais baixo', 'aumenta seu volume', 'coloca seu volume em 50%', 'volta seu volume como estava' (action='restore') ou 'fica no mudo'.",
  jsonSchema: {
    type: "object",
    properties: {
      volumePercent: {
        type: "integer",
        description:
          "Volume exato da voz da Kiki de 0 a 100 (ex.: 50 para metade, 100 para máximo).",
      },
      action: {
        type: "string",
        description:
          "Ajuste relativo quando o usuário não falar número exato: 'up' (+20%), 'down' (-20%), 'mute' (0%), 'max' (100%) ou 'restore' (volta volume anterior).",
        enum: ["set", "up", "down", "mute", "max", "restore"],
      },
      step: {
        type: "integer",
        description:
          "Quanto aumentar ou diminuir em 'up'/'down' (padrão: 20).",
      },
    },
  },
  argsSchema: VolumeArgsSchema,

  async execute(args, ctx) {
    if (!ctx.setAssistantVolume) {
      throw new Error(
        "Controle de volume da voz não está disponível nesta sessão.",
      );
    }

    const current = ctx.currentVolumePercent ?? 100;
    let next = current;

    if (args.action === "restore") {
      if (ctx.previousVolumePercent === undefined) {
        throw new Error(
          "Ainda não mudei o volume da minha voz antes para voltar ao anterior.",
        );
      }
      next = ctx.previousVolumePercent;
    } else if (args.volumePercent !== undefined) {
      next = args.volumePercent;
    } else if (args.action === "up") {
      next = Math.min(100, current + args.step);
    } else if (args.action === "down") {
      next = Math.max(10, current - args.step);
    } else if (args.action === "mute") {
      next = 0;
    } else if (args.action === "max") {
      next = 100;
    }

    const clamped = Math.max(0, Math.min(100, Math.round(next)));
    ctx.setAssistantVolume(clamped);

    return JSON.stringify({
      ok: true,
      previousVolumePercent: current,
      volumePercent: clamped,
    });
  },
};
