import { z } from "zod";
import type { GoogleAuthManager } from "../../integrations/googleAuth.js";
import type { ToolDefinition } from "../types.js";

const TASKS_API_BASE = "https://tasks.googleapis.com/tasks/v1";

const ListTasksArgsSchema = z.object({
  limit: z.number().int().min(1).max(20).default(10),
  account: z.string().trim().min(1).optional(),
});

const CreateTaskArgsSchema = z.object({
  title: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(500).optional(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use formato YYYY-MM-DD")
    .optional(),
  account: z.string().trim().min(1).optional(),
});

interface GoogleTaskItem {
  id?: string;
  title?: string;
  notes?: string;
  due?: string;
  status?: string;
}

/**
 * Cria as ferramentas do Google Tasks:
 * - `list_tasks`: lista tarefas pendentes;
 * - `create_task`: adiciona uma nova tarefa/lembrete na lista padrão.
 */
export function createGoogleTasksTools(
  auth: GoogleAuthManager,
  fetchImpl: typeof fetch = fetch,
): [
  ToolDefinition<z.infer<typeof ListTasksArgsSchema>>,
  ToolDefinition<z.infer<typeof CreateTaskArgsSchema>>,
] {
  const listTasksTool: ToolDefinition<z.infer<typeof ListTasksArgsSchema>> = {
    name: "list_tasks",
    description:
      "Lista as tarefas pendentes do usuário no Google Tasks (lista de afazeres).",
    activity: "checking_tasks",
    jsonSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Máximo de tarefas retornadas (padrão: 10).",
        },
        account: {
          type: "string",
          description: "Conta Google opcional: 'pessoal' ou 'faculdade'.",
        },
      },
    },
    argsSchema: ListTasksArgsSchema,

    async execute(args, ctx) {
      const { account, email, accessToken } = await auth.getAccessToken(
        args.account,
        ctx.signal,
      );

      const params = new URLSearchParams({
        showCompleted: "false",
        maxResults: String(args.limit),
      });

      const res = await fetchImpl(
        `${TASKS_API_BASE}/lists/@default/tasks?${params.toString()}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: ctx.signal,
        },
      );

      if (!res.ok) {
        const err = await res.text().catch(() => "");
        throw new Error(`Google Tasks erro HTTP ${res.status}: ${err.slice(0, 140)}`);
      }

      const data = (await res.json()) as { items?: GoogleTaskItem[] };
      const tasks = (data.items ?? [])
        .filter((t) => Boolean(t.title))
        .map((t) => ({
          title: t.title,
          ...(t.due ? { dueDate: t.due.slice(0, 10) } : {}),
          ...(t.notes ? { notes: t.notes } : {}),
        }));

      return JSON.stringify({
        account,
        email,
        count: tasks.length,
        tasks,
      });
    },
  };

  const createTaskTool: ToolDefinition<z.infer<typeof CreateTaskArgsSchema>> = {
    name: "create_task",
    description:
      "Adiciona uma nova tarefa na lista de tarefas do usuário no Google Tasks.",
    activity: "checking_tasks",
    jsonSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Descrição curta da tarefa (ex.: 'Entregar relatório da IC').",
        },
        notes: {
          type: "string",
          description: "Detalhes extras opcionais da tarefa.",
        },
        dueDate: {
          type: "string",
          description: "Data limite opcional no formato YYYY-MM-DD (ex.: '2026-12-26').",
        },
        account: {
          type: "string",
          description: "Conta Google opcional: 'pessoal' ou 'faculdade'.",
        },
      },
      required: ["title"],
    },
    argsSchema: CreateTaskArgsSchema,

    async execute(args, ctx) {
      const { account, email, accessToken } = await auth.getAccessToken(
        args.account,
        ctx.signal,
      );

      const res = await fetchImpl(`${TASKS_API_BASE}/lists/@default/tasks`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: args.title,
          ...(args.notes ? { notes: args.notes } : {}),
          ...(args.dueDate ? { due: `${args.dueDate}T00:00:00.000Z` } : {}),
        }),
        signal: ctx.signal,
      });

      if (!res.ok) {
        const err = await res.text().catch(() => "");
        throw new Error(`Erro ao criar tarefa (HTTP ${res.status}): ${err.slice(0, 140)}`);
      }

      const created = (await res.json()) as { id?: string; title?: string };
      return JSON.stringify({
        created: true,
        account,
        email,
        id: created.id,
        title: created.title ?? args.title,
        ...(args.dueDate ? { dueDate: args.dueDate } : {}),
      });
    },
  };

  return [listTasksTool, createTaskTool];
}
