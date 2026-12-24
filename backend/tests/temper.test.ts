import { describe, expect, it } from "vitest";
import { Temper } from "../src/brain/temper.js";
import { pickGoodbye } from "../src/session/goodbyes.js";

const after = (...lines: string[]) => {
  const temper = new Temper();
  lines.forEach((line) => temper.hear(line));
  return temper;
};
const describeNow = (temper: Temper) => temper.describe("playful", false);

describe("Gênio da Kiki", () => {
  it("se irrita quando é ofendida, com ou sem acento e pontuação", () => {
    for (const insult of [
      "Vai se ferrar, Kiki!",
      "vai tomar no cu",
      "Cala a boca!",
      "sua inútil",
      "Você é burra demais",
      "vai à merda",
      "filha da puta",
    ]) {
      expect(after(insult).isFuming, insult).toBe(true);
    }
  });

  it("não confunde palavrão solto ou reclamação da vida com ofensa", () => {
    for (const line of [
      "caralho, que série boa!",
      "que merda de dia",
      "que chata essa aula",
      "puta que pariu, passei na prova",
      "acende a luz",
      "me lembra de fechar a boca do fogão",
    ]) {
      expect(describeNow(after(line)), line).toBe("");
    }
  });

  it("explode se ele insiste, esfria aos poucos e amolece com desculpa", () => {
    expect(describeNow(after("sua burra", "vai se foder"))).toContain("FURIOSA");
    const temper = after("sua burra", "que horas são?");
    expect(temper.isFuming).toBe(false);
    expect(describeNow(temper)).toContain("CARA FECHADA");
    temper.hear("e amanhã?");
    expect(describeNow(temper)).toBe("");
    expect(describeNow(after("sua burra", "desculpa vai"))).toContain("amolecendo");
  });

  it("respeita os modos Séria e Foco travados", () => {
    expect(after("sua burra").describe("serious", true)).toBe("");
  });

  it("mantém o rosto bravo e a despedida brava no meio da briga", () => {
    expect(after("sua burra").matchMood("neutral")).toBe("furious");
    expect(after("oi").matchMood("neutral")).toBe("neutral");
    expect(["angry", "furious"]).toContain(pickGoodbye("playful", true).mood);
  });
});
