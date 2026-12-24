import { describe, expect, it } from "vitest";
import { BrainService } from "../src/brain/brainService.js";
import { LLMRouter } from "../src/brain/llmRouter.js";
import {
  ConversationMemory,
  DEFAULT_USER_PROFILE,
  isClearMemoryCommand,
} from "../src/brain/memory.js";
import {
  buildSystemPrompt,
  detectExplicitModeLock,
} from "../src/brain/personality.js";
import { MockLLMProvider } from "../src/brain/providers/mockProvider.js";
import {
  parseBrainReplyJson,
  type LLMProvider,
} from "../src/brain/types.js";

describe("Personalidade da Kiki (5 modos e autodescoberta)", () => {
  it("detecta todos os 5 comandos explícitos de trava de modo", () => {
    expect(detectExplicitModeLock("kiki pode ficar de boa")).toBe("playful");
    expect(detectExplicitModeLock("kiki falando sério agora")).toBe("serious");
    expect(detectExplicitModeLock("kiki vamos pensar em uma ideia")).toBe(
      "creative",
    );
    expect(detectExplicitModeLock("kiki vamos pensar em um projeto")).toBe(
      "creative",
    );
    expect(detectExplicitModeLock("kiki responde rápido")).toBe("focus");
    expect(detectExplicitModeLock("kiki, modo tranquilo")).toBe("chill");
    expect(detectExplicitModeLock("qual a previsão do tempo?")).toBeNull();
  });

  it("injeta o apelido Didi e todos os comandos de modo no system prompt", () => {
    const prompt = buildSystemPrompt({
      profile: DEFAULT_USER_PROFILE,
      currentMode: "playful",
      modeLocked: false,
    });

    expect(prompt).toContain("Didi");
    expect(prompt).toContain("kiki pode ficar de boa");
    expect(prompt).toContain("kiki falando sério agora");
    expect(prompt).toContain("kiki vamos pensar em uma ideia");
    expect(prompt).toContain("kiki responde rápido");
    expect(prompt).toContain("kiki, modo tranquilo");
  });
});

describe("Memória de curto prazo (janela fixa de 10 mensagens)", () => {
  it("mantém no máximo 10 mensagens descartando as mais antigas", () => {
    const memory = new ConversationMemory(10);
    for (let i = 1; i <= 14; i++) {
      memory.add(i % 2 === 1 ? "user" : "assistant", `msg-${i}`);
    }

    expect(memory.size()).toBe(10);
    expect(memory.getHistory()[0]?.content).toBe("msg-5");
    expect(memory.getHistory().at(-1)?.content).toBe("msg-14");
  });

  it("reconhece comandos explícitos de limpar memória sem confundir com 'apagar a luz' ou 'apagar lembrete'", () => {
    expect(isClearMemoryCommand("kiki apagar")).toBe(true);
    expect(isClearMemoryCommand("apagar conversa")).toBe(true);
    expect(isClearMemoryCommand("kiki esquecer isso")).toBe(true);
    expect(isClearMemoryCommand("kiki nova conversa")).toBe(true);
    expect(isClearMemoryCommand("que horas são?")).toBe(false);
    expect(isClearMemoryCommand("kiki pode apagar a luz do quarto")).toBe(false);
    expect(isClearMemoryCommand("kiki apagar o lembrete da prova")).toBe(false);
    expect(isClearMemoryCommand("Esquece essa conversa, Kiki.")).toBe(true);
    expect(isClearMemoryCommand("Kiki, limpa a memória recente por favor")).toBe(true);
    expect(isClearMemoryCommand("não me deixa esquecer isso")).toBe(false);
    expect(isClearMemoryCommand("como apagar conversa do WhatsApp?")).toBe(false);
    expect(isClearMemoryCommand("abre uma nova conversa no Discord")).toBe(false);
    expect(isClearMemoryCommand("apaga")).toBe(false);
    // Resposta a "quer que eu apague a nota?"
    expect(isClearMemoryCommand("Pode apagar, por favor.")).toBe(false);
  });
});

describe("BrainService (troca automática, trava, sono e memória)", () => {
  it("preserva as 10 últimas mensagens ao dormir, mas reseta a trava de modo", async () => {
    const router = new LLMRouter({
      providers: [
        new MockLLMProvider(() => ({
          text: "Entendido, Didi.",
          mood: "focused",
          mode: "playful", // Mesmo se a IA sugerir playful, a trava em serious deve prevalecer
        })),
      ],
    });

    const brain = new BrainService({ router });

    const turn1 = await brain.respond("kiki falando sério agora, foco total");
    expect(turn1.mode).toBe("serious");
    expect(turn1.modeLocked).toBe(true);
    expect(brain.getMemorySize()).toBe(2);

    // Voltar para o modo padrão ("kiki pode ficar de boa") destrava a troca automática
    const unlockTurn = await brain.respond("kiki pode ficar de boa");
    expect(unlockTurn.mode).toBe("playful");
    expect(unlockTurn.modeLocked).toBe(false);

    // Trava novamente para validar que dormir também solta a trava
    await brain.respond("kiki responde rápido");
    expect(brain.currentMode).toBe("focus");
    expect(brain.modeLocked).toBe(true);

    // Ao dormir, volta para playful destravado, MAS mantém a memória recente
    brain.onSleep();
    expect(brain.currentMode).toBe("playful");
    expect(brain.modeLocked).toBe(false);
    expect(brain.getMemorySize()).toBe(6);

    // Limpeza manual zera a memória imediatamente
    const clearTurn = await brain.respond("kiki nova conversa");
    expect(clearTurn.provider).toBe("local-command");
    expect(brain.getMemorySize()).toBe(0);
  });

  it("aceita troca automática de modo pela IA quando não está travado", async () => {
    const router = new LLMRouter({
      providers: [
        new MockLLMProvider(() => ({
          text: "Você tem uma entrega importante às 15h.",
          mood: "focused",
          mode: "serious",
        })),
      ],
    });

    const brain = new BrainService({ router });
    const turn = await brain.respond("tem alguma coisa importante na agenda?");

    expect(turn.mode).toBe("serious");
    expect(turn.modeLocked).toBe(false);
  });
});

describe("LLMRouter (timeout curto e fallback automático)", () => {
  it("faz fallback automático quando o provedor principal falha ou estoura timeout", async () => {
    const slowPrimary: LLMProvider = {
      name: "slow-primary",
      model: "slow-1",
      generate: (_messages, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    };

    const fastFallback = new MockLLMProvider(() => ({
      text: "Respondi pelo fallback rapidinho!",
      mood: "happy",
    }));

    const router = new LLMRouter({
      providers: [slowPrimary, fastFallback],
      timeoutMs: 30,
    });

    const result = await router.generate([{ role: "user", content: "oi" }]);
    expect(result.provider).toBe("mock");
    expect(result.output.kind).toBe("reply");
    if (result.output.kind === "reply") {
      expect(result.output.reply.text).toBe("Respondi pelo fallback rapidinho!");
    }
  });

  it("faz parse seguro mesmo com bloco markdown ou texto puro", () => {
    expect(
      parseBrainReplyJson('```json\n{"text":"Oi Didi!","mood":"happy","mode":"playful"}\n```'),
    ).toEqual({
      text: "Oi Didi!",
      mood: "happy",
      mode: "playful",
    });

    expect(parseBrainReplyJson("Resposta em texto puro")).toEqual({
      text: "Resposta em texto puro",
      mood: "neutral",
    });
  });
});
