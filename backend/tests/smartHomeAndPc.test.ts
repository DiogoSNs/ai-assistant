import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerRoutes } from "../src/app.js";
import { BrainService } from "../src/brain/brainService.js";
import { LLMRouter } from "../src/brain/llmRouter.js";
import { MockLLMProvider } from "../src/brain/providers/mockProvider.js";
import { MockPcControlProvider } from "../src/integrations/pcControl.js";
import {
  HomeAssistantProvider,
  VirtualHomeProvider,
  WebhookBridgeSmartHomeProvider,
  findMatchingDevices,
  resolveColorRgb,
} from "../src/integrations/smartHome.js";
import { ConfirmationManager } from "../src/tools/confirmationManager.js";
import { createPcControlTool } from "../src/tools/pcTools.js";
import { createSmartHomeTools } from "../src/tools/smartHomeTools.js";

function jsonRes(body: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Casa Inteligente — VirtualHomeProvider e HomeAssistantProvider (Etapa 4)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("controla luz (brilho/cor), ar-condicionado e ativa cenas no simulador virtual", async () => {
    const home = new VirtualHomeProvider();
    const [statusTool, controlTool, sceneTool] = createSmartHomeTools(home);
    const ctx = {
      timeZone: "America/Sao_Paulo",
      signal: new AbortController().signal,
    };

    expect(resolveColorRgb("roxo")?.rgb).toEqual([155, 75, 255]);

    const resLight = JSON.parse(
      await controlTool.execute(
        {
          device: "lâmpada do quarto",
          action: "set",
          brightnessPct: 45,
          color: "azul",
        },
        ctx,
      ),
    );
    expect(resLight.ok).toBe(true);
    expect(resLight.affected[0]).toMatchObject({
      name: "Lâmpada do Quarto",
      isOn: true,
      brightnessPct: 45,
      color: "azul",
    });

    const resAc = JSON.parse(
      await controlTool.execute(
        { device: "ar-condicionado", action: "set", temperatureC: 21 },
        ctx,
      ),
    );
    expect(resAc.affected[0].temperatureC).toBe(21);

    const resScene = JSON.parse(await sceneTool.execute({ scene: "cinema" }, ctx));
    expect(resScene.scene).toBe("cinema");

    const snap = JSON.parse(await statusTool.execute({}, ctx));
    const tv = snap.devices.find((d: { id: string }) => d.id === "media_player.tv_sala");
    expect(tv.isOn).toBe(true);
  });

  it("conecta no Home Assistant real e controla 1 lâmpada Tuya com cor RGB e brilho", async () => {
    const serviceCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/states")) {
        return jsonRes([
          {
            entity_id: "light.lampada_tuya_quarto",
            state: "off",
            attributes: { friendly_name: "Lâmpada Tuya" },
          },
          {
            entity_id: "sensor.cpu_temp",
            state: "45",
            attributes: { friendly_name: "CPU" },
          },
        ]);
      }
      if (url.includes("/api/services/") && init?.method === "POST") {
        serviceCalls.push({
          url,
          body: JSON.parse(String(init.body)),
        });
        return jsonRes([]);
      }
      return jsonRes({}, 404);
    });

    const ha = new HomeAssistantProvider({
      baseUrl: "http://localhost:8123",
      token: "ha-secret-token",
      fetchImpl: fetchMock,
    });

    const [, controlTool, sceneTool] = createSmartHomeTools(ha);
    const ctx = {
      timeZone: "America/Sao_Paulo",
      signal: new AbortController().signal,
    };

    // Mesmo dizendo só "lâmpada", encontra automaticamente a única lâmpada Tuya cadastrada!
    const out = JSON.parse(
      await controlTool.execute(
        { device: "lâmpada", action: "turn_on", brightnessPct: 75, color: "roxo" },
        ctx,
      ),
    );
    expect(out.provider).toBe("home-assistant");
    expect(serviceCalls[0]).toEqual({
      url: "http://localhost:8123/api/services/light/turn_on",
      body: {
        entity_id: "light.lampada_tuya_quarto",
        brightness_pct: 75,
        rgb_color: [155, 75, 255],
      },
    });

    // Cena "dormir" desliga a lâmpada Tuya mesmo sem cena nativa no HA
    await sceneTool.execute({ scene: "dormir" }, ctx);
    expect(serviceCalls.at(-1)).toEqual({
      url: "http://localhost:8123/api/services/light/turn_off",
      body: { entity_id: "light.lampada_tuya_quarto" },
    });

    // Branco quente envia color_temp_kelvin (LED branco CCT forte na Tuya) em vez de rgb_color
    await controlTool.execute(
      { device: "lâmpada", action: "set", color: "branco quente" },
      ctx,
    );
    expect(serviceCalls.at(-1)?.body).toEqual({
      entity_id: "light.lampada_tuya_quarto",
      color_temp_kelvin: 2700,
    });
  });

  it("controla 2 lâmpadas do mesmo quarto sincronizadas em 1 chamada quando empatam na busca", async () => {
    const serviceCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/states")) {
        return jsonRes([
          {
            entity_id: "light.quarto_1",
            state: "on",
            attributes: { friendly_name: "Quarto Lâmpada 1" },
          },
          {
            entity_id: "light.quarto_2",
            state: "on",
            attributes: { friendly_name: "Quarto Lâmpada 2" },
          },
        ]);
      }
      if (url.includes("/api/services/") && init?.method === "POST") {
        serviceCalls.push({ url, body: JSON.parse(String(init.body)) });
        return jsonRes([]);
      }
      return jsonRes({}, 404);
    });

    const ha = new HomeAssistantProvider({
      baseUrl: "http://localhost:8123",
      token: "tok",
      fetchImpl: fetchMock,
    });
    const [, controlTool] = createSmartHomeTools(ha);
    const ctx = {
      timeZone: "America/Sao_Paulo",
      signal: new AbortController().signal,
    };

    // "luz do quarto" empata nas duas -> apaga as duas juntas em 1 única chamada!
    const outBoth = JSON.parse(
      await controlTool.execute({ device: "luz do quarto", action: "turn_off" }, ctx),
    );
    expect(outBoth.affected).toHaveLength(2);
    expect(serviceCalls[0]).toEqual({
      url: "http://localhost:8123/api/services/light/turn_off",
      body: { entity_id: ["light.quarto_1", "light.quarto_2"] },
    });

    // "lâmpada 2" é específica -> mexe só na 2!
    const outOne = JSON.parse(
      await controlTool.execute({ device: "lâmpada 2", action: "turn_on" }, ctx),
    );
    expect(outOne.affected).toHaveLength(1);
    expect(serviceCalls[1]?.body).toEqual({ entity_id: "light.quarto_2" });
  });

  it("cena 'relaxar' existe no simulador e um aparelho offline não derruba a cena no Home Assistant", async () => {
    const virtual = await new VirtualHomeProvider().activateScene("relaxar");
    expect(virtual.scene).toBe("relaxar");
    expect(virtual.affected.length).toBeGreaterThan(0);

    const makeHome = (offline: string[]) =>
      new HomeAssistantProvider({
        baseUrl: "http://ha",
        token: "t",
        fetchImpl: (async (input, init) => {
          if (String(input).endsWith("/api/states")) {
            return jsonRes([
              { entity_id: "light.a", state: "on", attributes: { friendly_name: "Abajur" } },
              { entity_id: "light.b", state: "on", attributes: { friendly_name: "Teto" } },
            ]);
          }
          const { entity_id } = JSON.parse(String(init?.body)) as { entity_id: string };
          return offline.includes(entity_id) ? jsonRes({}, 500) : jsonRes([]);
        }) as typeof fetch,
      });

    const partial = await makeHome(["light.a"]).activateScene("relaxar");
    expect(partial.affected.map((d) => d.id)).toEqual(["light.b"]);
    await expect(
      makeHome(["light.a", "light.b"]).activateScene("relaxar"),
    ).rejects.toThrow();
  });

  it("nunca confunde 'luz da sala' com 'TV da Sala' e suporta brilho relativo + restore", async () => {
    const home = new VirtualHomeProvider();
    const devices = await home.listDevices();

    // Existe "TV da Sala" mas não existe luz na sala -> NÃO pode acertar a TV!
    expect(findMatchingDevices(devices, "luz da sala")).toEqual([]);
    expect(findMatchingDevices(devices, "TV da sala")[0]?.id).toBe(
      "media_player.tv_sala",
    );

    const [, controlTool] = createSmartHomeTools(home);
    const ctx = {
      timeZone: "America/Sao_Paulo",
      signal: new AbortController().signal,
    };

    // Diminui brilho relativo da luz do quarto (80 -> 55) e depois restaura (55 -> 80)
    const dimmed = JSON.parse(
      await controlTool.execute(
        { device: "lâmpada do quarto", action: "set", brightnessDelta: -25 },
        ctx,
      ),
    );
    expect(dimmed.affected[0].brightnessPct).toBe(55);

    const restored = JSON.parse(
      await controlTool.execute(
        { device: "lâmpada do quarto", action: "restore" },
        ctx,
      ),
    );
    expect(restored.affected[0].brightnessPct).toBe(80);
  });

  it("injeta aviso de ação crítica pendente no prompt do BrainService para evitar loop de confirmação", async () => {
    const confirmation = new ConfirmationManager(30_000);
    confirmation.request("desligar o computador", async () => "ok");

    let seenSystemPrompt = "";
    const brain = new BrainService({
      router: new LLMRouter({
        providers: [
          new MockLLMProvider((messages) => {
            seenSystemPrompt = messages[0]?.content ?? "";
            return { text: "Ok!", mood: "focused" };
          }),
        ],
      }),
    });

    await brain.respond("sim", { confirmation });
    expect(seenSystemPrompt).toContain("AÇÃO CRÍTICA PENDENTE DE CONFIRMAÇÃO");
    expect(seenSystemPrompt).toContain("desligar o computador");
  });

  it("ativa cena festa (modo arco-íris) e encaminha evento para webhook do Android antigo", async () => {
    const bridgeCalls: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      bridgeCalls.push(JSON.parse(String(init?.body)));
      return jsonRes({ ok: true });
    });

    const bridged = new WebhookBridgeSmartHomeProvider(new VirtualHomeProvider(), {
      webhookUrl: "http://192.168.1.50:8080/kiki",
      fetchImpl: fetchMock,
    });
    const [, controlTool, sceneTool] = createSmartHomeTools(bridged);
    const ctx = {
      timeZone: "America/Sao_Paulo",
      signal: new AbortController().signal,
    };

    const festa = JSON.parse(await sceneTool.execute({ scene: "festa" }, ctx));
    expect(festa.scene).toBe("festa");
    expect(bridgeCalls[0]).toEqual({ type: "scene", scene: "festa" });

    await controlTool.execute(
      { device: "lâmpada do quarto", action: "set", effect: "todas as cores" },
      ctx,
    );
    expect(bridgeCalls[1]).toMatchObject({
      type: "device_control",
      effect: "arco-íris",
    });
  });
});

