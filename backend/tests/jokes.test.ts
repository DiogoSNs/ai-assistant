import { afterEach, describe, expect, it, vi } from "vitest";
import { createJokeTool, randomExcerpt } from "../src/tools/jokeTool.js";

const ctx = { timeZone: "America/Sao_Paulo", signal: new AbortController().signal };

afterEach(() => vi.unstubAllGlobals());

describe("Busca de piadas", () => {
  it("devolve trechos do texto das páginas e usa o tema pedido", async () => {
    const page = Array.from({ length: 200 }, (_, i) => `Piada número ${i}: final da piada.`).join("\n");
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ results: [{ raw_content: page }, { raw_content: null }, { raw_content: "curta" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = JSON.parse(await createJokeTool("chave").execute({ theme: "de futebol" }, ctx));
    expect(result.excerpts).toHaveLength(1);
    expect(result.excerpts[0]).toMatch(/^Piada número/);
    expect(String(fetchMock.mock.calls[0]![1].body)).toContain("de futebol");
  });

  it("avisa quando não acha nada, para a Kiki não inventar", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ results: [] }));
    await expect(createJokeTool("chave").execute({}, ctx)).rejects.toThrow("Nenhuma piada");
  });

  it("corta páginas sem quebra de linha", () => {
    expect(randomExcerpt("a".repeat(9_000))).toHaveLength(1_100);
  });
});
