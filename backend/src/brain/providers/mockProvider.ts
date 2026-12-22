import type { LLMToolSpec } from "../../tools/types.js";
import type {
  BrainReply,
  ChatMessage,
  LLMProvider,
  LLMProviderOutput,
} from "../types.js";

/**
 * Provedor simulado para testes automatizados e execução offline sem chaves de API.
 * Suporta retornar tanto respostas simples (`BrainReply`) quanto `tool_calls`.
 */
export class MockLLMProvider implements LLMProvider {
  public readonly name = "mock";
  public readonly model = "kiki-mock-v1";
  private readonly responder?: (
    messages: ChatMessage[],
    tools?: LLMToolSpec[],
  ) => BrainReply | LLMProviderOutput;

  constructor(
    responder?: (
      messages: ChatMessage[],
      tools?: LLMToolSpec[],
    ) => BrainReply | LLMProviderOutput,
  ) {
    this.responder = responder;
  }

  public async generate(
    messages: ChatMessage[],
    _signal: AbortSignal,
    tools?: LLMToolSpec[],
  ): Promise<LLMProviderOutput> {
    if (this.responder) {
      const res = this.responder(messages, tools);
      return "kind" in res ? res : { kind: "reply", reply: res };
    }

    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const text = lastUser?.content ?? "";

    return {
      kind: "reply",
      reply: {
        text: `Entendi, Didi! (modo offline sem chave de API) Você disse: "${text}".`,
        mood: "happy",
      },
    };
  }
}
