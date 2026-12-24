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

const FILLER_WORDS = new Set(["com", "das", "dos", "meu", "meus", "minha", "minhas", "para", "pra", "por", "que", "qual", "quais", "quando", "sobre", "uma", "nota", "notas", "lembrete", "lembretes"]);

/** Notas que têm o trecho pedido ou, sem nenhuma, as que têm mais palavras dele. */
function searchNotes(notes: StoredNote[], query: string): { found: StoredNote[]; exact: boolean } {
  const phrase = normalize(query);
  const withPhrase = notes.filter((n) => normalize(n.content).includes(phrase));
  if (withPhrase.length > 0) return { found: withPhrase, exact: true };

  const words = (phrase.match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !FILLER_WORDS.has(w));
  const scored = notes.map((note) => {
    const content = normalize(note.content);
    return { note, score: words.filter((w) => content.includes(w)).length };
  });
  const best = Math.max(0, ...scored.map((s) => s.score));
  return {
    found: best > 0 ? scored.filter((s) => s.score === best).map((s) => s.note) : [],
    exact: best > 0 && best === words.length,
  };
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
    ownerOnly: true,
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
    ownerOnly: true,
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
      let noMatch = false;
      if (args.query && notes.length > 0) {
        const { found } = searchNotes(notes, args.query);
        // A nota pode dizer a mesma coisa com outras palavras: quem decide é a IA, lendo as recentes
        noMatch = found.length === 0;
        if (!noMatch) notes = found;
      }

      return JSON.stringify({
        count: notes.length,
        ...(noMatch
          ? { aviso: "Nenhuma nota tem essas palavras. Estas são as mais recentes: use só se alguma responder à pergunta." }
          : {}),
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
    ownerOnly: true,
    description:
      "Apaga um lembrete salvo anteriormente na memória de longo prazo da Kiki usando o ID ou uma palavra-chave. Apaga um por vez: se mais de um combinar, devolve a lista para você perguntar qual.",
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
      const byId = notes.filter((n) => n.id === args.query);
      const { found, exact } = searchNotes(notes, args.query);
      const matches = byId.length > 0 ? byId : found;
      const [target] = matches;
      if (!target) return JSON.stringify({ removed: 0, remaining: notes.length });

      // "Esquece a nota da prova" com três provas anotadas não pode apagar as três
      if (matches.length > 1 || (byId.length === 0 && !exact)) {
        return JSON.stringify({
          removed: 0,
          perguntar: "Nada foi apagado. Pergunte qual destas é e chame de novo com o id.",
          candidates: matches.slice(0, 10).map((n) => ({ id: n.id, content: n.content })),
        });
      }

      const remaining = notes.filter((n) => n !== target);
      store.save(remaining);
      return JSON.stringify({
        removed: 1,
        removedItems: [target.content],
        remaining: remaining.length,
      });
    },
  };

  return [rememberTool, recallTool, forgetTool] as const;
}
