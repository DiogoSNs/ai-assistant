import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "./types.js";

// ============================================================================
// Memória de Longo Prazo da Kiki ("Kiki, lembra que...")
// ============================================================================

export const NoteCategorySchema = z.enum([
  "estudo",
  "pessoal",
  "projeto",
  "geral",
]);
export type NoteCategory = z.infer<typeof NoteCategorySchema>;

export interface StoredNote {
  id: string;
  content: string;
  category: NoteCategory;
  createdAt: string;
}

/** Interface abstrata de persistência (arquivo JSON local hoje -> Cloudflare KV/D1 na Etapa 6). */
export interface NoteStore {
  load(): StoredNote[];
  save(notes: StoredNote[]): void;
}

/** Persistência local em `backend/data/notes.json` (protegido no .gitignore). */
export class FileNoteStore implements NoteStore {
  private readonly filePath: string;

  constructor(
    filePath: string = resolve(process.cwd(), "data", "notes.json"),
  ) {
    this.filePath = filePath;
  }

  public load(): StoredNote[] {
    try {
      const raw = readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as StoredNote[]) : [];
    } catch {
      return [];
    }
  }

  public save(notes: StoredNote[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(notes, null, 2), "utf-8");
  }
}

const RememberArgsSchema = z.object({
  content: z.string().trim().min(2).max(400),
  category: NoteCategorySchema.default("geral"),
});

const RecallArgsSchema = z.object({
  query: z.string().trim().max(120).optional(),
  category: NoteCategorySchema.optional(),
});

const ForgetArgsSchema = z.object({
  query: z.string().trim().min(1).max(120),
});

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Cria as 3 ferramentas de Memória Longa da Kiki:
 * - `remember_note`: guarda fatos/lembretes importantes entre dias;
 * - `recall_notes`: recupera lembretes salvos por palavra-chave ou categoria;
 * - `forget_note`: remove lembretes antigos que não são mais necessários.
 */
export function createLongTermMemoryTools(
  store: NoteStore = new FileNoteStore(),
) {
  const rememberTool: ToolDefinition<z.infer<typeof RememberArgsSchema>> = {
    name: "remember_note",
    description:
      "Salva uma informação ou lembrete na memória de longo prazo da Kiki (persiste mesmo depois que o servidor reiniciar). Use quando o Didi disser 'lembra que...', 'anota aí...' ou 'guarda essa informação'.",
    jsonSchema: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description: "Texto claro do fato ou lembrete para guardar.",
        },
        category: {
          type: "string",
          description: "Categoria do lembrete: estudo, pessoal, projeto ou geral.",
          enum: ["estudo", "pessoal", "projeto", "geral"],
        },
      },
      required: ["content"],
    },
    argsSchema: RememberArgsSchema,

    async execute(args) {
      const notes = store.load();
      const targetNorm = normalize(args.content);
      const duplicate = notes.find((n) => normalize(n.content) === targetNorm);
      if (duplicate) {
        return JSON.stringify({
          saved: true,
          alreadyExisted: true,
          id: duplicate.id,
          category: duplicate.category,
          totalNotes: notes.length,
        });
      }

      const note: StoredNote = {
        id: randomUUID().slice(0, 8),
        content: args.content,
        category: args.category,
        createdAt: new Date().toISOString(),
      };
      notes.push(note);
      store.save(notes);

      return JSON.stringify({
        saved: true,
        id: note.id,
        category: note.category,
        totalNotes: notes.length,
      });
    },
  };

  const recallTool: ToolDefinition<z.infer<typeof RecallArgsSchema>> = {
    name: "recall_notes",
    description:
      "Consulta fatos e lembretes salvos na memória de longo prazo da Kiki. Use quando o Didi perguntar 'o que eu pedi pra você lembrar?', 'quando é minha prova?' ou sobre algo que ele pediu para anotar antes.",
    jsonSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Palavra-chave opcional para filtrar os lembretes.",
        },
        category: {
          type: "string",
          description: "Categoria opcional para filtrar: estudo, pessoal, projeto ou geral.",
          enum: ["estudo", "pessoal", "projeto", "geral"],
        },
      },
    },
    argsSchema: RecallArgsSchema,

    async execute(args) {
      let notes = store.load();

      if (args.category) {
        notes = notes.filter((n) => n.category === args.category);
      }
      if (args.query) {
        const q = normalize(args.query);
        notes = notes.filter((n) => normalize(n.content).includes(q));
      }

      return JSON.stringify({
        count: notes.length,
        notes: notes.slice(-15).map((n) => ({
          id: n.id,
          category: n.category,
          content: n.content,
          savedAt: n.createdAt.slice(0, 10),
        })),
      });
    },
  };

  const forgetTool: ToolDefinition<z.infer<typeof ForgetArgsSchema>> = {
    name: "forget_note",
    description:
      "Apaga um lembrete salvo anteriormente na memória de longo prazo da Kiki usando o ID ou uma palavra-chave.",
    jsonSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Trecho do texto ou ID do lembrete a remover.",
        },
      },
      required: ["query"],
    },
    argsSchema: ForgetArgsSchema,

    async execute(args) {
      const notes = store.load();
      const q = normalize(args.query);
      const toRemove = notes.filter(
        (n) => n.id === args.query || normalize(n.content).includes(q),
      );
      const remaining = notes.filter(
        (n) => n.id !== args.query && !normalize(n.content).includes(q),
      );
      if (toRemove.length > 0) {
        store.save(remaining);
      }

      return JSON.stringify({
        removed: toRemove.length,
        removedItems: toRemove.map((n) => n.content),
        remaining: remaining.length,
      });
    },
  };

  return [rememberTool, recallTool, forgetTool] as const;
}
