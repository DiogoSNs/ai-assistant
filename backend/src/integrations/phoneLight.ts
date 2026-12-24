import {
  findMatchingDevices,
  normalizeSmartText,
  type DeviceControlInput,
  type DeviceControlResult,
  type SmartDevice,
  type SmartHomeProvider,
  type SmartHomeSnapshot,
} from "./smartHome.js";

/** Quem leva o comando até a lâmpada (hoje, o app Android por Bluetooth). */
export interface LightSwitch {
  isAvailable(): boolean;
  /** Só resolve depois que a lâmpada confirmar o comando ao celular. */
  setLight(on: boolean): Promise<void>;
}

/** Último comando enviado, para "alternar" e "volta como estava". */
export interface LightStateStore {
  load(): boolean | null;
  save(isOn: boolean): void;
}

const ON_OFF_ONLY =
  "Nessa luz eu só consigo ligar e desligar; ainda não sei mudar brilho, cor ou efeito.";

/**
 * Casa com uma luz só, a do quarto, acionada pelo celular.
 * A lâmpada confirma comandos, mas não informa o próprio estado: `isOn` é o último comando.
 */
export class PhoneLightHomeProvider implements SmartHomeProvider {
  public readonly mode = "phone-light" as const;
  private previous: boolean | null = null;

  constructor(
    private readonly light: LightSwitch,
    private readonly store: LightStateStore,
  ) {}

  private device(): SmartDevice {
    return {
      id: "light.quarto",
      name: "Luz do Quarto",
      room: "Quarto",
      kind: "light",
      isOn: this.store.load() ?? false,
      available: this.light.isAvailable(),
    };
  }

  public async listDevices(): Promise<SmartDevice[]> {
    return [this.device()];
  }

  public async getSnapshot(): Promise<SmartHomeSnapshot> {
    return {
      provider: this.mode,
      connected: this.light.isAvailable(),
      devices: await this.listDevices(),
      scenes: ["dormir", "cheguei"],
    };
  }

  private async switchTo(on: boolean): Promise<SmartDevice[]> {
    const before = this.store.load();
    await this.light.setLight(on);
    this.previous = before;
    this.store.save(on);
    return [this.device()];
  }

  public async controlDevice(input: DeviceControlInput): Promise<DeviceControlResult> {
    const current = this.device();
    if (findMatchingDevices([current], input.deviceQuery).length === 0) {
      throw new Error(
        `Não encontrei "${input.deviceQuery}". O único aparelho que eu controlo é a luz do quarto.`,
      );
    }

    const turningOff = input.action === "turn_off" || input.brightnessPct === 0;
    const wantsMore =
      (input.brightnessPct !== undefined && input.brightnessPct < 100) ||
      input.brightnessDelta !== undefined ||
      input.color !== undefined ||
      input.effect !== undefined;
    if (!turningOff && (wantsMore || input.temperatureC !== undefined)) {
      throw new Error(ON_OFF_ONLY);
    }

    let target = !turningOff;
    if (!turningOff && input.action === "toggle") target = !current.isOn;
    if (input.action === "restore") {
      if (this.previous === null) {
        throw new Error("Ainda não mexi na luz do quarto para poder voltar como estava.");
      }
      target = this.previous;
    }
    return { provider: this.mode, affected: await this.switchTo(target) };
  }

  public async activateScene(
    sceneName: string,
  ): Promise<{ scene: string; affected: SmartDevice[] }> {
    const norm = normalizeSmartText(sceneName);
    if (/dorm|noite|soneca/.test(norm)) {
      return { scene: "dormir", affected: await this.switchTo(false) };
    }
    if (/cheg|casa|normal/.test(norm)) {
      return { scene: "cheguei", affected: await this.switchTo(true) };
    }
    throw new Error(`${ON_OFF_ONLY} Cenas que funcionam: dormir e cheguei.`);
  }
}
