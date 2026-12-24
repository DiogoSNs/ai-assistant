import { z } from "zod";
import {
  BUILTIN_SCENES,
  normalizeSmartText,
  type SmartHomeProvider,
} from "../integrations/smartHome.js";
import type { ToolDefinition } from "./types.js";

const ControlDeviceArgsSchema = z.object({
  device: z.string().trim().min(1).max(100),
  action: z
    .enum(["turn_on", "turn_off", "toggle", "set", "restore"])
    .default("turn_on"),
  brightnessPct: z.number().int().min(0).max(100).optional(),
  brightnessDelta: z.number().int().min(-100).max(100).optional(),
  color: z.string().trim().min(1).max(40).optional(),
  effect: z.string().trim().min(1).max(40).optional(),
  temperatureC: z.number().int().min(16).max(30).optional(),
  temperatureDelta: z.number().int().min(-10).max(10).optional(),
});

const SceneArgsSchema = z.object({
  scene: z.string().trim().min(1).max(60),
});

const ConfirmArgsSchema = z.object({
  approve: z.boolean(),
});

function isMassTurnOff(deviceQuery: string, action: string): boolean {
  if (action !== "turn_off") return false;
  const q = normalizeSmartText(deviceQuery);
  return (
    q === "tudo" ||
    q === "todos" ||
    q === "todas" ||
    q === "casa" ||
    q === "casa toda"
  );
}

/**
 * Cria o pacote de ferramentas de Casa Inteligente + Confirmação de Segurança:
 * 1. `smart_home_status`: consulta dispositivos e estados atuais (Home Assistant ou Simulador);
 * 2. `smart_home_control`: liga/desliga, muda brilho, cor RGB e temperatura (pede confirmação para desligar TUDO);
 * 3. `smart_home_scene`: ativa cenas compostas (foco, dormir, relaxar, cinema, cheguei, festa);
 * 4. `confirm_sensitive_action`: aprova ou cancela uma ação crítica pendente (ex.: desligar PC ou desligar tudo).
 */
