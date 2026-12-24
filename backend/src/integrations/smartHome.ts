import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// ============================================================================
// Provedores de Casa Inteligente (Home Assistant Real + Simulador Virtual)
// ============================================================================

export type SmartDeviceKind = "light" | "switch" | "climate" | "media_player";

/** De onde vêm os aparelhos: Home Assistant, simulador ou a luz real acionada pelo celular. */
export type SmartHomeMode = "home-assistant" | "virtual-home" | "phone-light";

export interface SmartDevice {
  id: string;
  name: string;
  room?: string;
  kind: SmartDeviceKind;
  isOn: boolean;
  /** false quando o aparelho existe no Home Assistant mas está offline (ex.: interruptor físico desligado). */
  available?: boolean;
  /** Brilho de 0 a 100 (apenas para lâmpadas/LEDs). */
  brightnessPct?: number;
  /** Cor em nome amigável ou hex (ex.: "#ff3b30"). */
  colorName?: string;
  rgbColor?: [number, number, number];
  /** Efeito luminoso opcional (ex.: "arco-íris", "festa", "respirar"). */
  effect?: string;
  /** Temperatura alvo em °C (apenas para ar-condicionado/clima). */
  temperatureC?: number;
}

export interface SmartHomeSnapshot {
  provider: SmartHomeMode;
  connected: boolean;
  devices: SmartDevice[];
  scenes: string[];
  error?: string;
}

export interface DeviceControlInput {
  deviceQuery: string;
  action: "turn_on" | "turn_off" | "toggle" | "set" | "restore";
  brightnessPct?: number;
  brightnessDelta?: number;
  color?: string;
  effect?: string;
  temperatureC?: number;
  temperatureDelta?: number;
}

export interface DeviceControlResult {
  provider: SmartHomeMode;
  affected: SmartDevice[];
}

export interface SmartHomeProvider {
  readonly mode: SmartHomeMode;
  listDevices(signal?: AbortSignal): Promise<SmartDevice[]>;
  getSnapshot(signal?: AbortSignal): Promise<SmartHomeSnapshot>;
  controlDevice(
    input: DeviceControlInput,
    signal?: AbortSignal,
  ): Promise<DeviceControlResult>;
  activateScene(
    sceneName: string,
    signal?: AbortSignal,
  ): Promise<{ scene: string; affected: SmartDevice[] }>;
}

// ============================================================================
// Utilitários de Normalização, Cores e Cenas Padrão
// ============================================================================

export function normalizeSmartText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export interface ResolvedLightColor {
  label: string;
  rgb: [number, number, number];
  /** Para tons de branco, aciona LEDs brancos CCT reais (muito mais fortes em lâmpadas Tuya). */
  colorTempKelvin?: number;
}

const COLOR_MAP: Record<string, ResolvedLightColor> = {
  branco: { label: "branco", rgb: [255, 255, 255], colorTempKelvin: 4000 },
  "branco neutro": { label: "branco", rgb: [255, 255, 255], colorTempKelvin: 4000 },
  "branco frio": { label: "branco frio", rgb: [235, 245, 255], colorTempKelvin: 6000 },
  frio: { label: "branco frio", rgb: [235, 245, 255], colorTempKelvin: 6000 },
  "branco quente": { label: "branco quente", rgb: [255, 214, 153], colorTempKelvin: 2700 },
  quente: { label: "branco quente", rgb: [255, 214, 153], colorTempKelvin: 2700 },
  amarelo: { label: "amarelo", rgb: [255, 215, 0] },
  laranja: { label: "laranja", rgb: [255, 128, 0] },
  vermelho: { label: "vermelho", rgb: [255, 45, 45] },
  rosa: { label: "rosa", rgb: [255, 75, 165] },
  roxo: { label: "roxo", rgb: [155, 75, 255] },
  lilas: { label: "lilás", rgb: [186, 130, 255] },
  violeta: { label: "violeta", rgb: [138, 43, 226] },
  azul: { label: "azul", rgb: [40, 120, 255] },
  ciano: { label: "ciano", rgb: [0, 225, 255] },
  verde: { label: "verde", rgb: [45, 220, 95] },
};