describe("Controle do PC Windows & Hierarquia de Confirmação de Segurança (Ultron)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("só fecha aplicativos e a própria Kiki depois da confirmação", async () => {
    const pc = new MockPcControlProvider();
    const confirmation = new ConfirmationManager(30_000);
    const tool = createPcControlTool(pc);
    const ctx = {
      timeZone: "America/Sao_Paulo",
      signal: new AbortController().signal,
      confirmation,
    };

    const askApp = JSON.parse(
      await tool.execute({ action: "close_app", appName: "spotify", step: 15 }, ctx),
    );
    expect(askApp.confirmationRequired).toBe(true);
    expect(pc.lastAction).toBeUndefined();
    confirmation.beginTurn();
    await confirmation.confirm();
    expect(pc.lastAction).toBe("close:spotify");

    // "fecha o aplicativo Kiki" também vale como fechar a própria Kiki
    const askKiki = JSON.parse(
      await tool.execute({ action: "close_app", appName: "Kiki", step: 15 }, ctx),
    );
    expect(askKiki.confirmationRequired).toBe(true);
    expect(pc.lastAction).toBe("close:spotify");
    confirmation.beginTurn();
    await confirmation.confirm();
    expect(pc.lastAction).toBe("quit_kiki");
  });

  it("ajusta volume/mudo/mídia direto, mas exige confirmação verbal antes de desligar PC ou casa inteira", async () => {
    const home = new VirtualHomeProvider();
    const pc = new MockPcControlProvider();
    const confirmation = new ConfirmationManager(30_000);
    const [, shControl, , confirmTool] = createSmartHomeTools(home);
    const pcTool = createPcControlTool(pc);
    const ctx = {
      timeZone: "America/Sao_Paulo",
      signal: new AbortController().signal,
      confirmation,
    };

    // Ações seguras executam imediatamente e guardam volume anterior para restaurar
    const volOut = JSON.parse(
      await pcTool.execute({ action: "set_volume", volumePercent: 30, step: 15 }, ctx),
    );
    expect(volOut.volumePercent).toBe(30);
    expect(volOut.previousVolumePercent).toBe(60);

    const restoredOut = JSON.parse(
      await pcTool.execute({ action: "restore_volume", step: 15 }, ctx),
    );
    expect(restoredOut.volumePercent).toBe(60);

    await pcTool.execute({ action: "media_play_pause", step: 15 }, ctx);
    expect(pc.lastAction).toBe("media:play_pause");

    // Ação crítica: desligar PC -> NÃO executa na primeira chamada!
    const askShutdown = JSON.parse(
      await pcTool.execute({ action: "shutdown", step: 15 }, ctx),
    );
    expect(askShutdown.confirmationRequired).toBe(true);
    expect(pc.lastAction).toBe("media:play_pause"); // ainda NÃO desligou!

    // Usuário cancela -> continua seguro
    const cancelled = JSON.parse(
      await confirmTool.execute({ approve: false }, ctx),
    );
    expect(cancelled.cancelled).toBe(true);
    expect(pc.lastAction).toBe("media:play_pause");

    // Usuário pede para desligar TUDO da casa -> pede confirmação e depois confirma
    const askAllOff = JSON.parse(
      await shControl.execute({ device: "tudo", action: "turn_off" }, ctx),
    );
    expect(askAllOff.confirmationRequired).toBe(true);

    // A IA não pode confirmar sozinha na mesma resposta em que pediu
    const selfConfirmed = JSON.parse(
      await confirmTool.execute({ approve: true }, ctx),
    );
    expect(selfConfirmed.executed).toBe(false);
    expect((await home.listDevices()).some((d) => d.isOn)).toBe(true);

    // Só depois de uma nova fala do usuário a confirmação vale
    confirmation.beginTurn();

    const confirmed = JSON.parse(
      await confirmTool.execute({ approve: true }, ctx),
    );
    expect(confirmed.executed).toBe(true);
    const devicesAfter = await home.listDevices();
    expect(devicesAfter.every((d) => !d.isOn)).toBe(true);
  });

  it("expira automaticamente confirmação pendente após 30 segundos", async () => {
    vi.useFakeTimers();
    const confirmation = new ConfirmationManager(30_000);
    let ran = false;

    confirmation.request("desligar o computador", async () => {
      ran = true;
      return "ok";
    });
    expect(confirmation.hasPending()).toBe(true);

    vi.advanceTimersByTime(31_000);
    expect(confirmation.hasPending()).toBe(false);
    const res = await confirmation.confirm();
    expect(res.executed).toBe(false);
    expect(ran).toBe(false);
  });

  it("expõe rotas HTTP /api/smart-home/state, /toggle e /scene para o painel ao vivo", async () => {
    const home = new VirtualHomeProvider();
    const pc = new MockPcControlProvider();
    const dummyUpgrade = (() => async (_c: unknown, next: () => Promise<void>) =>
      next()) as unknown as Parameters<typeof registerRoutes>[1]["upgradeWebSocket"];

    const app = registerRoutes(new Hono(), {
      upgradeWebSocket: dummyUpgrade,
      smartHome: home,
      pcControl: pc,
    });

    const stateRes = await app.request("/api/smart-home/state");
    expect(stateRes.status).toBe(200);
    const stateJson = (await stateRes.json()) as {
      smartHome: { provider: string; devices: unknown[] };
      pc: { volumePercent: number };
    };
    expect(stateJson.smartHome.provider).toBe("virtual-home");
    expect(stateJson.smartHome.devices.length).toBeGreaterThanOrEqual(5);
    expect(stateJson.pc.volumePercent).toBe(60);

    const toggleRes = await app.request("/api/smart-home/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: "light.quarto" }),
    });
    expect(toggleRes.status).toBe(200);
    const toggleJson = (await toggleRes.json()) as { affected: Array<{ isOn: boolean }> };
    expect(toggleJson.affected[0]?.isOn).toBe(false);

    const sceneRes = await app.request("/api/smart-home/scene", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scene: "foco" }),
    });
    expect(sceneRes.status).toBe(200);
    const sceneJson = (await sceneRes.json()) as { scene: string };
    expect(sceneJson.scene).toBe("foco");
  });
});
