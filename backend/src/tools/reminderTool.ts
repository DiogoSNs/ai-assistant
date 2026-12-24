import { z } from "zod";
import type { ToolDefinition } from "./types.js";

const ManageRemindersArgsSchema = z.object({
  action: z.enum(["list", "cancel"]),
  query: z.string().trim().max(120).optional(),
});

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** Consulta e cancela o que foi agendado com `set_timer`. */
export const reminderTool: ToolDefinition<z.infer<typeof ManageRemindersArgsSchema>> = {
  name: "manage_reminders",
  ownerOnly: true,
  description:
    "Lista ou cancela timers e lembretes já agendados. Use quando o usuário perguntar 'quanto falta pro timer?', 'quais lembretes eu tenho?' ou pedir 'cancela o timer'.",
  activity: "setting_timer",
  jsonSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        description: "list = consultar; cancel = cancelar.",
        enum: ["list", "cancel"],
      },
      query: {
        type: "string",
        description:
          "Para cancelar: nome ou id do lembrete. Deixe vazio se o usuário não disse qual.",
      },
    },
    required: ["action"],
  },
  argsSchema: ManageRemindersArgsSchema,

  async execute(args, ctx) {
    if (!ctx.reminders) throw new Error("Lembretes não estão habilitados nesta sessão.");
    const now = Date.now();
    const pending = ctx.reminders.list().map((r) => ({
      id: r.id.slice(0, 8),
      label: r.label,
      secondsLeft: Math.max(0, Math.round((r.dueAt - now) / 1000)),
      at: new Date(r.dueAt).toLocaleString("pt-BR", {
        timeZone: ctx.timeZone,
        dateStyle: "short",
        timeStyle: "short",
      }),
      fullId: r.id,
    }));
    const visible = (items: typeof pending) => items.map(({ fullId: _, ...item }) => item);

    if (args.action === "list") {
      return JSON.stringify({ count: pending.length, reminders: visible(pending) });
    }

    const query = normalize(args.query ?? "");
    const matches = query
      ? pending.filter((r) => r.id === query || normalize(r.label).includes(query))
      : pending;
    const [target] = matches;
    if (!target) {
      return JSON.stringify({ cancelled: 0, reminders: visible(pending) });
    }
    if (matches.length > 1) {
      return JSON.stringify({
        cancelled: 0,
        perguntar: "Nada foi cancelado. Pergunte qual destes é e chame de novo com o id.",
        candidates: visible(matches),
      });
    }
    ctx.reminders.cancel(target.fullId);
    return JSON.stringify({ cancelled: 1, label: target.label });
  },
};
