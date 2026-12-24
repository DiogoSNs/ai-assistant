import { z } from "zod";
import type { ToolDefinition } from "./types.js";

const JokeArgsSchema = z.object({
  theme: z.string().trim().max(60).optional(),
});

const TAVILY_URL = "https://api.tavily.com/search";
const EXCERPT_LENGTH = 1_100;
const EXCERPTS = 3;

/** Sem tema pedido, sorteia um: assim cada busca cai em páginas diferentes. */
const THEMES = [
  "de bar",
  "de casal",
  "de médico",
  "de escola",
  "de papagaio",
  "de família",
  "de animais",
  "de trabalho",
  "de comida",
  "de trocadilho",
  "de bêbado",
  "de pontinho",
];

const pick = <T>(items: T[]): T =>
  items[Math.floor(Math.random() * items.length)]!;

/** Um pedaço sorteado da página, sem o menu do começo nem o rodapé, em linhas inteiras. */
export function randomExcerpt(page: string): string {
  const body = page.slice(page.length * 0.08, page.length * 0.92);
  if (body.length <= EXCERPT_LENGTH) return body.trim();
  const from = Math.floor(Math.random() * (body.length - EXCERPT_LENGTH));
  const lineStart = from === 0 ? 0 : body.indexOf("\n", from) + 1;
  // Página sem quebras de linha depois do ponto sorteado: corta ali mesmo
  const start = lineStart > 0 ? lineStart : from;
  return body.slice(start, start + EXCERPT_LENGTH).trim();
}

/**
 * Busca piadas prontas em sites brasileiros. A `web_search` comum devolve só o resumo de
 * cada página, que quase nunca traz uma piada inteira; aqui vêm trechos do texto.
 */
export function createJokeTool(
  tavilyApiKey: string,
): ToolDefinition<z.infer<typeof JokeArgsSchema>> {
  return {
    name: "search_jokes",
    description:
      "Busca piadas de verdade em sites brasileiros. Use SEMPRE que pedirem uma piada, ou outra piada, em vez de inventar.",
    activity: "searching_web",
    jsonSchema: {
      type: "object",
      properties: {
        theme: {
          type: "string",
          description:
            "Tema pedido pelo usuário (ex.: 'de advogado', 'de futebol'). Omita se ele não pediu tema.",
        },
      },
      required: [],
    },
    argsSchema: JokeArgsSchema,

    async execute(args, ctx) {
      const response = await fetch(TAVILY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: tavilyApiKey,
          query: `melhores piadas curtas e engraçadas ${args.theme || pick(THEMES)}`,
          search_depth: "basic",
          include_raw_content: "text",
          max_results: 6,
        }),
        signal: ctx.signal,
      });
      if (!response.ok) {
        throw new Error(`Busca de piadas falhou (HTTP ${response.status}).`);
      }

      const data = (await response.json()) as {
        results?: Array<{ raw_content?: string | null }>;
      };
      const pages = (data.results ?? [])
        .map((result) => result.raw_content ?? "")
        .filter((page) => page.length > 300);
      if (pages.length === 0) throw new Error("Nenhuma piada encontrada.");

      const excerpts: string[] = [];
      while (pages.length > 0 && excerpts.length < EXCERPTS) {
        const page = pick(pages);
        pages.splice(pages.indexOf(page), 1);
        excerpts.push(randomExcerpt(page));
      }
      return JSON.stringify({
        instruction:
          "Escolha UMA piada completa, com final que faça sentido falado em voz alta, que ainda não foi contada nesta conversa. Conte quase como está escrita.",
        excerpts,
      });
    },
  };
}