export function createSmartHomeTools(provider: SmartHomeProvider) {
  const statusTool: ToolDefinition<Record<string, never>> = {
    name: "smart_home_status",
    description:
      "Consulta os dispositivos de casa inteligente cadastrados (lâmpadas, LEDs, tomadas, ar-condicionado, TV) e o estado atual de cada um.",
    activity: "smart_home",
    jsonSchema: {
      type: "object",
      properties: {},
    },
    argsSchema: z.object({}).passthrough().transform(() => ({})),

    async execute(_args, ctx) {
      const snapshot = await provider.getSnapshot(ctx.signal);
      return JSON.stringify(snapshot);
    },
  };

  const controlTool: ToolDefinition<z.infer<typeof ControlDeviceArgsSchema>> = {
    name: "smart_home_control",
    description:
      "Controla dispositivos da casa inteligente: ligar, desligar, alternar, mudar brilho exato ou relativo ('diminui a luz' -> brightnessDelta=-25, 'mais forte' -> +25), mudar cor de lâmpada RGB/branco, ajustar temperatura do ar ou restaurar estado anterior (action='restore' para 'volta a luz como estava antes').",
    activity: "smart_home",
    jsonSchema: {
      type: "object",
      properties: {
        device: {
          type: "string",
          description:
            "Nome do dispositivo ou cômodo (ex.: 'lâmpada do quarto', 'luz', 'fita led', 'ventilador', 'ar-condicionado', 'TV', 'tudo').",
        },
        action: {
          type: "string",
          description: "Ação desejada: turn_on, turn_off, toggle, set ou restore (volta estado anterior).",
          enum: ["turn_on", "turn_off", "toggle", "set", "restore"],
        },
        brightnessPct: {
          type: "integer",
          description: "Brilho exato opcional da lâmpada/LED de 0 a 100.",
        },
        brightnessDelta: {
          type: "integer",
          description:
            "Ajuste relativo de brilho quando o usuário não falar número exato (ex.: -25 para diminuir, +25 para aumentar).",
        },
        color: {
          type: "string",
          description:
            "Cor opcional da lâmpada/LED em português (ex.: 'azul', 'roxo', 'vermelho', 'verde', 'branco quente', 'branco frio').",
        },
        effect: {
          type: "string",
          description:
            "Modo/efeito luminoso opcional (ex.: 'arco-íris' para todas as cores, 'festa', 'respirar').",
        },
        temperatureC: {
          type: "integer",
          description: "Temperatura exata opcional do ar-condicionado em °C (16 a 30).",
        },
        temperatureDelta: {
          type: "integer",
          description: "Ajuste relativo de temperatura (ex.: -2 para diminuir 2 graus, +2 para aumentar).",
        },
      },
      required: ["device", "action"],
    },
    argsSchema: ControlDeviceArgsSchema,

    async execute(args, ctx) {
      // Ação crítica: desligar TODOS os dispositivos da casa de uma vez exige confirmação verbal!
      if (isMassTurnOff(args.device, args.action) && ctx.confirmation) {
        const pending = ctx.confirmation.request(
          "desligar todos os dispositivos da casa",
          async () => {
            const res = await provider.controlDevice({
              deviceQuery: args.device,
              action: "turn_off",
            });
            return JSON.stringify({
              ok: true,
              provider: res.provider,
              affectedCount: res.affected.length,
              affected: res.affected.map((d) => ({
                name: d.name,
                isOn: d.isOn,
              })),
            });
          },
        );
        return JSON.stringify(pending);
      }

      const result = await provider.controlDevice(
        {
          deviceQuery: args.device,
          action: args.action,
          brightnessPct: args.brightnessPct,
          brightnessDelta: args.brightnessDelta,
          color: args.color,
          effect: args.effect,
          temperatureC: args.temperatureC,
          temperatureDelta: args.temperatureDelta,
        },
        ctx.signal,
      );

      return JSON.stringify({
        ok: true,
        provider: result.provider,
        affected: result.affected.map((d) => ({
          name: d.name,
          isOn: d.isOn,
          ...(d.brightnessPct !== undefined
            ? { brightnessPct: d.brightnessPct }
            : {}),
          ...(d.colorName ? { color: d.colorName } : {}),
          ...(d.temperatureC !== undefined
            ? { temperatureC: d.temperatureC }
            : {}),
        })),
      });
    },
  };

  const sceneTool: ToolDefinition<z.infer<typeof SceneArgsSchema>> = {
    name: "smart_home_scene",
    description: `Ativa uma cena personalizada da casa inteligente ajustando luzes e aparelhos juntos. Cenas prontas: ${BUILTIN_SCENES.join(", ")}.`,
    activity: "smart_home",
    jsonSchema: {
      type: "object",
      properties: {
        scene: {
          type: "string",
          description:
            "Nome da cena (ex.: 'foco', 'dormir', 'relaxar', 'cinema', 'cheguei', 'festa').",
        },
      },
      required: ["scene"],
    },
    argsSchema: SceneArgsSchema,

    async execute(args, ctx) {
      const result = await provider.activateScene(args.scene, ctx.signal);
      return JSON.stringify({
        ok: true,
        scene: result.scene,
        affected: result.affected.map((d) => ({
          name: d.name,
          isOn: d.isOn,
          ...(d.brightnessPct !== undefined
            ? { brightnessPct: d.brightnessPct }
            : {}),
          ...(d.colorName ? { color: d.colorName } : {}),
        })),
      });
    },
  };

  const confirmTool: ToolDefinition<z.infer<typeof ConfirmArgsSchema>> = {
    name: "confirm_sensitive_action",
    ownerOnly: true,
    description:
      "Confirma (approve=true) ou cancela (approve=false) uma ação crítica pendente que a Kiki acabou de perguntar se o Didi tem certeza (como desligar/suspender/bloquear o PC ou desligar toda a casa).",
    activity: "smart_home",
    jsonSchema: {
      type: "object",
      properties: {
        approve: {
          type: "boolean",
          description:
            "true se o usuário confirmou ('sim', 'pode fazer', 'confirmo'); false se ele recusou/cancelou ('não', 'cancela', 'deixa quieto').",
        },
      },
      required: ["approve"],
    },
    argsSchema: ConfirmArgsSchema,

    async execute(args, ctx) {
      if (!ctx.confirmation) {
        return JSON.stringify({
          ok: false,
          message: "Nenhuma confirmação pendente nesta sessão.",
        });
      }

      if (args.approve) {
        const res = await ctx.confirmation.confirm();
        return JSON.stringify(res);
      }

      const cancelled = ctx.confirmation.cancel();
      return JSON.stringify({
        ok: true,
        ...cancelled,
        message: cancelled.cancelled
          ? `Ação "${cancelled.description}" cancelada com segurança.`
          : "Não havia nenhuma ação pendente para cancelar.",
      });
    },
  };

  return [statusTool, controlTool, sceneTool, confirmTool] as const;
}
