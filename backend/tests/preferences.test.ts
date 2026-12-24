import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, type ServerMessage } from "../src/protocol/messages.js";
import type { SessionPreferences } from "../src/session/preferences.js";
import { AssistantSession } from "../src/session/sessionManager.js";
import { BrainService } from "../src/brain/brainService.js";
import { LLMRouter } from "../src/brain/llmRouter.js";
import { assistantVolumeTool } from "../src/tools/volumeTool.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { createSelfConfigTools } from "../src/tools/selfConfigTools.js";
import type { LLMProvider } from "../src/brain/types.js";

const hello = (deviceId: string) => ({
  type: "hello" as const,
  deviceId,
  clientType: "simulator" as const,
  protocolVersion: PROTOCOL_VERSION,
  capabilities: { alwaysStandby: true },
});

/** IA de mentira que chama uma ferramenta quando ouve o pedido e depois confirma. */
function brainThatCalls(name: string, args: Record<string, unknown>) {
  const provider: LLMProvider = {
    name: "groq",
    model: "mock",
    generate: async (messages) =>
      messages.at(-1)?.role === "user"
        ? { kind: "tool_calls", toolCalls: [{ id: "1", name, arguments: args }] }
        : { kind: "reply", reply: { text: "Pronto!", mood: "happy" } },
  };
  const tools = new ToolRegistry();
  tools.register(assistantVolumeTool);
  createSelfConfigTools({ hasTavilySearch: false, hasGeminiSearch: false }).forEach((t) => tools.register(t));
  return new BrainService({ router: new LLMRouter({ providers: [provider] }), tools });
}

describe("Preferências que sobrevivem à reconexão", () => {
  function memoryStore() {
    let saved: SessionPreferences = {};
    return { load: () => saved, save: (next: SessionPreferences) => void (saved = next) };
  }

  it("guarda a voz para todos os aparelhos e o volume só do aparelho que pediu", async () => {
    const preferences = memoryStore();
    const connect = async (deviceId: string, brain?: BrainService) => {
      const events: ServerMessage[] = [];
      const session = new AssistantSession((m) => events.push(m), { preferences, brain });
      await session.handleMessage(hello(deviceId));
      return { session, events };
    };

    const voice = await connect("celular", brainThatCalls("configure_kiki", { voice: "Leda" }));
    await voice.session.handleMessage({ type: "user_text", text: "troca a voz" });
    const volume = await connect("celular", brainThatCalls("set_assistant_volume", { volumePercent: 40 }));
    await volume.session.handleMessage({ type: "user_text", text: "fala mais baixo" });
    expect(volume.session.volumePercent).toBe(40);

    const phone = await connect("celular");
    expect(phone.session.voice).toBe("Leda");
    expect(phone.events).toContainEqual({ type: "set_volume", volumePercent: 40 });

    const pc = await connect("pc");
    expect(pc.session.voice).toBe("Leda");
    expect(pc.events.some((e) => e.type === "set_volume")).toBe(false);
    for (const { session } of [voice, volume, phone, pc]) session.dispose();
  });

  it("ignora uma voz salva que não existe mais", () => {
    const session = new AssistantSession(() => {}, {
      preferences: { load: () => ({ voice: "Sumiu" }), save: () => {} },
      defaultVoice: "Leda",
    });
    expect(session.voice).toBe("Leda");
    session.dispose();
  });
});

describe("Dois aparelhos ouvindo o mesmo 'Kiki'", () => {
  it("só o primeiro responde; o botão do outro continua funcionando", async () => {
    const sessions: AssistantSession[] = [];
    const connect = async (deviceId: string) => {
      const events: ServerMessage[] = [];
      const session: AssistantSession = new AssistantSession((m) => events.push(m), {
        isBusyElsewhere: () => sessions.some((other) => other !== session && other.isEngaged),
      });
      sessions.push(session);
      await session.handleMessage(hello(deviceId));
      return { session, events };
    };
    const pc = await connect("pc");
    const phone = await connect("celular");

    await pc.session.handleMessage({ type: "wake_word", keyword: "kiki" });
    await phone.session.handleMessage({ type: "wake_word", keyword: "kiki" });
    expect(pc.session.state).toBe("listening");
    expect(phone.session.state).toBe("standby");
    expect(phone.events.at(-1)).toMatchObject({ state: "standby", reason: "answered_elsewhere" });

    await phone.session.handleMessage({ type: "wake_word", keyword: "tap" });
    expect(phone.session.state).toBe("listening");
    sessions.forEach((session) => session.dispose());
  });
});
