import { z } from "zod";
import type { ToolDefinition } from "./types.js";

const TimerArgsSchema = z.object({
  seconds: z.number().int().min(1).max(24 * 60 * 60),
  label: z.string().trim().min(1).max(120).default("Timer concluído"),
});

/**
 * Ferramenta de Timer / Lembrete rápido na mesa (ex.: Pomodoro, cozinha, pausas).
 * Quando o tempo acaba, a sessão avisa o Didi proativamente em texto e voz.
 */
export const timerTool: ToolDefinition<z.infer<typeof TimerArgsSchema>> = {
  name: "set_timer",
  description:
    "Agenda um timer ou lembrete rápido em segundos (converta minutos/horas para segundos). Use quando o usuário pedir 'coloca um timer de X minutos' ou 'me lembra em X minutos'.",
  activity: "setting_timer",
  jsonSchema: {
    type: "object",
    properties: {
      seconds: {
        type: "integer",
        description:
          "Duração do timer em segundos (ex.: 10 minutos = 600, 30 segundos = 30).",
      },
      label: {
        type: "string",
        description:
          "Motivo ou nome curto do lembrete (ex.: 'Pomodoro', 'Tirar comida do forno').",
      },
    },
    required: ["seconds"],
  },
  argsSchema: TimerArgsSchema,

  async execute(args, ctx) {
    if (!ctx.scheduleTimer) {
      throw new Error("Timers não estão habilitados nesta sessão.");
    }

    ctx.scheduleTimer(args.seconds * 1000, args.label);

    return JSON.stringify({
      scheduled: true,
      seconds: args.seconds,
      label: args.label,
    });
  },
};
