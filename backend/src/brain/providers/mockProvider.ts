import type { BrainReply, ChatMessage, LLMProvider } from "../types.js";

/**
 * Provedor simulado para testes automatizados e execução offline sem chaves de API.
 * Permite validar todo o fluxo (sessão, memória, modos e WebSocket) sem gastar cota.
 */
export class MockLLMProvider implements LLMProvider {
  public readonly name = "mock";
  public readonly model = "kiki-mock-v1";
  private readonly responder?: (messages: ChatMessage[]) => BrainReply;

  constructor(responder?: (messages: ChatMessage[]) => BrainReply) {
    this.responder = responder;
  }

  public async generate(messages: ChatMessage[]): Promise<BrainReply> {
    if (this.responder) {
      return this.responder(messages);
    }

    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const text = lastUser?.content ?? "";

    return {
      text: `Entendi, Didi! (modo offline sem chave de API) Você disse: "${text}".`,
      mood: "happy",
    };
  }
}
