import { z } from "zod";
import type { ToolDefinition } from "./types.js";

/**
 * Formata data e hora atual em português do Brasil para o fuso informado.
 * Também reutilizado no System Prompt para a Kiki saber sempre o que é "hoje".
 */
export function formatBrazilianDateTime(
  now: Date = new Date(),
  timeZone: string = "America/Sao_Paulo",
): {
  weekday: string;
  dateFormatted: string;
  timeFormatted: string;
  isoDate: string;
  timeZone: string;
} {
  const weekday = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
    timeZone,
  }).format(now);

  const dateFormatted = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    timeZone,
  }).format(now);

  const timeFormatted = new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  }).format(now);

  // YYYY-MM-DD no fuso configurado (útil para APIs de agenda e previsão do tempo)
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";

  return {
    weekday,
    dateFormatted,
    timeFormatted,
    isoDate: `${year}-${month}-${day}`,
    timeZone,
  };
}

/**
 * Ferramenta de Data e Hora atual (zero dependência externa, fuso America/Sao_Paulo).
 */
export const dateTimeTool: ToolDefinition<Record<string, never>> = {
  name: "get_current_datetime",
  description:
    "Retorna a data atual, o dia da semana e o horário exato no Brasil. Use sempre que o usuário perguntar que dia é hoje, que horas são ou precisar calcular datas futuras.",
  jsonSchema: {
    type: "object",
    properties: {},
  },
  argsSchema: z.object({}).strict().or(z.object({})).transform(() => ({})),
  async execute(_args, ctx) {
    const info = formatBrazilianDateTime(new Date(), ctx.timeZone);
    return JSON.stringify(info);
  },
};
