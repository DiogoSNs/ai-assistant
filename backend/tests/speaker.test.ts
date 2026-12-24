import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerRoutes } from "../src/app.js";
import { BrainService } from "../src/brain/brainService.js";
import { LLMRouter } from "../src/brain/llmRouter.js";
import { DEFAULT_USER_PROFILE } from "../src/brain/memory.js";
import { dropOwnerName } from "../src/brain/speaker.js";
import type { ChatMessage, LLMProvider } from "../src/brain/types.js";
import { PROTOCOL_VERSION, type ServerMessage, type Speaker } from "../src/protocol/messages.js";
import { AssistantSession } from "../src/session/sessionManager.js";

describe("Nome do dono na fala", () => {
  const drop = (text: string) => dropOwnerName(text, DEFAULT_USER_PROFILE);

  it("tira o nome quando ele chama a pessoa", () => {
    expect(drop("É quatro, Didi... tá me testando?")).toBe("É quatro... tá me testando?");
    expect(drop("Olha, Didi, eu não sei.")).toBe("Olha, eu não sei.");
    expect(drop("Didi, vem cá!")).toBe("Vem cá!");
    expect(drop("Pronto. Didi, já apaguei a luz.")).toBe("Pronto. Já apaguei a luz.");
    expect(drop("Oi Didi! Tudo bem?")).toBe("Oi! Tudo bem?");
    expect(drop("Boa noite, Didi")).toBe("Boa noite");
  });

  it("mantém quando fala dele para outra pessoa", () => {
    for (const text of ["O Didi não está aqui.", "Essa lista é do Didi, viu?", "Quem me criou foi o Didi."]) {
      expect(drop(text)).toBe(text);
    }
  });
});

describe("Arquivos do reconhecimento de voz", () => {
  it("entrega a página, o motor e o modelo, e avisa quando falta baixar", async () => {
    const app = registerRoutes(new Hono(), {
      readPublicAsset: (name: string) => (name === "kiki-voice-worker.js" ? "// voz" : undefined),
      readPublicBinary: (name: string) => (name === "voice-id/model.onnx" ? new Uint8Array([1, 2]) : undefined),
    } as never);
    expect(await (await app.request("/kiki-voice-worker.js")).text()).toBe("// voz");
    expect((await app.request("/voice-id/model.onnx", { method: "HEAD" })).status).toBe(200);
    expect((await app.request("/voice-id/ort-wasm-simd-threaded.wasm")).status).toBe(404);
    expect((await app.request("/voice-id/..%2f..%2f.env")).status).toBe(404);
  });
});

describe("Reconhecimento de quem fala", () => {
  afterEach(() => vi.useRealTimers());

  async function talk(who?: Speaker | "atrasado") {
    const prompts: string[] = [];
    const heard: string[] = [];
    const provider: LLMProvider = {
      name: "groq",
      model: "mock",
      generate: async (messages: ChatMessage[]) => {
        prompts.push(messages[0]!.content);
        heard.push(messages.at(-1)!.content);
        return { kind: "reply", reply: { text: "São dez horas, Didi!", mood: "happy" } };
      },
    };
    const events: ServerMessage[] = [];
    const session = new AssistantSession((m) => events.push(m), {
      brain: new BrainService({ router: new LLMRouter({ providers: [provider] }) }),
      stt: { name: "mock", transcribe: async () => ({ text: "que horas são?" }) } as never,
    });
    await session.handleMessage({
      type: "hello",
      deviceId: "celular",
      clientType: "simulator",
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { alwaysStandby: true },
    });
    if (who) {
      await session.handleMessage({ type: "voice_id_status", taught: true });
      await session.handleMessage({ type: "set_voice_mode", mode: "recognize" });
    }
    const audio = { type: "user_audio" as const, audioBase64: "AAAA", mimeType: "audio/wav" };
    const turn = session.handleMessage(who ? { ...audio, voiceCheck: 7 } : audio);
    if (who && who !== "atrasado") {
      await session.handleMessage({ type: "speaker", voiceCheck: 6, who: "owner" }); // de uma fala antiga
      await session.handleMessage({ type: "speaker", voiceCheck: 7, who });
    }
    if (who === "atrasado") await vi.advanceTimersByTimeAsync(2_000);
    await turn;
    session.dispose();
    const reply = events.find((e) => e.type === "assistant_text");
    return { text: reply?.type === "assistant_text" ? reply.text : "", prompt: prompts[0] ?? "", heard: heard[0] };
  }

  it("chama pelo apelido quando é o dono ou quando a voz não foi conferida", async () => {
    for (const who of ["owner", undefined] as const) {
      const { text, prompt, heard } = await talk(who);
      expect(text).toBe("São dez horas, Didi!");
      expect(heard).toBe("que horas são?");
      expect(prompt).not.toContain("QUEM ESTÁ FALANDO AGORA");
    }
  });

  it("não usa nome nenhum com outra pessoa ou na dúvida", async () => {
    for (const who of ["other", "unsure"] as const) {
      const { text, prompt, heard } = await talk(who);
      expect(text).toBe("São dez horas!");
      expect(heard).toMatch(/^\[.+\] que horas são\?$/);
      expect(prompt).toContain("QUEM ESTÁ FALANDO AGORA");
    }
  });

  it("responde sem nome se a conferência demorar demais", async () => {
    vi.useFakeTimers();
    expect((await talk("atrasado")).text).toBe("São dez horas!");
  });
});
