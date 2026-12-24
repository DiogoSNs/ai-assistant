import { describe, expect, it } from "vitest";
import { cleanSpokenText } from "../src/brain/replyText.js";
import { parseBrainReplyJson } from "../src/brain/types.js";

const LOST = "Desculpa, me perdi por um segundo. Pode repetir?";

describe("Resposta da IA: só a fala vira voz", () => {
  it.each([
    ["humor no fim, sem JSON", 'Vai você, seu ogro! mood: "furious", mode: "playful"'],
    ["em linhas separadas", "Vai você, seu ogro!\nmood: furious\nmode: playful"],
    ["sem dois-pontos", "Vai você, seu ogro! mood furious mode playful"],
    ["entre parênteses", "Vai você, seu ogro! (mood: furious, mode: playful)"],
    ["só os campos em JSON", 'Vai você, seu ogro! {"mood": "furious", "mode": "playful"}'],
    ["fala repetida antes do JSON", 'Vai!\n```json\n{"text": "Vai você, seu ogro!", "mood": "furious", "mode": "playful"}\n```'],
    ["cortada depois da fala", '{"text": "Vai você, seu ogro!", "mood": "furious", "mo'],
    ["vírgula sobrando no fim", '{"text": "Vai você, seu ogro!", "mood": "furious", "mode": "playful",}'],
  ])("%s", (_, raw) => {
    expect(parseBrainReplyJson(raw)).toMatchObject({ text: "Vai você, seu ogro!", mood: "furious" });
  });

  it("aproveita a fala mesmo com um modo que não existe", () => {
    expect(parseBrainReplyJson('{"text": "Sai daqui!", "mood": "angry", "mode": "furious"}')).toEqual({
      text: "Sai daqui!",
      mood: "angry",
    });
  });

  it("lê a fala com aspas soltas ou quebra de linha, e a que foi cortada no meio", () => {
    expect(parseBrainReplyJson('{"text": "Ele disse "oi" e foi.", "mood": "happy"}').text).toBe('Ele disse "oi" e foi.');
    expect(parseBrainReplyJson('{"text": "Primeiro.\nDepois.", "mood": "happy"}').text).toBe("Primeiro. Depois.");
    expect(parseBrainReplyJson('{"text": "Então, eu ia dizer que').text).toBe("Então, eu ia dizer que");
  });

  it("não lê em voz alta uma resposta sem fala nenhuma", () => {
    expect(parseBrainReplyJson('{"mood": "furious", "mode": "playful"}')).toMatchObject({ text: LOST, mood: "furious" });
    expect(parseBrainReplyJson("mood: furious mode: playful").text).toBe(LOST);
    expect(parseBrainReplyJson("").text).toBe(LOST);
  });
});

describe("Limpeza da fala", () => {
  it.each([
    ["Modo furioso, modo playful. Sai pra lá!", "Sai pra lá!"],
    ["Modo furiosa ativado! Sai pra lá!", "Sai pra lá!"],
    ["Modo furioso, modo playful: sai pra lá!", "sai pra lá!"],
    ["Sai pra lá! Modo: descontraída.", "Sai pra lá!"],
    ["Entendido. Modo sério ativado. Pode falar.", "Entendido. Pode falar."],
    ["*suspira* Tá bom, eu faço.", "Tá bom, eu faço."],
    ["(revira os olhos) Tá bom (furiosa), eu faço.", "Tá bom, eu faço."],
    ["[irritada] Tá bom.", "Tá bom."],
    ["[outra pessoa, não é o Didi] Oi!", "Oi!"],
    ["Kiki: Tá bom.", "Tá bom."],
    ["Tô no modo playful hoje.", "Tô no modo Descontraída hoje."],
    ["Olha [este site](https://a.com/b) aí.", "Olha este site aí."],
    ["<think>ele me xingou</think>Tá bom.", "Tá bom."],
  ])("%s", (raw, spoken) => {
    expect(cleanSpokenText(raw)).toBe(spoken);
  });

  it("não trava com texto repetido", () => {
    const startedAt = Date.now();
    for (const piece of ["modo furiosa ", "modo furiosa,", "modo ", "mood ", "(", "{", '"', "*suspira ", '"text": "', " "]) {
      parseBrainReplyJson(`${piece.repeat(600)}!x`);
    }
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  it.each([
    "Tenho cinco modos: Descontraída, Séria, Criativa, Foco e Tranquila.",
    "O modo segurança está ligado, então agora eu só converso com o Didi.",
    "Modo foco.",
    "Fiquei furiosa! Que humor horrível o seu, hein?",
    "Põe o celular no modo avião. Isso é *muito* bom!",
    "A prova é dia 12 (sexta), às 14h.",
    "Risada boa é a sua. O Chico (cantor) toca às 20:30.",
    "De qualquer modo, feliz aniversário!",
    "Tô de bom humor: feliz da vida.",
  ])("não mexe em fala normal: %s", (text) => {
    expect(cleanSpokenText(text)).toBe(text);
  });
});
