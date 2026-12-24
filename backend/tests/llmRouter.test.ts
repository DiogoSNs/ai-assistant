import { describe, expect, it, vi } from "vitest";
import { AllProvidersFailedError, LLMRouter } from "../src/brain/llmRouter.js";
import { createProviderChain } from "../src/brain/providers/chain.js";
import {
  ProviderHttpError,
  type LLMProvider,
  type LLMProviderOutput,
} from "../src/brain/types.js";

const ok: LLMProviderOutput = { kind: "reply", reply: { text: "oi", mood: "happy" } };
const provider = (name: string, generate: LLMProvider["generate"]): LLMProvider => ({
  name,
  model: `${name}-1`,
  generate,
});
const ask = (router: LLMRouter) => router.generate([{ role: "user", content: "oi" }]);

describe("LLMRouter sem cota ou instável", () => {
  it("para de chamar quem está sem cota até a espera acabar", async () => {
    vi.useFakeTimers();
    const semCota = vi.fn<LLMProvider["generate"]>(async () => {
      throw new ProviderHttpError("sem cota", 429, 60_000);
    });
    const router = new LLMRouter({
      providers: [provider("groq", semCota), provider("gemini", async () => ok)],
    });
    await ask(router);
    await ask(router);
    expect(semCota).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    await ask(router);
    expect(semCota).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("tenta de novo uma vez quando todos falham por instabilidade", async () => {
    let calls = 0;
    const router = new LLMRouter({
      providers: [
        provider("gemini", async () => {
          calls += 1;
          if (calls === 1) throw new ProviderHttpError("sobrecarregado", 503);
          return ok;
        }),
      ],
    });
    expect((await ask(router)).provider).toBe("gemini");
    expect(calls).toBe(2);
  });

  it("explica a falta de cota em linguagem simples e guarda o motivo técnico", async () => {
    const router = new LLMRouter({
      providers: [
        provider("groq", async () => {
          throw new ProviderHttpError("Groq API erro 429", 429, 40 * 60_000);
        }),
      ],
    });
    const err = await ask(router).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AllProvidersFailedError);
    expect((err as AllProvidersFailedError).message).toMatch(/limite gratuito.*40 minutos/);
    expect((err as AllProvidersFailedError).message).not.toContain("429");
    expect((err as AllProvidersFailedError).details).toContain("Groq API erro 429");
  });

  it("lê a espera da Groq (cabeçalho) e da Gemini (corpo)", async () => {
    const groq = await ProviderHttpError.from(
      "Groq",
      new Response("{}", { status: 429, headers: { "retry-after": "2455" } }),
    );
    const gemini = await ProviderHttpError.from(
      "Gemini",
      new Response('{"details":[{"retryDelay": "37s"}]}', { status: 429 }),
    );
    expect(groq.retryAfterMs).toBe(2_455_000);
    expect(gemini.retryAfterMs).toBe(37_000);
  });

  it("deixa os modelos de reserva por último, sem repetir", () => {
    const models = (primary: "groq" | "gemini", groqModel?: string) =>
      createProviderChain({ groqApiKey: "a", geminiApiKey: "b", groqModel, primary }).map(
        (p) => p.model,
      );
    expect(models("groq")).toEqual([
      "openai/gpt-oss-120b",
      "gemini-3.5-flash-lite",
      "openai/gpt-oss-20b",
      "gemini-3.1-flash-lite",
    ]);
    expect(models("gemini")[0]).toBe("gemini-3.5-flash-lite");
    expect(models("groq", "openai/gpt-oss-20b")).toHaveLength(3);
    expect(createProviderChain({})).toEqual([]);
  });
});
