import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { BrainService } from "../src/brain/brainService.js";
import { LLMRouter } from "../src/brain/llmRouter.js";
import type { ChatMessage, LLMProvider } from "../src/brain/types.js";
import {
  PROTOCOL_VERSION,
  type ClientMessage,
  type ServerMessage,
  type Speaker,
} from "../src/protocol/messages.js";
import { verifyPinAttempt } from "../src/security/pinAuth.js";
import { PinRateLimiter, SAFE_MODE_LIMITS } from "../src/security/pinRateLimiter.js";
import { createMemoryPreferences, type PreferenceStore } from "../src/session/preferences.js";
import { AssistantSession } from "../src/session/sessionManager.js";
import { detectSafeModeCommand } from "../src/session/voiceMode.js";
import { ToolRegistry } from "../src/tools/registry.js";
import type { LLMToolSpec } from "../src/tools/types.js";

const PIN = "4321";

function registryWithAgenda(read: () => void): ToolRegistry {
  const tools = new ToolRegistry();
  const base = { jsonSchema: { type: "object" as const, properties: {} }, argsSchema: z.object({}) };
  tools.register({
    ...base,
    name: "list_calendar_events",
    description: "agenda",
    ownerOnly: true,
    execute: async () => {
      read();
      return "dentista às 9h";
    },
  });
  tools.register({ ...base, name: "get_weather", description: "clima", execute: async () => "sol" });
  return tools;
}

async function start(preferences: PreferenceStore = createMemoryPreferences(), taught = true) {
  const calls: { messages: ChatMessage[]; tools: string[] }[] = [];
  const agendaRead = vi.fn();
  let heardText = "";
  let checkId = 0;
  const provider: LLMProvider = {
    name: "groq",
    model: "mock",
    generate: async (messages: ChatMessage[], _signal: AbortSignal, tools?: LLMToolSpec[]) => {
      calls.push({ messages: [...messages], tools: (tools ?? []).map((tool) => tool.name) });
      const last = messages.at(-1)!;
      return last.role === "user" && last.content.includes("agenda")
        ? { kind: "tool_calls", toolCalls: [{ id: "1", name: "list_calendar_events", arguments: {} }] }
        : { kind: "reply", reply: { text: `IA: ${last.content}`, mood: "happy" } };
    },
  };
  const limiter = new PinRateLimiter(undefined, SAFE_MODE_LIMITS);
  const events: ServerMessage[] = [];
  const session = new AssistantSession((m) => events.push(m), {
    brain: new BrainService({
      router: new LLMRouter({ providers: [provider] }),
      tools: registryWithAgenda(agendaRead),
    }),
    stt: { name: "mock", transcribe: async () => ({ text: heardText }) } as never,
    preferences,
    verifyPin: (pin) => verifyPinAttempt(pin, PIN, limiter, "teste"),
  });
  const send = (message: ClientMessage) => session.handleMessage(message);
  await send({
    type: "hello",
    deviceId: "celular",
    clientType: "simulator",
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { alwaysStandby: true },
  });
  await send({ type: "voice_id_status", taught });

  const said = () => {
    const last = [...events].reverse().find((e) => e.type === "assistant_text");
    return last?.type === "assistant_text" ? last.text : "";
  };
  /** Fala pelo microfone. Sem `who`, o aparelho não conferiu a voz. */
  const speak = async (text: string, who?: Speaker) => {
    heardText = text;
    events.length = 0;
    const audio = { type: "user_audio" as const, audioBase64: "AAAA", mimeType: "audio/wav" };
    if (!who) {
      await send(audio);
      return said();
    }
    checkId += 1;
    const turn = send({ ...audio, voiceCheck: checkId });
    await send({ type: "speaker", voiceCheck: checkId, who });
    await turn;
    return said();
  };
  const mode = () => {
    const last = [...events].reverse().find((e) => e.type === "voice_mode");
    return last?.type === "voice_mode" ? last : undefined;
  };
  return { session, send, speak, said, mode, events, calls, agendaRead };
}

describe("Comandos do modo segurança", () => {
  it("entende pedidos para ligar e desligar", () => {
    for (const text of ["Kiki, ativa o modo segurança", "liga o modo de segurança!", "entra no modo seguro", "tira a música e liga o modo segurança", "cancela o alarme e ativa o modo segurança"]) {
      expect(detectSafeModeCommand(text), text).toBe("on");
    }
    for (const text of ["Desativa o modo segurança", "pode desligar o modo seguro, Kiki", "sai do modo de segurança", "desliga pra mim o modo segurança"]) {
      expect(detectSafeModeCommand(text), text).toBe("off");
    }
  });

  it("não confunde perguntas nem outros assuntos", () => {
    for (const text of [
      "como eu desativo o modo segurança?",
      "o que é o modo segurança?",
      "Kiki, me explica como desativar o modo segurança",
      "não desliga o modo segurança",
      "liga a luz",
      "ativa o modo sério",
      "a segurança do prédio ligou",
    ]) {
      expect(detectSafeModeCommand(text), text).toBeNull();
    }
  });
});