/** Resolve nomes de cores em português (ou #RRGGBB) para RGB ou Kelvin compatível com Tuya/HA. */
export function resolveColorRgb(color?: string): ResolvedLightColor | undefined {
  if (!color) return undefined;
  const norm = normalizeSmartText(color);
  if (COLOR_MAP[norm]) return COLOR_MAP[norm];

  // Prioriza chaves mais específicas primeiro (ex.: "branco quente" antes de "branco")
  const orderedKeys = Object.keys(COLOR_MAP).sort((a, b) => b.length - a.length);
  for (const key of orderedKeys) {
    if (norm.includes(key)) return COLOR_MAP[key];
  }

  const hex = norm.match(/^#?([0-9a-f]{6})$/i);
  if (hex) {
    const num = parseInt(hex[1]!, 16);
    return {
      label: `#${hex[1]}`,
      rgb: [(num >> 16) & 255, (num >> 8) & 255, num & 255],
    };
  }
  return undefined;
}

export const BUILTIN_SCENES = [
  "foco",
  "dormir",
  "relaxar",
  "cinema",
  "cheguei",
  "festa",
] as const;
export type BuiltinScene = (typeof BUILTIN_SCENES)[number];

/** Normaliza efeitos luminosos falados em português (ex.: "todas as cores" -> "arco-íris"). */
export function normalizeLightEffect(effect?: string): string | undefined {
  if (!effect) return undefined;
  const norm = normalizeSmartText(effect);
  if (
    norm.includes("arco") ||
    norm.includes("rainbow") ||
    norm.includes("todas as cores") ||
    norm.includes("colorid") ||
    norm.includes("rgb") ||
    norm.includes("ciclo")
  ) {
    return "arco-íris";
  }
  if (norm.includes("festa") || norm.includes("party") || norm.includes("balada")) {
    return "festa";
  }
  if (norm.includes("respir") || norm.includes("suave") || norm.includes("pulse")) {
    return "respirar";
  }
  if (norm.includes("nenhum") || norm.includes("parar") || norm.includes("off")) {
    return "none";
  }
  return effect.trim();
}

/** Detecta se a consulta exige um tipo específico de aparelho (evita confundir 'luz da sala' com 'TV da Sala'). */
function inferRequestedKind(tokens: string[]): SmartDeviceKind | null {
  if (tokens.some((t) => ["luz", "luzes", "lampada", "lampadas", "led", "fita", "abajur", "tuya"].includes(t))) {
    return "light";
  }
  if (tokens.some((t) => ["tv", "televisao", "televisor"].includes(t))) {
    return "media_player";
  }
  if (tokens.some((t) => ["ar", "condicionado", "clima", "ar-condicionado"].includes(t))) {
    return "climate";
  }
  if (tokens.some((t) => ["tomada", "ventilador", "interruptor"].includes(t))) {
    return "switch";
  }
  return null;
}

/** Localiza um ou mais dispositivos pelo nome parcial, cômodo ou tipo em português. */
export function findMatchingDevices(
  devices: SmartDevice[],
  query: string,
): SmartDevice[] {
  const q = normalizeSmartText(query);

  if (
    q === "tudo" ||
    q === "todos" ||
    q === "todas" ||
    q === "casa" ||
    q === "casa toda"
  ) {
    return devices;
  }

  // Correspondência direta por ID ou nome exato
  const exact = devices.filter(
    (d) =>
      normalizeSmartText(d.id) === q || normalizeSmartText(d.name) === q,
  );
  if (exact.length > 0) return exact;

  // Todas as luzes / lâmpadas
  if (q === "luzes" || q === "todas as luzes" || q === "lampadas") {
    return devices.filter((d) => d.kind === "light");
  }

  // Busca por tokens do nome/cômodo (mantém números de 1 dígito como "1", "2" em "lâmpada 2")
  const stopWords = new Set(["a", "o", "as", "os", "do", "da", "dos", "das", "de", "no", "na"]);
  const tokens = q
    .split(/\s+/)
    .filter((t) => (t.length >= 2 || /^\d+$/.test(t)) && !stopWords.has(t));

  const requestedKind = inferRequestedKind(tokens);
  const candidates = requestedKind
    ? devices.filter((d) => d.kind === requestedKind)
    : devices;

  if (candidates.length === 0) {
    return [];
  }

  // Palavras de cômodo/identificador que não sejam apenas o tipo genérico do aparelho
  const genericKindWords = new Set([
    "luz",
    "luzes",
    "lampada",
    "lampadas",
    "tuya",
    "tomada",
    "tv",
    "televisao",
    "ar",
    "condicionado",
    "clima",
  ]);
  const specificTokens = tokens.filter((t) => !genericKindWords.has(t));

  const scored = candidates
    .map((d) => {
      const hay = normalizeSmartText(`${d.name} ${d.room ?? ""} ${d.id}`);
      let specificHits = 0;
      let score = requestedKind ? 1 : 0;

      for (const t of specificTokens) {
        if (hay.includes(t)) {
          specificHits += 1;
          score += 4;
        }
      }
      for (const t of tokens) {
        if (hay.includes(t)) score += 1;
      }
      return { device: d, score, specificHits };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  // Se o usuário pediu um cômodo específico (ex.: "luz da sala") e NENHUM candidato do tipo tem esse cômodo:
  // só aceita fallback se existir apenas 1 aparelho daquele tipo cadastrado (ex.: 1 única lâmpada Tuya no HA).
  if (specificTokens.length > 0 && scored[0]?.specificHits === 0) {
    if (candidates.length === 1) {
      return [candidates[0]!];
    }
    return [];
  }

  if (scored.length > 0) {
    // Se múltiplos dispositivos empatarem no topo (ex.: 2 lâmpadas no mesmo quarto),
    // retorna todos juntos para acender/apagar o quarto inteiro sincronizado!
    const top = scored[0]!;
    const tied = scored
      .filter(
        (item) =>
          item.score === top.score && item.specificHits === top.specificHits,
      )
      .map((item) => item.device);
    return tied;
  }

  return [];
}

// ============================================================================
// 1. VirtualHomeProvider (Casa Simulada Local — funciona hoje sem Docker)
// ============================================================================

export interface VirtualHomeStore {
  load(): SmartDevice[] | null;
  save(devices: SmartDevice[]): void;
}

export class FileVirtualHomeStore implements VirtualHomeStore {
  private readonly filePath: string;

  constructor(
    filePath: string = resolve(process.cwd(), "data", "virtual-home.json"),
  ) {
    this.filePath = filePath;
  }

  public load(): SmartDevice[] | null {
    try {
      const raw = readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as SmartDevice[]) : null;
    } catch {
      return null;
    }
  }

  public save(devices: SmartDevice[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(devices, null, 2), "utf-8");
  }
}

export function createDefaultVirtualDevices(): SmartDevice[] {
  return [
    {
      id: "light.quarto",
      name: "Lâmpada do Quarto",
      room: "Quarto",
      kind: "light",
      isOn: true,
      brightnessPct: 80,
      colorName: "branco quente",
      rgbColor: [255, 214, 153],
    },
    {
      id: "light.mesa",
      name: "Fita LED da Mesa",
      room: "Quarto",
      kind: "light",
      isOn: false,
      brightnessPct: 70,
      colorName: "roxo",
      rgbColor: [155, 75, 255],
    },
    {
      id: "switch.ventilador",
      name: "Tomada do Ventilador",
      room: "Quarto",
      kind: "switch",
      isOn: false,
    },
    {
      id: "climate.ar_quarto",
      name: "Ar-Condicionado do Quarto",
      room: "Quarto",
      kind: "climate",
      isOn: false,
      temperatureC: 23,
    },
    {
      id: "media_player.tv_sala",
      name: "TV da Sala",
      room: "Sala",
      kind: "media_player",
      isOn: false,
    },
  ];
}

export class VirtualHomeProvider implements SmartHomeProvider {
  public readonly mode = "virtual-home" as const;
  private readonly store?: VirtualHomeStore;
  private devices: SmartDevice[];
  /** Guarda o estado anterior de cada dispositivo para suportar "volta como estava antes". */
  private readonly previousStates = new Map<string, SmartDevice>();

  constructor(store?: VirtualHomeStore) {
    this.store = store;
    const loaded = store?.load();
    this.devices =
      loaded && loaded.length > 0 ? loaded : createDefaultVirtualDevices();
  }

  private persist(): void {
    this.store?.save(this.devices);
  }

  public async listDevices(): Promise<SmartDevice[]> {
    return this.devices.map((d) => ({ ...d }));
  }

  public async getSnapshot(): Promise<SmartHomeSnapshot> {
    return {
      provider: this.mode,
      connected: true,
      devices: await this.listDevices(),
      scenes: [...BUILTIN_SCENES],
    };
  }

  public async controlDevice(
    input: DeviceControlInput,
  ): Promise<DeviceControlResult> {
    const matches = findMatchingDevices(this.devices, input.deviceQuery);
    if (matches.length === 0) {
      throw new Error(
        `Não encontrei nenhum dispositivo parecido com "${input.deviceQuery}". Disponíveis: ${this.devices.map((d) => d.name).join(", ")}.`,
      );
    }

    const resolvedColor = resolveColorRgb(input.color);
    const affected: SmartDevice[] = [];

    for (const dev of matches) {
      if (input.action === "restore") {
        const prev = this.previousStates.get(dev.id);
        if (!prev) {
          throw new Error(
            `Ainda não alterei "${dev.name}" antes para poder voltar ao estado anterior.`,
          );
        }
        this.previousStates.set(dev.id, { ...dev });
        Object.assign(dev, prev);
        affected.push({ ...dev });
        continue;
      }

      this.previousStates.set(dev.id, { ...dev });

      if (input.action === "turn_on") dev.isOn = true;
      else if (input.action === "turn_off") dev.isOn = false;
      else if (input.action === "toggle") dev.isOn = !dev.isOn;
      else if (input.action === "set") dev.isOn = true;

      if (dev.kind === "light") {
        const nextBrightness =
          input.brightnessPct !== undefined
            ? input.brightnessPct
            : input.brightnessDelta !== undefined
              ? (dev.brightnessPct ?? 80) + input.brightnessDelta
              : undefined;

        if (nextBrightness !== undefined) {
          dev.brightnessPct = Math.max(0, Math.min(100, Math.round(nextBrightness)));
          if (dev.brightnessPct === 0) dev.isOn = false;
          else if (input.action !== "turn_off") dev.isOn = true;
        }
        if (resolvedColor) {
          dev.colorName = resolvedColor.label;
          dev.rgbColor = resolvedColor.rgb;
          dev.effect = undefined;
          if (input.action !== "turn_off") dev.isOn = true;
        }
        const resolvedEffect = normalizeLightEffect(input.effect);
        if (resolvedEffect) {
          dev.effect = resolvedEffect === "none" ? undefined : resolvedEffect;
          if (resolvedEffect !== "none" && input.action !== "turn_off") {
            dev.isOn = true;
            dev.colorName = resolvedEffect;
          }
        }
      }

      if (dev.kind === "climate") {
        const nextTemp =
          input.temperatureC !== undefined
            ? input.temperatureC
            : input.temperatureDelta !== undefined
              ? (dev.temperatureC ?? 23) + input.temperatureDelta
              : undefined;
        if (nextTemp !== undefined) {
          dev.temperatureC = Math.max(16, Math.min(30, Math.round(nextTemp)));
          if (input.action !== "turn_off") dev.isOn = true;
        }
      }

      affected.push({ ...dev });
    }

    this.persist();
    return { provider: this.mode, affected };
  }

  public async activateScene(
    sceneName: string,
  ): Promise<{ scene: string; affected: SmartDevice[] }> {
    const norm = normalizeSmartText(sceneName);
    const affected: SmartDevice[] = [];

    const touch = (dev: SmartDevice) => {
      if (!affected.some((a) => a.id === dev.id)) {
        affected.push({ ...dev });
      }
    };

    if (norm.includes("foco") || norm.includes("estud") || norm.includes("trabalh")) {
      for (const d of this.devices) {
        if (d.id === "light.quarto") {
          d.isOn = true;
          d.brightnessPct = 90;
          d.colorName = "branco frio";
          d.rgbColor = [235, 245, 255];
          touch(d);
        } else if (d.id === "light.mesa") {
          d.isOn = true;
          d.brightnessPct = 70;
          d.colorName = "ciano";
          d.rgbColor = [0, 225, 255];
          touch(d);
        } else if (d.kind === "media_player") {
          d.isOn = false;
          touch(d);
        }
      }
      this.persist();
      return { scene: "foco", affected };
    }

    if (norm.includes("dorm") || norm.includes("noite") || norm.includes("soneca")) {
      for (const d of this.devices) {
        if (d.kind === "light" || d.kind === "media_player") {
          d.isOn = false;
          touch(d);
        }
      }
      this.persist();
      return { scene: "dormir", affected };
    }

    if (norm.includes("relax")) {
      for (const d of this.devices) {
        if (d.kind === "light") {
          d.isOn = true;
          d.brightnessPct = 35;
          d.colorName = "branco quente";
          d.rgbColor = [255, 214, 153];
          touch(d);
        }
      }
      this.persist();
      return { scene: "relaxar", affected };
    }

    if (norm.includes("cinema") || norm.includes("filme") || norm.includes("jogo")) {
      for (const d of this.devices) {
        if (d.id === "light.quarto") {
          d.isOn = true;
          d.brightnessPct = 15;
          d.colorName = "roxo";
          d.rgbColor = [155, 75, 255];
          touch(d);
        } else if (d.id === "light.mesa") {
          d.isOn = true;
          d.brightnessPct = 25;
          d.colorName = "roxo";
          d.rgbColor = [155, 75, 255];
          touch(d);
        } else if (d.kind === "media_player") {
          d.isOn = true;
          touch(d);
        }
      }
      this.persist();
      return { scene: "cinema", affected };
    }

    if (norm.includes("cheg") || norm.includes("casa") || norm.includes("normal")) {
      for (const d of this.devices) {
        if (d.id === "light.quarto") {
          d.isOn = true;
          d.brightnessPct = 80;
          d.colorName = "branco quente";
          d.rgbColor = [255, 214, 153];
          touch(d);
        } else if (d.id === "light.mesa") {
          d.isOn = true;
          d.brightnessPct = 60;
          d.colorName = "branco quente";
          d.rgbColor = [255, 214, 153];
          touch(d);
        }
      }
      this.persist();
      return { scene: "cheguei", affected };
    }

    if (norm.includes("festa") || norm.includes("arco") || norm.includes("colorid") || norm.includes("balada")) {
      for (const d of this.devices) {
        if (d.kind === "light") {
          d.isOn = true;
          d.brightnessPct = 100;
          d.colorName = "arco-íris";
          d.effect = "arco-íris";
          d.rgbColor = [255, 75, 165];
          touch(d);
        }
      }
      this.persist();
      return { scene: "festa", affected };
    }

    throw new Error(
      `Cena "${sceneName}" não encontrada. Cenas disponíveis: ${BUILTIN_SCENES.join(", ")}.`,
    );
  }
}

// ============================================================================
// 2. HomeAssistantProvider (Real — API REST oficial do Home Assistant)
// ============================================================================

interface HaStateItem {
  entity_id: string;
  state: string;
  attributes?: {
    friendly_name?: string;
    brightness?: number;
    rgb_color?: [number, number, number];
    temperature?: number;
  };
}

export interface HomeAssistantProviderOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}

function mapHaDomainToKind(domain: string): SmartDeviceKind | null {
  switch (domain) {
    case "light":
      return "light";
    case "switch":
    case "fan":
      return "switch";
    case "climate":
      return "climate";
    case "media_player":
      return "media_player";
    default:
      return null;
  }
}

/**
 * Conecta a Kiki a uma instância real do Home Assistant (Docker local,
 * servidor em nuvem ou mini-hub em casa) usando `fetch` puro (Workers-ready).
 */
export class HomeAssistantProvider implements SmartHomeProvider {
  public readonly mode = "home-assistant" as const;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly previousStates = new Map<string, SmartDevice>();

  constructor(options: HomeAssistantProviderOptions) {
    this.baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
    this.token = options.token.trim();
    this.fetchImpl =
      options.fetchImpl ?? ((...args) => fetch(...args));
  }

  private get headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
    };
  }

  private async fetchRawStates(signal?: AbortSignal): Promise<HaStateItem[]> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/states`, {
      headers: this.headers,
      signal,
    });
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      throw new Error(
        `Home Assistant erro HTTP ${res.status}: ${err.slice(0, 140)}`,
      );
    }
    return (await res.json()) as HaStateItem[];
  }

  private async callService(
    domain: string,
    service: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<void> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`,
      {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify(body),
        signal,
      },
    );
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      throw new Error(
        `Home Assistant (${domain}.${service}) erro HTTP ${res.status}: ${err.slice(0, 140)}`,
      );
    }
  }

  public async listDevices(signal?: AbortSignal): Promise<SmartDevice[]> {
    const raw = await this.fetchRawStates(signal);
    const devices: SmartDevice[] = [];

    for (const item of raw) {
      const domain = item.entity_id.split(".")[0] ?? "";
      const kind = mapHaDomainToKind(domain);
      if (!kind) continue;

      const available = item.state !== "unavailable" && item.state !== "unknown";
      const isOn =
        available &&
        (kind === "climate"
          ? item.state !== "off"
          : item.state === "on" || item.state === "playing" || item.state === "idle");

      const brightnessPct =
        typeof item.attributes?.brightness === "number"
          ? Math.round((item.attributes.brightness / 255) * 100)
          : undefined;

      devices.push({
        id: item.entity_id,
        name: item.attributes?.friendly_name ?? item.entity_id,
        kind,
        isOn,
        available,
        ...(brightnessPct !== undefined ? { brightnessPct } : {}),
        ...(item.attributes?.rgb_color
          ? { rgbColor: item.attributes.rgb_color }
          : {}),
        ...(typeof item.attributes?.temperature === "number"
          ? { temperatureC: item.attributes.temperature }
          : {}),
      });
    }

    return devices;
  }

  public async getSnapshot(signal?: AbortSignal): Promise<SmartHomeSnapshot> {
    try {
      const devices = await this.listDevices(signal);
      return {
        provider: this.mode,
        connected: true,
        devices,
        scenes: [...BUILTIN_SCENES],
      };
    } catch (err) {
      return {
        provider: this.mode,
        connected: false,
        devices: [],
        scenes: [...BUILTIN_SCENES],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async controlDevice(
    input: DeviceControlInput,
    signal?: AbortSignal,
  ): Promise<DeviceControlResult> {
    const devices = await this.listDevices(signal);
    const matches = findMatchingDevices(devices, input.deviceQuery);
    if (matches.length === 0) {
      throw new Error(
        `Não encontrei "${input.deviceQuery}" no Home Assistant. Dispositivos disponíveis: ${
          devices.length > 0 ? devices.map((d) => d.name).join(", ") : "nenhum"
        }.`,
      );
    }

    const offlineMatches = matches.filter((d) => d.available === false);
    if (offlineMatches.length === matches.length) {
      throw new Error(
        `Encontrei ${offlineMatches.map((d) => `"${d.name}"`).join(" e ")}, mas está offline/indisponível no Home Assistant agora. Peça ao Didi para conferir se o interruptor físico da parede está ligado e conectado ao Wi-Fi.`,
      );
    }

    const resolvedColor = resolveColorRgb(input.color);
    const affected: SmartDevice[] = [];

    // Otimização para múltiplas luzes (ex.: 2 lâmpadas no mesmo quarto):
    // quando todas recebem o mesmo comando sem delta individual, envia em 1 chamada sincronizada!
    const allLights =
      matches.length > 1 &&
      matches.every((d) => d.kind === "light") &&
      input.action !== "toggle" &&
      input.action !== "restore" &&
      input.brightnessDelta === undefined;

    if (allLights) {
      for (const dev of matches) {
        this.previousStates.set(dev.id, { ...dev });
      }
      const entityIds = matches.map((d) => d.id);
      const turnOn = input.action === "turn_on" || input.action === "set";

      if (!turnOn || input.brightnessPct === 0) {
        await this.callService("light", "turn_off", { entity_id: entityIds }, signal);
        return {
          provider: this.mode,
          affected: matches.map((d) => ({ ...d, isOn: false })),
        };
      }

      const serviceData: Record<string, unknown> = { entity_id: entityIds };
      if (input.brightnessPct !== undefined) {
        serviceData.brightness_pct = Math.max(
          1,
          Math.min(100, Math.round(input.brightnessPct)),
        );
      }
      if (resolvedColor) {
        if (resolvedColor.colorTempKelvin) {
          serviceData.color_temp_kelvin = resolvedColor.colorTempKelvin;
        } else {
          serviceData.rgb_color = resolvedColor.rgb;
        }
      }
      const resolvedEffect = normalizeLightEffect(input.effect);
      if (resolvedEffect && resolvedEffect !== "none") {
        serviceData.effect = resolvedEffect;
      }
      await this.callService("light", "turn_on", serviceData, signal);
      return {
        provider: this.mode,
        affected: matches.map((d) => ({
          ...d,
          isOn: true,
          ...(input.brightnessPct !== undefined
            ? { brightnessPct: Number(serviceData.brightness_pct) }
            : {}),
          ...(resolvedColor
            ? { colorName: resolvedColor.label, rgbColor: resolvedColor.rgb }
            : {}),
        })),
      };
    }

    for (const dev of matches) {
      const domain = dev.id.split(".")[0] || dev.kind;

      if (input.action === "restore") {
        const prev = this.previousStates.get(dev.id);
        if (!prev) {
          throw new Error(
            `Ainda não alterei "${dev.name}" antes para poder voltar ao estado anterior.`,
          );
        }
        this.previousStates.set(dev.id, { ...dev });
        if (!prev.isOn) {
          await this.callService(domain, "turn_off", { entity_id: dev.id }, signal);
          affected.push({ ...prev, isOn: false });
        } else if (dev.kind === "light") {
          const serviceData: Record<string, unknown> = { entity_id: dev.id };
          if (prev.brightnessPct !== undefined) {
            serviceData.brightness_pct = Math.max(1, prev.brightnessPct);
          }
          if (prev.rgbColor) {
            serviceData.rgb_color = prev.rgbColor;
          }
          await this.callService(domain, "turn_on", serviceData, signal);
          affected.push({ ...prev, isOn: true });
        } else {
          await this.callService(domain, "turn_on", { entity_id: dev.id }, signal);
          affected.push({ ...prev, isOn: true });
        }
        continue;
      }

      this.previousStates.set(dev.id, { ...dev });

      const turnOn =
        input.action === "turn_on" ||
        input.action === "set" ||
        (input.action === "toggle" && !dev.isOn);

      if (dev.kind === "light") {
        const targetBrightness =
          input.brightnessPct !== undefined
            ? input.brightnessPct
            : input.brightnessDelta !== undefined
              ? (dev.brightnessPct ?? 80) + input.brightnessDelta
              : undefined;

        if (!turnOn || targetBrightness === 0) {
          await this.callService(domain, "turn_off", { entity_id: dev.id }, signal);
          affected.push({ ...dev, isOn: false });
        } else {
          const serviceData: Record<string, unknown> = { entity_id: dev.id };
          if (targetBrightness !== undefined) {
            serviceData.brightness_pct = Math.max(
              1,
              Math.min(100, Math.round(targetBrightness)),
            );
          }
          if (resolvedColor) {
            // Para tons de branco, usa color_temp_kelvin (aciona LEDs brancos CCT fortes em lâmpadas Tuya!)
            if (resolvedColor.colorTempKelvin) {
              serviceData.color_temp_kelvin = resolvedColor.colorTempKelvin;
            } else {
              serviceData.rgb_color = resolvedColor.rgb;
            }
          }
          const resolvedEffect = normalizeLightEffect(input.effect);
          if (resolvedEffect && resolvedEffect !== "none") {
            serviceData.effect = resolvedEffect;
          }
          await this.callService(domain, "turn_on", serviceData, signal);
          affected.push({
            ...dev,
            isOn: true,
            ...(targetBrightness !== undefined
              ? { brightnessPct: Number(serviceData.brightness_pct) }
              : {}),
            ...(resolvedColor
              ? { colorName: resolvedColor.label, rgbColor: resolvedColor.rgb }
              : {}),
          });
        }
        continue;
      }

      const targetTemp =
        input.temperatureC !== undefined
          ? input.temperatureC
          : input.temperatureDelta !== undefined
            ? (dev.temperatureC ?? 23) + input.temperatureDelta
            : undefined;

      if (dev.kind === "climate" && targetTemp !== undefined && turnOn) {
        const temp = Math.max(16, Math.min(30, Math.round(targetTemp)));
        await this.callService(
          "climate",
          "set_temperature",
          { entity_id: dev.id, temperature: temp },
          signal,
        );
        affected.push({ ...dev, isOn: true, temperatureC: temp });
        continue;
      }

      await this.callService(
        domain,
        turnOn ? "turn_on" : "turn_off",
        { entity_id: dev.id },
        signal,
      );
      affected.push({ ...dev, isOn: turnOn });
    }

    return { provider: this.mode, affected };
  }

  public async activateScene(
    sceneName: string,
    signal?: AbortSignal,
  ): Promise<{ scene: string; affected: SmartDevice[] }> {
    const raw = await this.fetchRawStates(signal);
    const norm = normalizeSmartText(sceneName);

    // 1. Se existir uma cena nativa no Home Assistant com esse nome, aciona direto
    const nativeScene = raw.find(
      (s) =>
        s.entity_id.startsWith("scene.") &&
        (normalizeSmartText(s.attributes?.friendly_name ?? "").includes(norm) ||
          normalizeSmartText(s.entity_id).includes(norm)),
    );
    if (nativeScene) {
      await this.callService(
        "scene",
        "turn_on",
        { entity_id: nativeScene.entity_id },
        signal,
      );
      return {
        scene: nativeScene.attributes?.friendly_name ?? sceneName,
        affected: [],
      };
    }

    // 2. Fallback inteligente: aplica a cena nas luzes/TVs reais cadastradas (funciona até com 1 lâmpada Tuya!)
    const devices = await this.listDevices(signal);
    const lights = devices.filter((d) => d.kind === "light");
    const tvs = devices.filter((d) => d.kind === "media_player");

    /** Um aparelho fora do ar não impede os outros; só falha se nenhum responder. */
    const applyScene = async (
      scene: BuiltinScene,
      steps: Array<[SmartDevice[], Omit<DeviceControlInput, "deviceQuery">]>,
    ) => {
      const results = await Promise.allSettled(
        steps.flatMap(([targets, change]) =>
          targets.map((d) =>
            this.controlDevice({ ...change, deviceQuery: d.id }, signal),
          ),
        ),
      );
      const affected = results.flatMap((r) =>
        r.status === "fulfilled" ? r.value.affected : [],
      );
      const failure = results.find((r) => r.status === "rejected");
      if (failure && affected.length === 0) throw failure.reason;
      return { scene, affected };
    };

    if (norm.includes("foco") || norm.includes("estud") || norm.includes("trabalh")) {
      return applyScene("foco", [
        [lights, { action: "turn_on", brightnessPct: 90, color: "branco frio" }],
        [tvs, { action: "turn_off" }],
      ]);
    }

    if (norm.includes("dorm") || norm.includes("noite") || norm.includes("soneca")) {
      return applyScene("dormir", [[[...lights, ...tvs], { action: "turn_off" }]]);
    }

    if (norm.includes("relax")) {
      return applyScene("relaxar", [
        [lights, { action: "turn_on", brightnessPct: 35, color: "branco quente" }],
      ]);
    }

    if (norm.includes("cinema") || norm.includes("filme") || norm.includes("jogo")) {
      return applyScene("cinema", [
        [lights, { action: "turn_on", brightnessPct: 18, color: "roxo" }],
        [tvs, { action: "turn_on" }],
      ]);
    }

    if (norm.includes("cheg") || norm.includes("casa") || norm.includes("normal")) {
      return applyScene("cheguei", [
        [lights, { action: "turn_on", brightnessPct: 80, color: "branco quente" }],
      ]);
    }

    if (norm.includes("festa") || norm.includes("arco") || norm.includes("colorid") || norm.includes("balada")) {
      return applyScene("festa", [
        [lights, { action: "turn_on", brightnessPct: 100, effect: "arco-íris" }],
      ]);
    }

    throw new Error(
      `Cena "${sceneName}" não encontrada. Cenas prontas: ${BUILTIN_SCENES.join(", ")}.`,
    );
  }
}

// ============================================================================
// 3. Ponte Webhook opcional para Android Antigo (MacroDroid + Smart Life BLE)
// ============================================================================

export interface AndroidBridgeWebhookOptions {
  webhookUrl: string;
  fetchImpl?: typeof fetch;
}

/**
 * Decorador leve que encaminha comandos de Casa Inteligente / Cenas para um
 * webhook local no Android antigo (ex.: MacroDroid disparando "Toque para executar"
 * do Smart Life via Bluetooth) sem bloquear o fluxo principal.
 */
export class WebhookBridgeSmartHomeProvider implements SmartHomeProvider {
  public readonly mode: SmartHomeMode;
  private readonly inner: SmartHomeProvider;
  private readonly webhookUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(inner: SmartHomeProvider, options: AndroidBridgeWebhookOptions) {
    this.inner = inner;
    this.mode = inner.mode;
    this.webhookUrl = options.webhookUrl.trim();
    this.fetchImpl =
      options.fetchImpl ?? ((...args) => fetch(...args));
  }

  private async notifyBridge(
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      await this.fetchImpl(this.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      });
    } catch {
      // Não derruba o comando principal se o celular ponte estiver temporariamente offline
    }
  }

  public listDevices(signal?: AbortSignal) {
    return this.inner.listDevices(signal);
  }

  public getSnapshot(signal?: AbortSignal) {
    return this.inner.getSnapshot(signal);
  }

  public async controlDevice(
    input: DeviceControlInput,
    signal?: AbortSignal,
  ): Promise<DeviceControlResult> {
    const res = await this.inner.controlDevice(input, signal);
    await this.notifyBridge(
      {
        type: "device_control",
        device: input.deviceQuery,
        action: input.action,
        color: input.color,
        effect: normalizeLightEffect(input.effect),
        brightnessPct: input.brightnessPct,
      },
      signal,
    );
    return res;
  }

  public async activateScene(
    sceneName: string,
    signal?: AbortSignal,
  ): Promise<{ scene: string; affected: SmartDevice[] }> {
    const res = await this.inner.activateScene(sceneName, signal);
    await this.notifyBridge({ type: "scene", scene: res.scene }, signal);
    return res;
  }
}
