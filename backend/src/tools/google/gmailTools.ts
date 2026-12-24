import { z } from "zod";
import type { GoogleAuthManager } from "../../integrations/googleAuth.js";
import type { ToolDefinition } from "../types.js";

const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1";

const ListEmailsArgsSchema = z.object({
  query: z.string().trim().max(120).optional(),
  unreadOnly: z.boolean().default(false),
  limit: z.number().int().min(1).max(8).default(5),
  account: z.string().trim().min(1).optional(),
});

interface GmailMessageMetadata {
  id: string;
  snippet?: string;
  payload?: {
    headers?: Array<{ name?: string; value?: string }>;
  };
}

function getHeader(
  headers: Array<{ name?: string; value?: string }> | undefined,
  name: string,
): string {
  return (
    headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ??
    ""
  );
}

async function fetchEmailsForAccount(params: {
  accountLabel?: string;
  query: string;
  limit: number;
  auth: GoogleAuthManager;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
}) {
  const { account, email, accessToken } = await params.auth.getAccessToken(
    params.accountLabel,
    params.signal,
  );

  const listParams = new URLSearchParams({
    maxResults: String(params.limit),
    ...(params.query ? { q: params.query } : {}),
  });

  const listRes = await params.fetchImpl(
    `${GMAIL_API_BASE}/users/me/messages?${listParams.toString()}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: params.signal,
    },
  );

  if (!listRes.ok) {
    const err = await listRes.text().catch(() => "");
    throw new Error(
      `Gmail (${account}) erro HTTP ${listRes.status}: ${err.slice(0, 140)}`,
    );
  }

  const listData = (await listRes.json()) as {
    messages?: Array<{ id: string }>;
  };
  const ids = (listData.messages ?? []).slice(0, params.limit);

  // Busca metadados e snippet de cada e-mail em paralelo (rápido e seguro)
  const details = await Promise.all(
    ids.map(async ({ id }) => {
      const msgRes = await params.fetchImpl(
        `${GMAIL_API_BASE}/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: params.signal,
        },
      );
      if (!msgRes.ok) return null;
      const msg = (await msgRes.json()) as GmailMessageMetadata;
      return {
        from: getHeader(msg.payload?.headers, "From"),
        subject: getHeader(msg.payload?.headers, "Subject") || "(Sem assunto)",
        date: getHeader(msg.payload?.headers, "Date"),
        snippet: (msg.snippet ?? "").slice(0, 180),
      };
    }),
  );

  return {
    account,
    email,
    emails: details.filter((d): d is NonNullable<typeof d> => d !== null),
  };
}

/**
 * Ferramenta do Gmail em modo SOMENTE LEITURA (escopo `gmail.readonly`).
 * Suporta múltiplas contas conectadas: 'pessoal', 'faculdade' ou 'todas'.
 */
export function createGmailReadTool(
  auth: GoogleAuthManager,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): ToolDefinition<z.infer<typeof ListEmailsArgsSchema>> {
  return {
    name: "list_recent_emails",
    ownerOnly: true,
    description:
      "Lê e busca e-mails recentes do Gmail (somente leitura, para resumir os importantes). Suporta conta 'pessoal', 'faculdade' ou 'todas'.",
    activity: "reading_email",
    jsonSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Filtro opcional do Gmail (ex.: 'UTFPR', 'from:professor', 'fatura').",
        },
        unreadOnly: {
          type: "boolean",
          description: "Se true, busca apenas e-mails não lidos.",
        },
        limit: {
          type: "integer",
          description: "Quantidade máxima de e-mails (1 a 8, padrão: 5).",
        },
        account: {
          type: "string",
          description:
            "Qual conta consultar: 'pessoal', 'faculdade' ou 'todas'. Omita para consultar todas as contas conectadas.",
        },
      },
    },
    argsSchema: ListEmailsArgsSchema,

    async execute(args, ctx) {
      const queryParts: string[] = [];
      if (args.unreadOnly) queryParts.push("is:unread");
      if (args.query) queryParts.push(args.query);
      const q = queryParts.join(" ").trim();

      const connected = auth.listConnectedAccounts();
      const target = args.account?.trim().toLowerCase();

      // Se pediu "todas" ou omitiu e há mais de uma conta, consulta todas em paralelo com isolamento de falha
      if (
        (!target || target === "todas" || target === "ambas") &&
        connected.length > 1
      ) {
        const perAccountLimit = Math.max(2, Math.ceil(args.limit / connected.length));
        const settled = await Promise.allSettled(
          connected.map((acc) =>
            fetchEmailsForAccount({
              accountLabel: acc.account,
              query: q,
              limit: perAccountLimit,
              auth,
              fetchImpl,
              signal: ctx.signal,
            }),
          ),
        );
        const results = settled.map((res, idx) =>
          res.status === "fulfilled"
            ? res.value
            : {
                account: connected[idx]!.account,
                error:
                  res.reason instanceof Error
                    ? res.reason.message
                    : String(res.reason),
              },
        );
        return JSON.stringify({ accounts: results });
      }

      const single = await fetchEmailsForAccount({
        accountLabel:
          target === "todas" || target === "ambas" ? undefined : args.account,
        query: q,
        limit: args.limit,
        auth,
        fetchImpl,
        signal: ctx.signal,
      });

      return JSON.stringify(single);
    },
  };
}