describe("Modo segurança", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("começa desligado, e desligado nem olha de quem é a voz", async () => {
    const kiki = await start();
    expect(await kiki.speak("oi", "other")).toBe("IA: oi");
    expect(kiki.calls[0]!.messages[0]!.content).not.toContain("QUEM ESTÁ FALANDO");
    expect(kiki.calls[0]!.tools).toContain("list_calendar_events");
  });

  it("não liga sem a voz ter sido ensinada", async () => {
    const kiki = await start(undefined, false);
    expect(await kiki.speak("ativa o modo segurança")).toContain("conhecer a sua voz");
    await kiki.send({ type: "set_voice_mode", mode: "owner_only" });
    expect(kiki.mode()).toMatchObject({ mode: "off", error: expect.stringContaining("Ensine") });
  });

  it("só responde ao dono", async () => {
    const kiki = await start();
    await kiki.speak("ativa o modo segurança");
    expect(kiki.mode()).toMatchObject({ mode: "owner_only" });

    expect(await kiki.speak("que horas são?", "owner")).toBe("IA: que horas são?");
    expect(await kiki.speak("que horas são?", "other")).toContain("só converso com o Didi");
    expect(kiki.session.state).toBe("standby");
    // Insistindo logo depois, ela nem responde
    expect(await kiki.speak("abre a agenda", "other")).toBe("");
    expect(kiki.session.state).toBe("standby");
    expect(kiki.calls).toHaveLength(1);

    await kiki.send({ type: "user_text", text: "oi" });
    expect(kiki.said()).toContain("só respondo pela sua voz");
    expect(kiki.calls).toHaveLength(1);
  });

  it("na dúvida pede para repetir, e depois lembra do PIN", async () => {
    const kiki = await start();
    await kiki.send({ type: "set_voice_mode", mode: "owner_only" });
    expect(await kiki.speak("oi", "unsure")).toContain("Fala de novo");
    expect(kiki.session.state).toBe("listening");
    expect(await kiki.speak("oi")).toContain("PIN");
    expect(kiki.session.state).toBe("standby");
    expect(kiki.calls).toHaveLength(0);
  });

  it("aceita falas curtas por um minuto depois de reconhecer o dono", async () => {
    const kiki = await start();
    await kiki.send({ type: "set_voice_mode", mode: "owner_only" });
    await kiki.speak("me conta uma curiosidade", "owner");
    expect(await kiki.speak("sim", "unsure")).toBe("IA: sim");
    vi.advanceTimersByTime(61_000);
    expect(await kiki.speak("sim", "unsure")).toContain("Fala de novo");
  });

  it("desliga por voz só quando aquela fala é do dono", async () => {
    const kiki = await start();
    await kiki.send({ type: "set_voice_mode", mode: "owner_only" });
    await kiki.speak("oi", "owner");
    expect(await kiki.speak("desativa o modo segurança", "unsure")).toContain("Fala de novo");
    expect(await kiki.speak("desativa o modo segurança", "other")).toContain("PIN");
    expect(kiki.mode()).toEqual({ type: "voice_mode", mode: "owner_only" });

    expect(await kiki.speak("desativa o modo segurança", "owner")).toContain("desligado");
    expect(kiki.mode()).toMatchObject({ mode: "off" });
    expect(await kiki.speak("oi", "other")).toBe("IA: oi");
  });

  it("desliga com o PIN certo e limita as tentativas", async () => {
    const kiki = await start();
    await kiki.send({ type: "set_voice_mode", mode: "owner_only" });
    await kiki.send({ type: "set_voice_mode", mode: "off" });
    expect(kiki.mode()).toMatchObject({ mode: "owner_only", error: "PIN incorreto." });
    await kiki.send({ type: "set_voice_mode", mode: "recognize", pin: "0000" });
    expect(kiki.mode()).toMatchObject({ mode: "owner_only", error: "PIN incorreto." });

    await kiki.send({ type: "set_voice_mode", mode: "off", pin: PIN });
    expect(kiki.mode()).toEqual({ type: "voice_mode", mode: "off" });

    await kiki.send({ type: "set_voice_mode", mode: "owner_only" });
    for (let i = 0; i < 10; i++) await kiki.send({ type: "set_voice_mode", mode: "off", pin: String(i) });
    await kiki.send({ type: "set_voice_mode", mode: "off", pin: PIN });
    expect(kiki.mode()).toMatchObject({ mode: "owner_only", error: expect.stringContaining("Espere 1 min") });
    vi.advanceTimersByTime(61_000);
    await kiki.send({ type: "set_voice_mode", mode: "off", pin: PIN });
    expect(kiki.mode()).toEqual({ type: "voice_mode", mode: "off" });
  });

  it("continua ligado depois de reconectar, só naquele aparelho", async () => {
    const preferences = createMemoryPreferences();
    const first = await start(preferences);
    await first.send({ type: "set_voice_mode", mode: "owner_only" });
    const again = await start(preferences, false);
    expect(again.events[0]).toMatchObject({ type: "welcome", voiceMode: "owner_only" });
    expect(await again.speak("oi")).toContain("Fala de novo");
    expect(preferences.load().voiceModes).toEqual({ celular: "owner_only" });
  });
});

describe("Visitas com o reconhecimento ligado", () => {
  it("conversam, mas não veem a agenda, o perfil nem a conversa do dono", async () => {
    const kiki = await start();
    await kiki.send({ type: "set_voice_mode", mode: "recognize" });
    await kiki.speak("minha agenda", "owner");
    expect(kiki.agendaRead).toHaveBeenCalledTimes(1);

    await kiki.speak("oi", "other");
    const visit = kiki.calls.at(-1)!;
    expect(visit.tools).toEqual(["get_weather"]);
    expect(visit.messages).toHaveLength(2);
    expect(visit.messages[0]!.content).toContain("é particular");

    // Mesmo que a IA insista em chamar a ferramenta
    await kiki.speak("lê a agenda dele", "other");
    expect(kiki.agendaRead).toHaveBeenCalledTimes(1);

    await kiki.speak("oi de novo", "owner");
    expect(JSON.stringify(kiki.calls.at(-1)!.messages)).not.toContain("agenda dele");
  });
});
