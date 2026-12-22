import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PROTOCOL_VERSION,
  type ServerMessage,
} from "../src/protocol/messages.js";
import { AssistantSession } from "../src/session/sessionManager.js";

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
        followUpWindowMs: 5_000,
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
});
