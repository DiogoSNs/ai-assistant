import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// ============================================================================
// Catálogo de GIFs locais do Mochi (Escalas por Contato + Idle Aleatório)
// ============================================================================

export interface MochiGifScale {
  id: string;
  label: string;
  files: string[];
}

export interface MochiGifCatalog {
  available: boolean;
  total: number;
  scales: MochiGifScale[];
  /** GIFs soltos (fora de escalas ou todos) usados nos momentos ociosos em standby. */
  idlePool: string[];
  allFiles: string[];
}

/**
 * Definição ordenada das escalas emocionais baseadas nos 53 GIFs do Contraill/mochi.
 * Cada escala só inclui os arquivos que realmente existirem na pasta local.
 */
const SCALE_TEMPLATES: Array<{ id: string; label: string; names: string[] }> = [
  {
    id: "alegria",
    label: "Alegria & Carinho",
    names: ["smile", "happy", "giggle", "laughing", "love", "adore", "sparkle"],
  },
  {
    id: "irritacao",
    label: "Irritação",
    names: ["irritated", "angry", "fierce", "furious", "enraged", "devil"],
  },
  {
    id: "zoeira",
    label: "Zoeira & Estilo",
    names: ["wink", "smirk", "playful", "teasing", "handsome", "dancing", "energetic"],
  },
  {
    id: "susto",
    label: "Susto & Tonta",
    names: ["surprised", "scared", "dizzy", "sneeze", "shy"],
  },
  {
    id: "tristeza",
    label: "Sensível",
    names: ["down", "sick", "weeping"],
  },
  {
    id: "preguica",
    label: "Preguiça & Sono",
    names: ["serene", "distracted", "yawn", "drowsy", "sleepy"],
  },
];

const SAFE_GIF_NAME = /^[a-zA-Z0-9_-]+\.gif$/;

export interface MochiGifStore {
  getCatalog(): MochiGifCatalog;
  readGif(filename: string): Uint8Array | null;
}

/**
 * Lê GIFs locais da pasta gitignored `backend/data/mochi-gifs/` e os agrupa
 * automaticamente em escalas emocionais lógicas + pool aleatório para standby.
 */
export class FileMochiGifStore implements MochiGifStore {
  private readonly dirPath: string;

  constructor(
    dirPath: string = resolve(process.cwd(), "data", "mochi-gifs"),
  ) {
    this.dirPath = dirPath;
  }

  public getCatalog(): MochiGifCatalog {
    if (!existsSync(this.dirPath)) {
      return { available: false, total: 0, scales: [], idlePool: [], allFiles: [] };
    }

    const allFiles = readdirSync(this.dirPath)
      .filter((f) => SAFE_GIF_NAME.test(f))
      .sort((a, b) => a.localeCompare(b));

    if (allFiles.length === 0) {
      return { available: false, total: 0, scales: [], idlePool: [], allFiles: [] };
    }

    const byLower = new Map(allFiles.map((f) => [f.toLowerCase(), f]));
    const usedInScales = new Set<string>();
    const scales: MochiGifScale[] = [];

    for (const tpl of SCALE_TEMPLATES) {
      const files: string[] = [];
      for (const base of tpl.names) {
        const hit = byLower.get(`${base}.gif`);
        if (hit) {
          files.push(hit);
          usedInScales.add(hit);
        }
      }
      if (files.length > 0) {
        scales.push({ id: tpl.id, label: tpl.label, files });
      }
    }

    // Extras que não pertencem a nenhuma escala (ex.: hello, blink, rain, smoke, brave, glowing)
    const extras = allFiles.filter((f) => !usedInScales.has(f));
    if (extras.length > 0) {
      scales.push({ id: "avulsos", label: "Reações Extras", files: extras });
    }

    // Pool ocioso em standby: prioriza GIFs divertidos/leves + todos disponíveis
    const idlePreferred = [
      "blink",
      "left",
      "right",
      "distracted",
      "yawn",
      "wink",
      "smirk",
      "playful",
      "dancing",
      "sparkle",
      "glowing",
      "rain",
      "hello",
      "sneeze",
      "serene",
      "handsome",
    ]
      .map((name) => byLower.get(`${name}.gif`))
      .filter((f): f is string => Boolean(f));

    const idlePool = idlePreferred.length > 0 ? idlePreferred : allFiles;

    return {
      available: true,
      total: allFiles.length,
      scales,
      idlePool,
      allFiles,
    };
  }

  public readGif(filename: string): Uint8Array | null {
    if (!SAFE_GIF_NAME.test(filename)) {
      return null;
    }
    const fullPath = resolve(this.dirPath, filename);
    if (!existsSync(fullPath)) {
      return null;
    }
    try {
      return new Uint8Array(readFileSync(fullPath));
    } catch {
      return null;
    }
  }
}
