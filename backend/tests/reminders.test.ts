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
    expect(store.data).toEqual([]);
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
});
