import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderHttpError } from "../src/brain/types.js";
import { AllSttFailedError, FallbackSttProvider, createSttProvider } from "../src/voice/sttChain.js";
import type { STTProvider } from "../src/voice/types.js";

const audio = new Uint8Array([1]);
const signal = new AbortController().signal;

function provider(name: string, transcribe: () => Promise<string>) {
  const spy = vi.fn(transcribe);
  const stt: STTProvider = {
    name,
    transcribe: async () => ({ text: await spy(), provider: name, latencyMs: 1 }),
  };
  return { stt, spy };
}
const quotaOver = async (): Promise<string> => {
  throw new ProviderHttpError("cota", 429, 60_000);
};

describe("Transcrição com reservas", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("usa a reserva quando a cota acaba e só volta à principal quando ela renova", async () => {
    vi.useFakeTimers();
    const main = provider("a", quotaOver);
    const backup = provider("b", async () => "oi");
    const chain = new FallbackSttProvider([main.stt, backup.stt]);

    expect((await chain.transcribe(audio, "audio/webm", signal)).text).toBe("oi");
    await chain.transcribe(audio, "audio/webm", signal);
    expect(main.spy).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(61_000);
    await chain.transcribe(audio, "audio/webm", signal);
    expect(main.spy).toHaveBeenCalledTimes(2);
  });

  it("explica em português quando todas as cotas acabaram", async () => {
    const chain = new FallbackSttProvider([provider("a", quotaOver).stt]);
    const error = await chain.transcribe(audio, "audio/webm", signal).catch((e) => e);
    expect(error).toBeInstanceOf(AllSttFailedError);
    expect(error.message).toContain("limite gratuito");
    expect(error.message).not.toContain("429");
  });

  it("não insiste quando o usuário cancelou", async () => {
    const controller = new AbortController();
    const main = provider("a", async () => {
      controller.abort();
      throw new Error("abortado");
    });
    const backup = provider("b", async () => "oi");
    const chain = new FallbackSttProvider([main.stt, backup.stt]);
    await expect(chain.transcribe(audio, "audio/webm", controller.signal)).rejects.toThrow();
    expect(backup.spy).not.toHaveBeenCalled();
  });

  it("não aceita texto do Gemini quando ele diz que ninguém falou", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        candidates: [{ content: { parts: [{ text: '{"alguemFala":false,"texto":"inventei"}' }] } }],
      }),
    );
    const chain = createSttProvider({ geminiApiKey: "y" });
    expect((await chain?.transcribe(audio, "audio/webm", signal))?.text).toBe("");
  });

  it("tenta Groq, o modelo de reserva dela e por fim o Gemini", async () => {
    const tried: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("groq")) {
        tried.push(String((init.body as FormData).get("model")));
        return new Response("cota", { status: 429 });
      }
      tried.push("gemini");
      return Response.json({ candidates: [{ content: { parts: [{ text: '{"alguemFala":true,"texto":" oi kiki "}' }] } }] });
    });
    const chain = createSttProvider({ groqApiKey: "x", geminiApiKey: "y" });
    expect((await chain?.transcribe(audio, "audio/webm;codecs=opus", signal))?.text).toBe("oi kiki");
    expect(tried).toEqual(["whisper-large-v3-turbo", "whisper-large-v3", "gemini"]);
  });
});
