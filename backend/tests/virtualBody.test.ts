import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { registerRoutes } from "../src/app.js";
import { DEFAULT_USER_PROFILE } from "../src/brain/memory.js";
import { buildSystemPrompt } from "../src/brain/personality.js";
import { FileMochiGifStore } from "../src/integrations/mochiGifs.js";
import { AssistantMoodSchema } from "../src/protocol/messages.js";

describe("Etapa 5 — Corpo Virtual, Escalas Emocionais e Catálogo Mochi GIFs", () => {
  it("valida os humores expandidos no protocolo e injeta escalas emocionais no prompt", () => {
    const newMoods = [
      "laughing",
      "loving",
      "kissy",
      "cool",
      "shocked",
      "embarrassed",
      "silly",
      "winking",
      "crying",
      "angry",
      "furious",
      "eyeroll",
    ];
    for (const mood of newMoods) {
      expect(AssistantMoodSchema.safeParse(mood).success).toBe(true);
    }

    const prompt = buildSystemPrompt({
      profile: DEFAULT_USER_PROFILE,
      currentMode: "playful",
      modeLocked: false,
    });
    expect(prompt).toContain("ESCALAS EMOCIONAIS");
    expect(prompt).toContain('"loving"');
    expect(prompt).toContain('"furious"');
    // O que o protocolo aceita precisa estar na lista que a IA recebe
    expect(prompt).toContain(AssistantMoodSchema.options.join("|"));
  });

  it("organiza GIFs locais em escalas emocionais e bloqueia path traversal", () => {
    const dir = mkdtempSync(join(tmpdir(), "kiki-mochi-test-"));
    try {
      const fakeGif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // "GIF89a"
      for (const name of [
        "smile.gif",
        "happy.gif",
        "love.gif",
        "angry.gif",
        "furious.gif",
        "rain.gif",
        "ignore.txt",
      ]) {
        writeFileSync(join(dir, name), fakeGif);
      }

      const store = new FileMochiGifStore(dir);
      const catalog = store.getCatalog();

      expect(catalog.available).toBe(true);
      expect(catalog.total).toBe(6);

      const alegria = catalog.scales.find((s) => s.id === "alegria");
      expect(alegria?.files).toEqual(["smile.gif", "happy.gif", "love.gif"]);

      const irritacao = catalog.scales.find((s) => s.id === "irritacao");
      expect(irritacao?.files).toEqual(["angry.gif", "furious.gif"]);

      const avulsos = catalog.scales.find((s) => s.id === "avulsos");
      expect(avulsos?.files).toEqual(["rain.gif"]);

      // Segurança contra path traversal
      expect(store.readGif("../secret.gif")).toBeNull();
      expect(store.readGif("happy.gif")).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serve o Corpo Virtual em /, assets PWA e /api/mochi-gifs com segurança", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kiki-mochi-http-"));
    try {
      writeFileSync(join(dir, "happy.gif"), Buffer.from("GIF89a"));
      const mochiGifs = new FileMochiGifStore(dir);
      const dummyUpgrade = (() => async (_c: unknown, next: () => Promise<void>) =>
        next()) as unknown as Parameters<typeof registerRoutes>[1]["upgradeWebSocket"];

      const app = registerRoutes(new Hono(), {
        upgradeWebSocket: dummyUpgrade,
        mochiGifs,
        readPublicAsset: (name) => {
          if (name === "index.html") return "<html>Kiki Body</html>";
          if (name === "manifest.json") return '{"name":"Kiki"}';
          if (name === "icon.svg") return "<svg></svg>";
          return undefined;
        },
      });

      const homeRes = await app.request("/");
      expect(homeRes.status).toBe(200);
      expect(await homeRes.text()).toContain("Kiki Body");

      const manifestRes = await app.request("/manifest.json");
      expect(manifestRes.status).toBe(200);

      const listRes = await app.request("/api/mochi-gifs");
      expect(listRes.status).toBe(200);
      expect(((await listRes.json()) as { total: number }).total).toBe(1);

      const gifRes = await app.request("/api/mochi-gifs/happy.gif");
      expect(gifRes.status).toBe(200);
      expect(gifRes.headers.get("Content-Type")).toBe("image/gif");

      const badRes = await app.request("/api/mochi-gifs/..%2Fsecret.gif");
      expect(badRes.status).toBe(404);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
