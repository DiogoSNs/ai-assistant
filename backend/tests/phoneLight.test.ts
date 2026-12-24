import { describe, expect, it } from "vitest";
import { PhoneLightHomeProvider } from "../src/integrations/phoneLight.js";
import { ClientMessageSchema, type ServerMessage } from "../src/protocol/messages.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { createSmartHomeTools } from "../src/tools/smartHomeTools.js";
import { RemoteLightBridge } from "../src/worker/remoteLightBridge.js";

function memoryStore() {
  let isOn: boolean | null = null;
  return { load: () => isOn, save: (value: boolean) => void (isOn = value) };
}

/** Celular de mentira: anota os comandos e responde com sucesso ou com o erro dado. */
function connectPhone(bridge: RemoteLightBridge, error?: string) {
  const commands: boolean[] = [];
  bridge.attach("ws-phone", (msg: ServerMessage) => {
    if (msg.type !== "light_command") return;
    commands.push(msg.on);
    bridge.handleResult({ requestId: msg.requestId, ok: !error, error });
  });
  return commands;
}

describe("Luz do quarto pelo celular", () => {
  it("liga, desliga, alterna e volta como estava", async () => {
    const bridge = new RemoteLightBridge();
    const commands = connectPhone(bridge);
    const home = new PhoneLightHomeProvider(bridge, memoryStore());

    for (const deviceQuery of ["luz", "luzes", "lâmpada do quarto", "light.quarto"]) {
      const res = await home.controlDevice({ deviceQuery, action: "turn_on" });
      expect(res.affected).toMatchObject([{ name: "Luz do Quarto", isOn: true }]);
    }
    await home.controlDevice({ deviceQuery: "luz", action: "toggle" });
    await home.controlDevice({ deviceQuery: "luz", action: "restore" });
    await home.activateScene("dormir");
    expect(commands).toEqual([true, true, true, true, false, true, false]);
    expect((await home.listDevices())[0]?.isOn).toBe(false);
  });

  it("não diz que funcionou quando o celular está fechado ou falhou", async () => {
    const bridge = new RemoteLightBridge();
    const store = memoryStore();
    const tools = new ToolRegistry();
    for (const tool of createSmartHomeTools(new PhoneLightHomeProvider(bridge, store))) {
      tools.register(tool);
    }
    const turnOn = async () =>
      JSON.parse(
        await tools.execute(
          { id: "1", name: "smart_home_control", arguments: { device: "luz", action: "turn_on" } },
          { timeZone: "America/Sao_Paulo", signal: new AbortController().signal },
        ),
      );

    expect(await turnOn()).toEqual({ error: expect.stringMatching(/aberta no celular/) });
    connectPhone(bridge, "O Bluetooth do celular está desligado.");
    expect(await turnOn()).toEqual({ error: "O Bluetooth do celular está desligado." });
    expect(store.load()).toBeNull();
  });

  it("recusa brilho, cor e aparelhos que não existem sem mexer na luz", async () => {
    const bridge = new RemoteLightBridge();
    const commands = connectPhone(bridge);
    const home = new PhoneLightHomeProvider(bridge, memoryStore());

    await expect(
      home.controlDevice({ deviceQuery: "luz", action: "set", color: "azul" }),
    ).rejects.toThrow(/só consigo ligar e desligar/);
    await expect(
      home.controlDevice({ deviceQuery: "luz", action: "set", brightnessPct: 30 }),
    ).rejects.toThrow(/só consigo ligar e desligar/);
    await expect(
      home.controlDevice({ deviceQuery: "ventilador", action: "turn_on" }),
    ).rejects.toThrow(/Não encontrei/);
    await expect(home.activateScene("festa")).rejects.toThrow(/dormir e cheguei/);
    expect(commands).toEqual([]);
  });

  it("desiste se o celular não responde, desconecta ou é trocado por outra conexão", async () => {
    const bridge = new RemoteLightBridge(20);
    bridge.attach("ws-1", () => {});
    await expect(bridge.setLight(true)).rejects.toThrow(/não respondeu/);

    const waiting = bridge.setLight(true);
    bridge.detach("ws-1");
    await expect(waiting).rejects.toThrow(/desconectou/);

    // A conexão antiga cai depois que a nova já entrou: a nova continua valendo
    connectPhone(bridge);
    bridge.detach("ws-1");
    expect(bridge.isAvailable()).toBe(true);
    await expect(bridge.setLight(false)).resolves.toBeUndefined();
  });

  it("aceita no protocolo a apresentação e a resposta do app", () => {
    const hello = ClientMessageSchema.parse({
      type: "hello",
      deviceId: "kiki-virtual-body",
      clientType: "simulator",
      protocolVersion: 1,
      capabilities: { audio: true, lightControl: true },
    });
    expect(hello).toMatchObject({ capabilities: { lightControl: true } });
    expect(
      ClientMessageSchema.safeParse({ type: "light_command_result", requestId: "x", ok: true }).success,
    ).toBe(true);
  });
});
