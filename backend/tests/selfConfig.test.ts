import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainService } from "../src/brain/brainService.js";
import { LLMRouter } from "../src/brain/llmRouter.js";
import type { LLMProvider } from "../src/brain/types.js";
import type { ServerMessage } from "../src/protocol/messages.js";
import { AssistantSession } from "../src/session/sessionManager.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { createSelfConfigTools } from "../src/tools/selfConfigTools.js";
import { createWebSearchTool } from "../src/tools/webSearchTool.js";

describe("Autonomia da Kiki por voz, auto-conhecimento e discernimento de busca", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("usa Tavily primeiro em busca rápida (auto) e Gemini Google Search primeiro quando engine='gemini' ou deep=true", async () => {
    const calledUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      calledUrls.push(url);

      if (url.includes("api.tavily.com")) {
        return new Response(
          JSON.stringify({
            answer: "Resposta rápida do Tavily",
            results: [{ title: "Notícia", content: "Resumo curto", url: "https://example.com" }],
          }),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: "O curso de Engenharia exige 10% da carga horária total em atividades de extensão.",
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const tool = createWebSearchTool({
      tavilyApiKey: "tvly-test",
      geminiApiKey: "gem-test",
      geminiModel: "gemini-3.5-flash-lite",
    });

    // 1. Busca simples -> Tavily primeiro
    const fastRes = JSON.parse(
      await tool.execute(
        { query: "placar do jogo hoje" },
        { timeZone: "America/Sao_Paulo", signal: new AbortController().signal },
      ),
    );
    expect(fastRes.provider).toBe("tavily");
    expect(calledUrls[0]).toContain("api.tavily.com");

    // 2. Busca profunda/acadêmica (deep=true) -> Gemini Google Search primeiro!
    calledUrls.length = 0;
    const deepRes = JSON.parse(
      await tool.execute(
        {
          query: "horas de extensão engenharia de computação universidade federal",
          deep: true,
        },
        { timeZone: "America/Sao_Paulo", signal: new AbortController().signal },
      ),
    );
    expect(deepRes.provider).toBe("gemini-google-search");
    expect(calledUrls[0]).toContain("generativelanguage.googleapis.com");

    // 3. Pedido explícito pelo Gemini (engine='gemini') -> Gemini primeiro!
    calledUrls.length = 0;
    const gemRes = JSON.parse(
      await tool.execute(
        { query: "regulamento acadêmico horas de extensão", engine: "gemini" },
        { timeZone: "America/Sao_Paulo", signal: new AbortController().signal },
      ),
    );
    expect(gemRes.provider).toBe("gemini-google-search");
    expect(calledUrls[0]).toContain("generativelanguage.googleapis.com");
  });

  it("permite à Kiki trocar de IA principal, voz e tela via configure_kiki e consultar estado via get_kiki_capabilities", async () => {
    const groqCalls: string[] = [];
    const geminiCalls: string[] = [];

    const mockGroq: LLMProvider = {
      name: "groq",
      model: "mock-groq",
      generate: async (messages) => {
        groqCalls.push(messages.at(-1)?.content ?? "");
        const last = messages.at(-1);
        if (last?.role === "user" && last.content.includes("usa o gemini")) {
          return {
            kind: "tool_calls",
            toolCalls: [
              {
                id: "cfg-1",
                name: "configure_kiki",
                arguments: {
                  aiProvider: "gemini",
                  voice: "Leda",
                  frameMode: "fullscreen",
                  subtitles: false,
                },
              },
            ],
          };
        }
        return {
          kind: "reply",
          reply: { text: "Pronto, mudei tudo pra você!", mood: "cool" },
        };
      },
    };

    const mockGemini: LLMProvider = {
      name: "gemini",
      model: "mock-gemini",
      generate: async (messages) => {
        geminiCalls.push(messages.at(-1)?.content ?? "");
        const last = messages.at(-1);
        if (last?.role === "user" && last.content.includes("o que você consegue")) {
          return {
            kind: "tool_calls",
            toolCalls: [
              {
                id: "cap-1",
                name: "get_kiki_capabilities",
                arguments: {},
              },
            ],
          };
        }
        return {
          kind: "reply",
          reply: { text: "Agora estou respondendo pelo Gemini!", mood: "happy" },
        };
      },
    };

    const tools = new ToolRegistry();
    for (const t of createSelfConfigTools({
      hasTavilySearch: true,
      hasGeminiSearch: true,
    })) {
      tools.register(t);
    }

    const router = new LLMRouter({ providers: [mockGroq, mockGemini] });
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      brain: new BrainService({ router, tools }),
    });

    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word" });

    // 1. Pede por voz para trocar para Gemini, voz Leda, tela cheia e sem legendas
    await session.handleMessage({
      type: "user_text",
      text: "Kiki, usa o gemini agora, muda sua voz pra Leda e coloca em tela cheia sem legendas",
    });

    expect(session.aiProviderPreference).toBe("gemini");
    expect(session.voice).toBe("Leda");
    expect(events).toContainEqual({
      type: "ui_config",
      frameMode: "fullscreen",
      subtitles: false,
    });

    // 2. Próxima pergunta já deve cair direto no Gemini como provedor principal!
    await session.handleMessage({
      type: "user_text",
      text: "Kiki, o que você consegue fazer agora?",
    });

    expect(geminiCalls.length).toBeGreaterThanOrEqual(2);
    expect(
      events.some(
        (e) =>
          e.type === "assistant_text" &&
          e.text.includes("respondendo pelo Gemini"),
      ),
    ).toBe(true);

    session.dispose();
  });
});
