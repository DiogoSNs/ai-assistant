import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROTOCOL_VERSION,
  type ServerMessage,
} from "../src/protocol/messages.js";
import {
  ReminderService,
  type Reminder,
  type ReminderStore,
} from "../src/session/reminders.js";
import { reminderTool } from "../src/tools/reminderTool.js";
import { MockSttProvider } from "../src/voice/mockVoiceProviders.js";
import { AssistantSession } from "../src/session/sessionManager.js";

class MemoryReminderStore implements ReminderStore {
  public data: Reminder[] = [];
  public load() {
    return [...this.data];
  }
  public save(reminders: Reminder[]) {
    this.data = [...reminders];
  }
}

describe("Lembretes persistentes", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("avisa na hora certa só o aparelho que pediu", () => {
    const service = new ReminderService(new MemoryReminderStore());
    const pc = vi.fn();
    const phone = vi.fn();
    service.subscribe({ deviceId: "pc", deliver: pc });
    service.subscribe({ deviceId: "celular", deliver: phone });

    service.schedule(5_000, "forno", "celular");
    vi.advanceTimersByTime(4_000);
    expect(phone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(phone).toHaveBeenCalledExactlyOnceWith(["forno"], false);
    expect(pc).not.toHaveBeenCalled();
  });

  it("avisa outro aparelho conectado se quem pediu estiver fora", () => {
    const service = new ReminderService(new MemoryReminderStore());
    const pc = vi.fn();
    service.subscribe({ deviceId: "pc", deliver: pc });
    service.schedule(1_000, "forno", "celular");
    vi.advanceTimersByTime(1_000);
    expect(pc).toHaveBeenCalledOnce();
  });

  it("sobrevive a reinício do servidor e entrega atrasado ao reconectar", () => {
    const store = new MemoryReminderStore();
    new ReminderService(store, () => {}).schedule(1_000, "remédio", "pc");
    vi.advanceTimersByTime(60_000);

    const restarted = new ReminderService(store);
    const deliver = vi.fn();
    restarted.subscribe({ deviceId: "pc", deliver });
    expect(deliver).toHaveBeenCalledExactlyOnceWith(["remédio"], true);
  });

  it("queda de conexão não apaga o lembrete da sessão", async () => {
    const reminders = new ReminderService(new MemoryReminderStore());
    const connect = async (events: ServerMessage[]) => {
      const session = new AssistantSession((m) => events.push(m), { reminders });
      await session.handleMessage({
        type: "hello",
        deviceId: "pc",
        clientType: "simulator",
        protocolVersion: PROTOCOL_VERSION,
      });
      return session;
    };

    const first = await connect([]);
    reminders.schedule(5_000, "forno", "pc");
    first.dispose();

    const events: ServerMessage[] = [];
    const second = await connect(events);
    vi.advanceTimersByTime(5_000);
    expect(
      events.some((e) => e.type === "assistant_text" && e.text.includes("forno")),
    ).toBe(true);
    second.dispose();
  });

  it("só apaga o lembrete depois que o aparelho dá sinal de vida", () => {
    const store = new MemoryReminderStore();
    const service = new ReminderService(store);
    const phone = { deviceId: "celular", deliver: vi.fn() };
    service.subscribe(phone);
    service.schedule(1_000, "forno", "celular");
    vi.advanceTimersByTime(1_000);
    expect(store.data).toHaveLength(1);
    service.confirm(phone);
    expect(store.data).toEqual([]);
    service.flushDue();
    expect(phone.deliver).toHaveBeenCalledOnce();
  });

  it("entrega de novo quando o aparelho volta de uma conexão que morreu calada", () => {
    const store = new MemoryReminderStore();
    const service = new ReminderService(store);
    const dead = { deviceId: "celular", deliver: vi.fn() };
    const back = { deviceId: "celular", deliver: vi.fn() };
    service.subscribe(dead);
    service.schedule(1_000, "forno", "celular");
    vi.advanceTimersByTime(40_000);
    service.subscribe(back);
    expect(back.deliver).toHaveBeenCalledExactlyOnceWith(["forno"], true);
    service.confirm(back);
    expect(store.data).toEqual([]);
  });

  it("avisa outro aparelho se quem pediu ficou calado", () => {
    const store = new MemoryReminderStore();
    const service = new ReminderService(store);
    const pc = { deviceId: "pc", deliver: vi.fn() };
    service.subscribe({ deviceId: "celular", deliver: vi.fn() });
    service.subscribe(pc);
    service.schedule(1_000, "forno", "celular");
    vi.advanceTimersByTime(31_000);
    service.confirm(pc);
    expect(pc.deliver).not.toHaveBeenCalled();
    vi.advanceTimersByTime(90_000);
    service.confirm(pc);
    service.confirm(pc);
    expect(pc.deliver).toHaveBeenCalledOnce();
    expect(store.data).toEqual([]);
  });

  it("lista e cancela por voz, perguntando qual quando há mais de um", async () => {
    const reminders = new ReminderService(new MemoryReminderStore());
    const deliver = vi.fn();
    reminders.subscribe({ deviceId: "pc", deliver });
    reminders.schedule(60_000, "Tirar o bolo do forno", "pc");
    reminders.schedule(30_000, "Pomodoro", "pc");
    const ctx = { timeZone: "America/Sao_Paulo", signal: new AbortController().signal, reminders };
    const run = async (args: { action: "list" | "cancel"; query?: string }) =>
      JSON.parse(await reminderTool.execute(args, ctx));

    const listed = await run({ action: "list" });
    expect(listed.reminders.map((r: { label: string }) => r.label)).toEqual([
      "Pomodoro",
      "Tirar o bolo do forno",
    ]);
    const unsure = await run({ action: "cancel" });
    expect(unsure.cancelled).toBe(0);
    expect(unsure.candidates).toHaveLength(2);
    expect((await run({ action: "cancel", query: "bolo" })).cancelled).toBe(1);
    expect((await run({ action: "cancel" })).label).toBe("Pomodoro");
    vi.advanceTimersByTime(61_000);
    expect(deliver).not.toHaveBeenCalled();
  });

  describe("quando é o chamado que traz a conexão de volta", () => {
    async function reconnect() {
      const store = new MemoryReminderStore();
      const reminders = new ReminderService(store);
      reminders.schedule(1_000, "forno", "celular");
      vi.advanceTimersByTime(30_000);
      const events: ServerMessage[] = [];
      const session = new AssistantSession((m) => events.push(m), {
        reminders,
        stt: new MockSttProvider("que horas são?"),
        tts: {
          name: "lento",
          synthesize: async () => {
            await new Promise((done) => setTimeout(done, 50));
            return { audio: new Uint8Array([1]), mimeType: "audio/mpeg", voice: "x", provider: "x", latencyMs: 50 };
          },
        },
      });
      await session.handleMessage({
        type: "hello",
        deviceId: "celular",
        clientType: "simulator",
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { audio: true, alwaysStandby: true },
      });
      await session.handleMessage({ type: "voice_id_status", taught: false });
      const alerts = () =>
        events.filter((e) => e.type === "assistant_text" && e.text.includes("forno")).length;
      return { session, store, events, alerts };
    }

    it("toca o lembrete antes de ouvir, e só então o apaga", async () => {
      const { session, store, events } = await reconnect();
      await session.handleMessage({ type: "wake_word", keyword: "kiki" });
      expect(session.state).toBe("speaking");
      await vi.advanceTimersByTimeAsync(60);
      expect(events.some((e) => e.type === "assistant_audio")).toBe(true);
      expect(store.data).toHaveLength(1);
      await session.handleMessage({ type: "playback_end" });
      expect(store.data).toEqual([]);
      expect(session.state).toBe("listening");
      session.dispose();
    });

    it("avisa de novo depois de uma mensagem que passou na frente", async () => {
      const { session, store, alerts } = await reconnect();
      const turn = session.handleMessage({ type: "user_text", text: "oi" });
      await vi.advanceTimersByTimeAsync(1_000);
      await turn;
      await session.handleMessage({ type: "playback_end" });
      expect(store.data).toHaveLength(1);
      expect(alerts()).toBe(1);

      await session.handleMessage({ type: "listen_stop" });
      expect(alerts()).toBe(2);
      await vi.advanceTimersByTimeAsync(60);
      await session.handleMessage({ type: "playback_end" });
      expect(store.data).toEqual([]);
      session.dispose();
    });
  });
});
