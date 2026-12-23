import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainService } from "../src/brain/brainService.js";
import { LLMRouter } from "../src/brain/llmRouter.js";
import { MockLLMProvider } from "../src/brain/providers/mockProvider.js";
import {
  PROTOCOL_VERSION,
  type AssistantActivity,
  type ServerMessage,
} from "../src/protocol/messages.js";
import { AssistantSession } from "../src/session/sessionManager.js";
import {
  dateTimeTool,
  formatBrazilianDateTime,
} from "../src/tools/dateTimeTool.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { timerTool } from "../src/tools/timerTool.js";
import { assistantVolumeTool } from "../src/tools/volumeTool.js";
import { describeWmoCode } from "../src/tools/weatherTool.js";

describe("Ferramentas Bloco 3A (Data/Hora, Clima helpers e Timer)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("formata data e hora brasileira corretamente no fuso America/Sao_Paulo", () => {
    const fixedDate = new Date("2026-12-22T18:30:00.000Z"); // 15:30 em BRT (-03:00)
    const info = formatBrazilianDateTime(fixedDate, "America/Sao_Paulo");

    expect(info.isoDate).toBe("2026-12-22");
    expect(info.timeFormatted).toBe("15:30");
    expect(info.weekday.toLowerCase()).toContain("terça");
  });

  it("traduz códigos WMO do Open-Meteo para português natural", () => {
    expect(describeWmoCode(0)).toBe("céu limpo");
    expect(describeWmoCode(63)).toBe("chuva");
    expect(describeWmoCode(95)).toBe("tempestade com trovoadas");
  });

  it("executa loop de Tool Calling no BrainService, emite activity e devolve resposta final", async () => {
    const registry = new ToolRegistry();
    registry.register(dateTimeTool);
    registry.register(timerTool);

    let callIndex = 0;
    const provider = new MockLLMProvider((messages) => {
      callIndex++;
      if (callIndex === 1) {
        return {
          kind: "tool_calls",
          toolCalls: [
            {
              id: "tc_1",
              name: "set_timer",
              arguments: { seconds: 10, label: "Café pronto" },
            },
          ],
        };
      }

      // Na 2ª chamada, o histórico deve conter a mensagem role="tool"
      const toolMsg = messages.find((m) => m.role === "tool");
      expect(toolMsg).toBeDefined();
      return {
        kind: "reply",
        reply: {
          text: "Beleza, Didi! Coloquei o timer de 10 segundos pro café.",
          mood: "happy",
          mode: "playful",
        },
      };
    });

    const brain = new BrainService({
      router: new LLMRouter({ providers: [provider] }),
      tools: registry,
    });

    const activities: AssistantActivity[] = [];
    const scheduled: Array<{ delayMs: number; label: string }> = [];

    const turn = await brain.respond("coloca um timer de 10 segundos pro café", {
      onActivity: (act) => activities.push(act),
      scheduleTimer: (delayMs, label) => scheduled.push({ delayMs, label }),
    });

    expect(turn.toolsUsed).toEqual(["set_timer"]);
    expect(activities).toEqual(["setting_timer"]);
    expect(scheduled).toEqual([{ delayMs: 10_000, label: "Café pronto" }]);
    expect(turn.text).toContain("timer de 10 segundos");
  });

  it("dispara alerta proativo na AssistantSession quando o timer termina", async () => {
    vi.useFakeTimers();

    const registry = new ToolRegistry();
    registry.register(timerTool);

    let step = 0;
    const provider = new MockLLMProvider(() => {
      step++;
      if (step === 1) {
        return {
          kind: "tool_calls",
          toolCalls: [
            {
              id: "tc_timer",
              name: "set_timer",
              arguments: { seconds: 5, label: "Pomodoro" },
            },
          ],
        };
      }
      return {
        kind: "reply",
        reply: {
          text: "Timer de 5 segundos iniciado!",
          mood: "happy",
        },
      };
    });

    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      config: { followUpWindowMs: 2_000, standbyTimeoutMs: 60_000 },
      brain: new BrainService({
        router: new LLMRouter({ providers: [provider] }),
        tools: registry,
      }),
    });

    await session.handleMessage({
      type: "hello",
      deviceId: "test-tools",
      clientType: "simulator",
      protocolVersion: PROTOCOL_VERSION,
    });
    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word" });
    await session.handleMessage({
      type: "user_text",
      text: "coloca um timer de 5 segundos para Pomodoro",
    });

    // Verifica que emitiu o estado 'thinking' com activity='setting_timer'
    expect(
      events.some(
        (e) =>
          e.type === "state" &&
          e.state === "thinking" &&
          e.activity === "setting_timer",
      ),
    ).toBe(true);

    // Avança 5 segundos -> timer dispara alerta proativo!
    await vi.advanceTimersByTimeAsync(5_000);
    expect(
      events.some(
        (e) =>
          e.type === "assistant_text" &&
          e.text.includes("Pomodoro"),
      ),
    ).toBe(true);

    session.dispose();
  });

  it("retorna erro isolado quando argumentos Zod são inválidos sem quebrar a sessão", async () => {
    const registry = new ToolRegistry();
    registry.register(timerTool);

    const out = await registry.execute(
      { id: "bad", name: "set_timer", arguments: { seconds: -5 } },
      { timeZone: "America/Sao_Paulo", signal: new AbortController().signal },
    );

    expect(out).toContain("Argumentos inválidos");
  });

  it("ajusta o volume da voz da Kiki (absoluto e relativo) emitindo evento set_volume", async () => {
    const registry = new ToolRegistry();
    registry.register(assistantVolumeTool);

    let vol = 100;
    const ctx = {
      timeZone: "America/Sao_Paulo",
      signal: new AbortController().signal,
      currentVolumePercent: vol,
      setAssistantVolume: (next: number) => {
        vol = next;
      },
    };

    const downOut = JSON.parse(
      await registry.execute(
        { id: "v1", name: "set_assistant_volume", arguments: { action: "down" } },
        ctx,
      ),
    );
    expect(downOut.volumePercent).toBe(80);
    expect(vol).toBe(80);

    const exactOut = JSON.parse(
      await registry.execute(
        { id: "v2", name: "set_assistant_volume", arguments: { volumePercent: 35 } },
        { ...ctx, currentVolumePercent: vol },
      ),
    );
    expect(exactOut.volumePercent).toBe(35);
    expect(vol).toBe(35);
  });
});
