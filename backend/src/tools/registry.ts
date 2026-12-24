import type { AssistantActivity } from "../protocol/messages.js";
import type {
  LLMToolCall,
  LLMToolSpec,
  ToolDefinition,
  ToolExecutionContext,
} from "./types.js";

/**
 * Catálogo central de ferramentas da Kiki (padrão Registry).
 *
 * Permite registrar e remover ferramentas (Bloco 3A, 3B Google, 3C Spotify,
 * Etapa 5 Home Assistant ou servidores MCP) sem alterar o BrainService.
 */
export class ToolRegistry {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly tools = new Map<string, ToolDefinition<any>>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public register(tool: ToolDefinition<any>): void {
    this.tools.set(tool.name, tool);
  }

  public hasTools(): boolean {
    return this.tools.size > 0;
  }

  /** Retorna a atividade visual associada à ferramenta (para o evento `state`). */
  public getActivity(toolName: string): AssistantActivity | undefined {
    return this.tools.get(toolName)?.activity;
  }

  /** Lista as especificações no formato agnóstico enviado aos provedores de LLM. */
  public getSpecs({ isGuest = false } = {}): LLMToolSpec[] {
    return [...this.tools.values()]
      .filter((tool) => !(isGuest && tool.ownerOnly))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.jsonSchema,
      }));
  }

  /**
   * Valida argumentos com Zod e executa a ferramenta com isolamento de erro.
   * Nunca lança exceção não tratada — devolve uma descrição de erro amigável
   * para a LLM responder de forma natural ao usuário.
   */
  public async execute(
    call: LLMToolCall,
    ctx: ToolExecutionContext,
  ): Promise<string> {
    const tool = this.tools.get(call.name);
    if (!tool) {
      return JSON.stringify({
        error: `Ferramenta "${call.name}" não encontrada.`,
      });
    }

    if (tool.ownerOnly && ctx.isGuest) {
      return JSON.stringify({ error: "Isso é particular do dono e só vale com a voz dele." });
    }

    const parsed = tool.argsSchema.safeParse(call.arguments ?? {});
    if (!parsed.success) {
      return JSON.stringify({
        error: `Argumentos inválidos para ${call.name}: ${parsed.error.issues
          .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
          .join("; ")}`,
      });
    }

    try {
      return await tool.execute(parsed.data, ctx);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Erro inesperado ao executar ferramenta.";
      return JSON.stringify({ error: message });
    }
  }
}
