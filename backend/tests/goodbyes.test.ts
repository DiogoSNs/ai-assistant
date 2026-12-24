import { describe, expect, it } from "vitest";
import { pickGoodbye } from "../src/session/goodbyes.js";

describe("Despedida ao mandar descansar", () => {
  it("às vezes faz drama no modo descontraído, sem repetir a frase anterior", () => {
    const goodbyes = Array.from({ length: 300 }, () => pickGoodbye("playful"));
    const dramatic = goodbyes.filter((g) => ["sad", "crying", "angry"].includes(g.mood));
    expect(dramatic.length).toBeGreaterThan(60);
    expect(dramatic.length).toBeLessThan(200);
    goodbyes.reduce((previous, next) => {
      expect(next.text).not.toBe(previous.text);
      return next;
    });
  });

  it("não faz drama nos outros modos", () => {
    for (const mode of ["serious", "focus", "chill", "creative"] as const) {
      for (let i = 0; i < 40; i++) {
        expect(["tired", "happy"]).toContain(pickGoodbye(mode).mood);
      }
    }
  });
});
