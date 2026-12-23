import { z } from "zod";
import type { ToolDefinition } from "./types.js";

const WebSearchArgsSchema = z.object({
  query: z.string().trim().min(2),
  engine: z.enum(["auto", "tavily", "gemini"]).optional(),
  deep: z.boolean().optional(),
});

export interface WebSearchToolOptions {
  /** Chave opcional do Tavily (mais rápido, 1.000 buscas/mês grátis). */
  tavilyApiKey?: string;
  /** Chave do Gemini usada para buscas profundas/multi-fonte e fallback automático via Google Search Grounding. */
  geminiApiKey?: string;
  geminiModel?: string;
}

const TAVILY_URL = "https://api.tavily.com/search";
const DEFAULT_GEMINI_SEARCH_MODEL = "gemini-3.5-flash-lite";

async function searchWithTavily(
  query: string,
  apiKey: string,
  deep: boolean,
  signal: AbortSignal,
): Promise<{ raw: string; hasUsefulContent: boolean }> {
  const response = await fetch(TAVILY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: deep ? "advanced" : "basic",
      include_answer: true,
      max_results: deep ? 5 : 4,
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

  const snippetLimit = deep ? 480 : 280;
  const results = (data.results ?? []).slice(0, deep ? 5 : 4).map((r) => ({
    title: r.title,
    snippet: r.content?.slice(0, snippetLimit),
    url: r.url,
  }));

  const hasUsefulContent = Boolean(
    (data.answer && data.answer.trim().length > 10) || results.length > 0,
  );

  return {
    hasUsefulContent,
    raw: JSON.stringify({
      provider: "tavily",
      depth: deep ? "advanced" : "basic",
      answer: data.answer ?? null,
      results,
    }),
  };
}

async function searchWithGemini(
  query: string,
  apiKey: string,
  model: string,
  deep: boolean,
  signal: AbortSignal,
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const instruction = deep
    ? `Pesquise com cuidado em múltiplas fontes confiáveis e oficiais (incluindo documentos/regulamentos/PPCs/sites institucionais quando relevante), confirme os números/fatos e devolva um resumo factual, preciso e objetivo em português sobre: ${query}`
    : `Pesquise na internet e devolva um resumo factual, atualizado e objetivo em português sobre: ${query}`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [{ text: instruction }],
        },
      ],
      tools: [{ google_search: {} }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: deep ? 650 : 420,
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
    deep,
    summary,
  });
}

/**
 * Cria a ferramenta `web_search` com discernimento inteligente de motor:
 * - Busca rápida simples (`engine: "auto"`, `deep: false`): Tavily primeiro -> fallback Gemini Google Search.
 * - Busca profunda / multi-fonte (`deep: true`) ou pedido explícito (`engine: "gemini"`):
 *   Gemini Google Search primeiro (cruza múltiplas fontes/PDFs) -> fallback Tavily advanced!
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
      "Pesquisa informações atualizadas na internet. Use engine='auto' (padrão rápido via Tavily) para fatos simples, notícias, placares, preços ou piadas; use engine='gemini' e deep=true quando a pergunta exigir cruzar várias fontes, regulamentos, dados específicos de faculdade/cursos/PDFs (ex.: grade curricular ou horas de extensão) ou quando o usuário pedir explicitamente para buscar pelo Gemini.",
    activity: "searching_web",
    jsonSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Termo ou pergunta objetiva para pesquisar na web.",
        },
        engine: {
          type: "string",
          enum: ["auto", "tavily", "gemini"],
          description:
            "Motor de busca: 'auto' (rápido), 'gemini' (Google Search via Gemini, melhor para confirmar dados específicos/multi-fonte) ou 'tavily'.",
        },
        deep: {
          type: "boolean",
          description:
            "Defina true para pesquisas detalhadas que precisam cruzar várias fontes/documentos oficiais.",
        },
      },
      required: ["query"],
    },
    argsSchema: WebSearchArgsSchema,

    async execute(args, ctx) {
      const errors: string[] = [];
      const engine = args.engine ?? "auto";
      const deep = Boolean(args.deep || engine === "gemini");
      const preferGeminiFirst = engine === "gemini" || (engine === "auto" && deep);

      if (preferGeminiFirst) {
        if (geminiKey) {
          try {
            return await searchWithGemini(
              args.query,
              geminiKey,
              geminiModel,
              deep,
              ctx.signal,
            );
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }
        if (tavilyKey) {
          try {
            const res = await searchWithTavily(args.query, tavilyKey, true, ctx.signal);
            return res.raw;
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }
      } else {
        if (tavilyKey) {
          try {
            const res = await searchWithTavily(args.query, tavilyKey, false, ctx.signal);
            if (res.hasUsefulContent || !geminiKey) {
              return res.raw;
            }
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
              false,
              ctx.signal,
            );
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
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
