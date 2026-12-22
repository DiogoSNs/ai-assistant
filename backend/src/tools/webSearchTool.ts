import { z } from "zod";
import type { ToolDefinition } from "./types.js";

const WebSearchArgsSchema = z.object({
  query: z.string().trim().min(2),
});

export interface WebSearchToolOptions {
  /** Chave opcional do Tavily (mais rápido, 1.000 buscas/mês grátis). */
  tavilyApiKey?: string;
  /** Chave do Gemini usada como fallback automático via Google Search Grounding. */
  geminiApiKey?: string;
  geminiModel?: string;
}

const TAVILY_URL = "https://api.tavily.com/search";
const DEFAULT_GEMINI_SEARCH_MODEL = "gemini-3.5-flash-lite";

async function searchWithTavily(
  query: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<string> {
  const response = await fetch(TAVILY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: "basic",
      include_answer: true,
      max_results: 4,
    }),
    signal,
  });

  if (!response.ok) {
    const err = await response.text().catch(() => "");
    throw new Error(`Tavily HTTP ${response.status}: ${err.slice(0, 120)}`);
  }

  const data = (await response.json()) as {
    answer?: string;
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };

  return JSON.stringify({
    provider: "tavily",
    answer: data.answer ?? null,
    results: (data.results ?? []).slice(0, 4).map((r) => ({
      title: r.title,
      snippet: r.content?.slice(0, 280),
      url: r.url,
    })),
  });
}

async function searchWithGemini(
  query: string,
  apiKey: string,
  model: string,
  signal: AbortSignal,
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              text: `Pesquise na internet e devolva um resumo factual, atualizado e objetivo em português sobre: ${query}`,
            },
          ],
        },
      ],
      tools: [{ google_search: {} }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 400,
      },
    }),
    signal,
  });

  if (!response.ok) {
    const err = await response.text().catch(() => "");
    throw new Error(`Gemini Search HTTP ${response.status}: ${err.slice(0, 120)}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const summary = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join(" ")
    .trim();

  if (!summary) {
    throw new Error("Gemini Search não retornou resultados.");
  }

  return JSON.stringify({
    provider: "gemini-google-search",
    summary,
  });
}

/**
 * Cria a ferramenta `web_search` com estratégia "mais rápido primeiro + fallback":
 * 1. Tenta **Tavily** (mais rápido, 1.000 buscas/mês grátis) se TAVILY_API_KEY existir;
 * 2. Se não houver chave do Tavily ou ele falhar, cai automaticamente no **Gemini Google Search**!
 */
export function createWebSearchTool(
  options: WebSearchToolOptions,
): ToolDefinition<z.infer<typeof WebSearchArgsSchema>> {
  const tavilyKey = options.tavilyApiKey?.trim();
  const geminiKey = options.geminiApiKey?.trim();
  const geminiModel = options.geminiModel?.trim() || DEFAULT_GEMINI_SEARCH_MODEL;

  return {
    name: "web_search",
    description:
      "Pesquisa informações atualizadas na internet (notícias, preços, resultados esportivos, documentação recente, fatos após 2025). Use sempre que precisar de dados atuais da web.",
    activity: "searching_web",
    jsonSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Termo ou pergunta objetiva para pesquisar na web.",
        },
      },
      required: ["query"],
    },
    argsSchema: WebSearchArgsSchema,

    async execute(args, ctx) {
      const errors: string[] = [];

      if (tavilyKey) {
        try {
          return await searchWithTavily(args.query, tavilyKey, ctx.signal);
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        }
      }

      if (geminiKey) {
        try {
          return await searchWithGemini(
            args.query,
            geminiKey,
            geminiModel,
            ctx.signal,
          );
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        }
      }

      throw new Error(
        errors.length > 0
          ? `Busca na web falhou: ${errors.join(" | ")}`
          : "Nenhum provedor de busca configurado (configure TAVILY_API_KEY ou GEMINI_API_KEY).",
      );
    },
  };
}
