import { z } from "zod";
import type { GoogleAuthManager } from "../../integrations/googleAuth.js";
import type { ToolDefinition } from "../types.js";

const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";

const ListEventsArgsSchema = z.object({
  daysAhead: z.number().int().min(1).max(30).default(2),
  account: z.string().trim().min(1).optional(),
});

const CreateEventArgsSchema = z.object({
  title: z.string().trim().min(1).max(160),
  startIso: z.string().trim().min(10),
  durationMinutes: z.number().int().min(5).max(12 * 60).default(60),
  description: z.string().trim().max(500).optional(),
  account: z.string().trim().min(1).optional(),
});

interface CalendarEventItem {
  id?: string;
  summary?: string;
  location?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

/** Formata data/hora de um evento para leitura natural em português. */
function formatEventWhen(
  start: CalendarEventItem["start"],
  timeZone: string,
): string {
  if (start?.dateTime) {
    return new Intl.DateTimeFormat("pt-BR", {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    }).format(new Date(start.dateTime));
  }
  if (start?.date) {
    return `${start.date} (dia inteiro)`;
  }
  return "horário não informado";
}

/**
 * Cria as ferramentas da Google Agenda:
 * - `list_calendar_events`: consulta compromissos de hoje e dos próximos dias;
 * - `create_calendar_event`: cria novos compromissos por voz na Google Agenda.
 */
export function createGoogleCalendarTools(
  auth: GoogleAuthManager,
  fetchImpl: typeof fetch = fetch,
): [
  ToolDefinition<z.infer<typeof ListEventsArgsSchema>>,
  ToolDefinition<z.infer<typeof CreateEventArgsSchema>>,
] {
  const listEventsTool: ToolDefinition<z.infer<typeof ListEventsArgsSchema>> = {
    name: "list_calendar_events",
    description:
      "Consulta os compromissos da Google Agenda do usuário (hoje e próximos dias). Pode filtrar por conta ('pessoal' ou 'faculdade').",
    activity: "checking_calendar",
    jsonSchema: {
      type: "object",
      properties: {
        daysAhead: {
          type: "integer",
          description:
            "Quantos dias à frente buscar (1 = hoje, 2 = hoje e amanhã, 7 = semana). Padrão: 2.",
        },
        account: {
          type: "string",
          description:
            "Conta Google opcional: 'pessoal' ou 'faculdade'. Omita para usar a conta padrão.",
        },
      },
    },
    argsSchema: ListEventsArgsSchema,

    async execute(args, ctx) {
      const { account, email, accessToken } = await auth.getAccessToken(
        args.account,
        ctx.signal,
      );

      const now = new Date();
      const timeMin = now.toISOString();
      const timeMax = new Date(
        now.getTime() + args.daysAhead * 24 * 60 * 60 * 1000,
      ).toISOString();

      const params = new URLSearchParams({
        timeMin,
        timeMax,
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: "15",
      });

      const res = await fetchImpl(
        `${CALENDAR_API_BASE}/calendars/primary/events?${params.toString()}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: ctx.signal,
        },
      );

      if (!res.ok) {
        const err = await res.text().catch(() => "");
        throw new Error(`Google Agenda erro HTTP ${res.status}: ${err.slice(0, 140)}`);
      }

      const data = (await res.json()) as { items?: CalendarEventItem[] };
      const events = (data.items ?? []).map((ev) => ({
        title: ev.summary ?? "(Sem título)",
        when: formatEventWhen(ev.start, ctx.timeZone),
        ...(ev.location ? { location: ev.location } : {}),
      }));

      return JSON.stringify({
        account,
        email,
        daysAhead: args.daysAhead,
        count: events.length,
        events,
      });
    },
  };

  const createEventTool: ToolDefinition<z.infer<typeof CreateEventArgsSchema>> = {
    name: "create_calendar_event",
    description:
      "Cria um novo evento/compromisso na Google Agenda do usuário. Converta a data e hora faladas para ISO 8601 com fuso do Brasil (ex.: '2026-12-26T14:00:00-03:00').",
    activity: "checking_calendar",
    jsonSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Título curto do compromisso (ex.: 'Reunião Therion EJ').",
        },
        startIso: {
          type: "string",
          description:
            "Data e hora de início em ISO 8601 com fuso -03:00 (ex.: '2026-12-26T14:00:00-03:00').",
        },
        durationMinutes: {
          type: "integer",
          description: "Duração em minutos (padrão: 60).",
        },
        description: {
          type: "string",
          description: "Observações opcionais do evento.",
        },
        account: {
          type: "string",
          description: "Conta Google opcional: 'pessoal' ou 'faculdade'.",
        },
      },
      required: ["title", "startIso"],
    },
    argsSchema: CreateEventArgsSchema,

    async execute(args, ctx) {
      const startDate = new Date(args.startIso);
      if (Number.isNaN(startDate.getTime())) {
        throw new Error(`Data/hora inválida em startIso: "${args.startIso}".`);
      }

      const endDate = new Date(
        startDate.getTime() + args.durationMinutes * 60_000,
      );

      const { account, email, accessToken } = await auth.getAccessToken(
        args.account,
        ctx.signal,
      );

      const res = await fetchImpl(
        `${CALENDAR_API_BASE}/calendars/primary/events`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            summary: args.title,
            ...(args.description ? { description: args.description } : {}),
            start: {
              dateTime: startDate.toISOString(),
              timeZone: ctx.timeZone,
            },
            end: {
              dateTime: endDate.toISOString(),
              timeZone: ctx.timeZone,
            },
          }),
          signal: ctx.signal,
        },
      );

      if (!res.ok) {
        const err = await res.text().catch(() => "");
        throw new Error(`Erro ao criar evento (HTTP ${res.status}): ${err.slice(0, 140)}`);
      }

      const created = (await res.json()) as { id?: string; summary?: string };
      return JSON.stringify({
        created: true,
        account,
        email,
        id: created.id,
        title: created.summary ?? args.title,
        when: formatEventWhen({ dateTime: startDate.toISOString() }, ctx.timeZone),
      });
    },
  };

  return [listEventsTool, createEventTool];
}
