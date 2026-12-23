import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainService } from "../src/brain/brainService.js";
import { LLMRouter } from "../src/brain/llmRouter.js";
import type { LLMProvider } from "../src/brain/types.js";
import {
  PROTOCOL_VERSION,
  type ServerMessage,
} from "../src/protocol/messages.js";
import {
  AssistantSession,
  isNonSpeechTranscript,
  isSleepCommand,
} from "../src/session/sessionManager.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { z } from "zod";

describe("AssistantSession (máquina de estados e temporizadores)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("faz handshake hello -> welcome iniciando em sleeping", async () => {
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg));

    await session.handleMessage({
      type: "hello",
      deviceId: "sim-pc-01",
      clientType: "simulator",
      protocolVersion: PROTOCOL_VERSION,
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "welcome",
      protocolVersion: 1,
      state: "sleeping",
      mood: "neutral",
      config: {
        followUpWindowMs: 8_000,
      },
    });
    session.dispose();
  });

  it("segue o fluxo wake -> wake_word -> user_text -> janela de 5s -> standby -> sleeping", async () => {
    vi.useFakeTimers();
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      followUpWindowMs: 5_000,
      standbyTimeoutMs: 60_000,
    });

    await session.handleMessage({ type: "wake" });
    expect(session.state).toBe("standby");

    await session.handleMessage({ type: "wake_word", keyword: "kiki" });
    expect(session.state).toBe("listening");

    await session.handleMessage({ type: "user_text", text: "Olá, tudo bem?" });
    // Após responder, entra automaticamente em listening (janela de continuação)
    expect(session.state).toBe("listening");
    expect(events.some((e) => e.type === "assistant_text")).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: "state",
      state: "listening",
      followUp: true,
      reason: "follow_up_window",
    });

    // Passam 5s sem fala -> volta para standby
    vi.advanceTimersByTime(5_000);
    expect(session.state).toBe("standby");

    // Passa o timeout de standby -> volta para sleeping
    vi.advanceTimersByTime(60_000);
    expect(session.state).toBe("sleeping");

    session.dispose();
  });

  it("entra em sleeping ao ouvir 'pode descansar' e solta trava de modo", async () => {
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg));

    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word" });
    await session.handleMessage({
      type: "user_text",
      text: "kiki falando sério agora, preciso organizar meu dia",
    });
    expect(session.mode).toBe("serious");
    expect(session.modeLocked).toBe(true);

    await session.handleMessage({
      type: "user_text",
      text: "Valeu, pode descansar",
    });

    expect(session.state).toBe("sleeping");
    expect(session.mode).toBe("playful");
    expect(session.modeLocked).toBe(false);
    expect(events.at(-1)).toMatchObject({
      type: "state",
      state: "sleeping",
      reason: "user_command",
    });

    session.dispose();
  });

  it("rejeita wake_word enquanto está em sleeping", async () => {
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg));

    await session.handleMessage({ type: "wake_word" });

    expect(session.state).toBe("sleeping");
    expect(events[0]).toMatchObject({
      type: "error",
      code: "INVALID_TRANSITION",
    });

    session.dispose();
  });

  it("aborta o LLM em andamento quando o usuário interrompe durante thinking", async () => {
    let aborted = false;
    let resolveSlow!: () => void;
    const slowStarted = new Promise<void>((res) => {
      resolveSlow = res;
    });

    const slowProvider: LLMProvider = {
      name: "slow-mock",
      model: "slow-1",
      generate: (_messages, signal) =>
        new Promise((resolve, reject) => {
          resolveSlow();
          signal.addEventListener("abort", () => {
            aborted = true;
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
          setTimeout(() => {
            resolve({
              kind: "reply",
              reply: { text: "Resposta velha que nunca pode vazar", mood: "neutral" },
            });
          }, 5_000);
        }),
    };

    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      brain: new BrainService({
        router: new LLMRouter({ providers: [slowProvider] }),
      }),
    });

    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word" });

    // Dispara turno lento sem aguardar conclusão
    const pendingTurn = session.handleMessage({
      type: "user_text",
      text: "Faz uma pesquisa demorada",
    });
    await slowStarted;
    expect(session.state).toBe("thinking");

    // Usuário interrompe no meio do thinking
    await session.handleMessage({ type: "interrupt" });
    await pendingTurn;

    expect(aborted).toBe(true);
    expect(session.state).toBe("listening");
    expect(events.some((e) => e.type === "assistant_text")).toBe(false);

    session.dispose();
  });

  it("vai direto para standby (sem janela de 5s) após iniciar música no Spotify", async () => {
    const tools = new ToolRegistry();
    tools.register({
      name: "spotify_play_search",
      description: "Toca música no Spotify",
      activity: "controlling_music",
      jsonSchema: {
        type: "object",
        properties: { query: { type: "string", description: "Música" } },
        required: ["query"],
      },
      argsSchema: z.object({ query: z.string() }),
      execute: async () => JSON.stringify({ ok: true, playing: "Linkin Park" }),
    });

    let step = 0;
    const musicProvider: LLMProvider = {
      name: "music-mock",
      model: "mock-1",
      generate: async () => {
        step += 1;
        if (step === 1) {
          return {
            kind: "tool_calls",
            toolCalls: [
              { id: "call-1", name: "spotify_play_search", arguments: { query: "Linkin Park" } },
            ],
          };
        }
        return {
          kind: "reply",
          reply: { text: "Tocando Linkin Park pra você!", mood: "happy" },
        };
      },
    };

    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      brain: new BrainService({
        router: new LLMRouter({ providers: [musicProvider] }),
        tools,
      }),
    });

    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word" });
    await session.handleMessage({ type: "user_text", text: "Toca Linkin Park" });

    // Não deve ficar em 'listening' (5s), pois o microfone captaria a música!
    expect(session.state).toBe("standby");
    expect(events.at(-1)).toMatchObject({
      type: "state",
      state: "standby",
      reason: "music_started",
    });

    session.dispose();
  });

  it("ignora transcrições de música/ruído típicas do Whisper", () => {
    expect(isNonSpeechTranscript("")).toBe(true);
    expect(isNonSpeechTranscript("♪ ♫")).toBe(true);
    expect(isNonSpeechTranscript("[Música]")).toBe(true);
    expect(isNonSpeechTranscript("(Música animada)")).toBe(true);
    expect(isNonSpeechTranscript("Obrigado por assistir.")).toBe(true);
    expect(isNonSpeechTranscript("Kiki, aumenta o volume")).toBe(false);
  });

  it("só dorme com comando direto, sem confundir com frases sobre dormir", () => {
    for (const text of [
      "pode descansar",
      "Kiki, pode descansar!",
      "Vai dormir, Kiki.",
      "Ok Kiki, já pode ir dormir, boa noite",
      "ativa o modo soneca",
    ]) {
      expect(isSleepCommand(text), text).toBe(true);
    }
    for (const text of [
      "que horas o meu irmão vai dormir?",
      "não vai dormir ainda",
      "o que é modo soneca?",
      "me lembra que a Ana vai dormir aqui",
    ]) {
      expect(isSleepCommand(text), text).toBe(false);
    }
  });

  it("no PC Desktop (alwaysStandby), inicia em standby permanente e aceita wake_word sem toque", async () => {
    vi.useFakeTimers();
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      standbyTimeoutMs: 10_000,
    });

    await session.handleMessage({
      type: "hello",
      deviceId: "kiki-windows-desktop",
      clientType: "simulator",
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { audio: true, pcControl: true, alwaysStandby: true },
    });

    // Já nasce em standby no PC (não exige toque para acordar!)
    expect(session.state).toBe("standby");

    // Mesmo após passar muito tempo ocioso, continua em standby (nunca cai para sleeping!)
    vi.advanceTimersByTime(600_000);
    expect(session.state).toBe("standby");

    // Mesmo se o usuário pedir para dormir, dizer "Kiki" acorda direto
    await session.handleMessage({ type: "sleep", reason: "manual" });
    expect(session.state).toBe("sleeping");
    await session.handleMessage({ type: "wake_word", keyword: "kiki" });
    expect(session.state).toBe("listening");

    session.dispose();
  });
});
