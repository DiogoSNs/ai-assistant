import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { registerRoutes } from "../src/app.js";
import {
  KIKI_SESSION_COOKIE,
  constantTimeStringEqual,
  deriveSessionToken,
  isRequestAuthorized,
  verifyPinAttempt,
} from "../src/security/pinAuth.js";
import {
  SqliteGoogleTokenStore,
  SqliteKvStore,
  SqliteMochiGifStore,
  SqliteNoteStore,
  SqliteSpotifyTokenStore,
  SqliteTtsUsageStore,
  SqliteVirtualHomeStore,
  initKikiSqliteSchema,
  type SqliteExecutor,
} from "../src/worker/sqliteStores.js";
import {
  PinRateLimiter,
  type AttemptMap,
  type PinGuard,
} from "../src/security/pinRateLimiter.js";
import { RemotePcBridgeProvider } from "../src/worker/remotePcBridge.js";
import type { ServerMessage } from "../src/protocol/messages.js";

/** Mock leve em memória do SqlStorage síncrono do Durable Object. */
function createInMemorySql(): SqliteExecutor {
  const kv = new Map<string, string>();
  const gifs = new Map<string, Uint8Array>();

  return {
    exec(query: string, ...bindings: unknown[]) {
      const q = query.trim().replace(/\s+/g, " ");
      if (q.startsWith("CREATE TABLE")) {
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT value FROM kv_store WHERE key = ?")) {
        const val = kv.get(String(bindings[0]));
        return { toArray: () => (val !== undefined ? [{ value: val }] : []) };
      }
      if (q.startsWith("INSERT OR REPLACE INTO kv_store")) {
        kv.set(String(bindings[0]), String(bindings[1]));
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT filename FROM mochi_gifs")) {
        const rows = Array.from(gifs.keys())
          .sort()
          .map((filename) => ({ filename }));
        return { toArray: () => rows };
      }
      if (q.startsWith("SELECT data FROM mochi_gifs WHERE filename = ?")) {
        const data = gifs.get(String(bindings[0]));
        return { toArray: () => (data ? [{ data }] : []) };
      }
      if (q.startsWith("INSERT OR REPLACE INTO mochi_gifs")) {
        gifs.set(String(bindings[0]), bindings[1] as Uint8Array);
        return { toArray: () => [] };
      }
      if (q.startsWith("DELETE FROM mochi_gifs WHERE filename = ?")) {
        gifs.delete(String(bindings[0]));
        return { toArray: () => [] };
      }
      if (q === "DELETE FROM mochi_gifs") {
        gifs.clear();
        return { toArray: () => [] };
      }
      throw new Error(`SQL não suportado no mock: ${q}`);
    },
  };
}

describe("Etapa 6A — Segurança por PIN e Persistência SQLite (Cloudflare Workers)", () => {
  it("valida PIN em tempo constante e protege rotas até autenticar via cookie ou X-Kiki-Pin", async () => {
    const pin = "987654";
    expect(await constantTimeStringEqual(pin, pin)).toBe(true);
    expect(await constantTimeStringEqual("000000", pin)).toBe(false);

    const secret = "s".repeat(64);
    const token = await deriveSessionToken(pin, secret);
    const reqWithCookie = new Request("https://kiki.example.workers.dev/api/mochi-gifs", {
      headers: { Cookie: `${KIKI_SESSION_COOKIE}=${token}` },
    });
    expect(await isRequestAuthorized(reqWithCookie, pin, secret)).toBe(true);
    expect(await isRequestAuthorized(reqWithCookie, "123456", secret)).toBe(false);
    expect(await isRequestAuthorized(reqWithCookie, pin, "x".repeat(64))).toBe(false);

    const reqWithHeader = new Request("https://kiki.example.workers.dev/api/mochi-gifs", {
      headers: { "X-Kiki-Pin": pin },
    });
    expect(await isRequestAuthorized(reqWithHeader, pin, secret)).toBe(true);

    const app = registerRoutes(new Hono(), {
      accessPin: pin,
      readPublicAsset: (name) =>
        name === "index.html" ? "<html>KIKI_UNLOCKED</html>" : undefined,
    });

    // Sem PIN -> / mostra tela OLED de PIN e /api/* devolve 401
    const lockedHome = await app.request("/");
    expect(lockedHome.status).toBe(200);
    expect(await lockedHome.text()).toContain("Digite o PIN");

    const lockedApi = await app.request("/api/mochi-gifs");
    expect(lockedApi.status).toBe(401);

    // /health permanece acessível para monitoramento
    const health = await app.request("/health");
    expect(health.status).toBe(200);

    // PIN errado -> 401
    const wrong = await app.request("/auth/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: "111111" }),
    });
    expect(wrong.status).toBe(401);

    // PIN certo -> emite cookie HttpOnly e libera acesso
    const ok = await app.request("/auth/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    expect(ok.status).toBe(200);
    const setCookie = ok.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain(`${KIKI_SESSION_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");

    const cookiePair = setCookie.split(";")[0] ?? "";
    const unlockedHome = await app.request("/", {
      headers: { Cookie: cookiePair },
    });
    expect(unlockedHome.status).toBe(200);
    expect(await unlockedHome.text()).toContain("KIKI_UNLOCKED");
  });

  it("bloqueia o PIN após 5 palpites diferentes sem derrubar quem já entrou", async () => {
    const pin = "987654";
    const sessionSecret = "s".repeat(64);
    const app = registerRoutes(new Hono(), { accessPin: pin, sessionSecret });
    const tryPin = (value: string) =>
      app.request("/auth/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: value }),
      });

    // Repetir o mesmo palpite não conta de novo
    for (let i = 0; i < 8; i++) expect((await tryPin("000000")).status).toBe(401);
    for (const guess of ["1", "2", "3"]) expect((await tryPin(guess)).status).toBe(401);
    expect((await tryPin("4")).status).toBe(429);

    const blocked = await tryPin(pin);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);

    const cookie = `${KIKI_SESSION_COOKIE}=${await deriveSessionToken(pin, sessionSecret)}`;
    const device = await app.request("/api/voices", { headers: { Cookie: cookie } });
    expect(device.status).toBe(200);
  });

  it("recusa cookie calculado só a partir do PIN, como fazia a versão antiga", async () => {
    const pin = "987654";
    const app = registerRoutes(new Hono(), { accessPin: pin });
    const oldToken = createHmac("sha256", pin).update("kiki-cloud-session-v1").digest("hex");
    for (const token of [oldToken, await deriveSessionToken(pin, pin)]) {
      const res = await app.request("/api/voices", {
        headers: { Cookie: `${KIKI_SESSION_COOKIE}=${token}` },
      });
      expect(res.status).toBe(401);
    }
  });

  it("tentativas simultâneas não passam juntas pelo limite", async () => {
    const store = new PinRateLimiter();
    const later = () => new Promise((r) => setTimeout(r, 1));
    const guard: PinGuard = {
      retryAfter: async (c) => (await later(), store.retryAfter(c)),
      recordFailure: async (c, g) => (await later(), store.recordFailure(c, g)),
      recordSuccess: async (c) => (await later(), store.recordSuccess(c)),
    };
    const guesses = Array.from({ length: 200 }, (_, i) => String(987_455 + i));
    const results = await Promise.all(
      guesses.map((g) => verifyPinAttempt(g, "987654", guard, "a")),
    );
    expect(results.some((r) => r.ok)).toBe(false);
    expect(store.retryAfter("a")).toBeGreaterThan(0);
  });

  it("não guarda palpites sem fim durante um ataque", () => {
    let saved: AttemptMap = {};
    const limiter = new PinRateLimiter({
      load: () => structuredClone(saved),
      save: (a) => {
        saved = a;
      },
    });
    for (let i = 0; i < 500; i++) limiter.recordFailure("a", `errado${i}`);
    expect(saved.a?.seen).toHaveLength(5);
  });

  it("recusa comandos vindos de outro site aberto no navegador", async () => {
    const app = registerRoutes(new Hono(), {});
    const post = (origin?: string) =>
      app.request("http://localhost:3001/api/smart-home/scene", {
        method: "POST",
        headers: origin ? { Origin: origin } : {},
      });
    expect((await post("https://site-malicioso.com")).status).toBe(403);
    expect((await post("http://localhost:3001")).status).toBe(503);
    expect((await post()).status).toBe(503);
  });

  it("persiste todos os stores (OAuth, notas, cota TTS, casa virtual e GIFs BLOB) no SQLite do Durable Object", () => {
    const sql = createInMemorySql();
    initKikiSqliteSchema(sql);
    const kv = new SqliteKvStore(sql);

    const googleStore = new SqliteGoogleTokenStore(kv);
    googleStore.save({
      pessoal: {
        account: "pessoal",
        email: "user@example.com",
        accessToken: "acc",
        refreshToken: "ref",
        expiresAt: 123456,
        scopes: [],
      },
    });
    expect(googleStore.load().pessoal?.email).toBe("user@example.com");

    const spotifyStore = new SqliteSpotifyTokenStore(kv);
    spotifyStore.save({
      displayName: "Didi",
      accessToken: "sp-acc",
      refreshToken: "sp-ref",
      expiresAt: 999999,
      scopes: ["streaming"],
    });
    expect(spotifyStore.load()?.displayName).toBe("Didi");

    const noteStore = new SqliteNoteStore(kv);
    noteStore.save([
      { id: "1", content: "Comprar ESP32-S3", category: "projeto", createdAt: "2026-12-23" },
    ]);
    expect(noteStore.load()).toHaveLength(1);

    const ttsStore = new SqliteTtsUsageStore(kv);
    ttsStore.save({ monthKey: "2026-12", charsUsed: 4200 });
    expect(ttsStore.load()?.charsUsed).toBe(4200);

    const homeStore = new SqliteVirtualHomeStore(kv);
    homeStore.save([{ id: "l1", name: "Luz Quarto", kind: "light", isOn: true }]);
    expect(homeStore.load()?.[0]?.name).toBe("Luz Quarto");

    const gifStore = new SqliteMochiGifStore(sql);
    const gifBytes = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    expect(gifStore.putGif("happy.gif", gifBytes)).toBe(true);
    expect(gifStore.putGif("../evil.gif", gifBytes)).toBe(false);
    expect(gifStore.getCatalog().total).toBe(1);
    expect(gifStore.readGif("happy.gif")).toEqual(gifBytes);
    expect(gifStore.readGif("../evil.gif")).toBeNull();
  });

  it("despacha comandos da ponte PC via WebSocket (volume e abrir app) e falha com segurança se desconectar", async () => {
    const bridge = new RemotePcBridgeProvider(1_000);
    expect(bridge.isAvailable()).toBe(false);

    const sent: ServerMessage[] = [];
    bridge.attach("ws-desktop-1", (msg) => {
      sent.push(msg);
      if (msg.type === "pc_command") {
        if (msg.command === "set_volume") {
          bridge.handleResult({
            requestId: msg.requestId,
            ok: true,
            data: { volumePercent: 65, muted: false },
          });
        } else if (msg.command === "open_app") {
          bridge.handleResult({
            requestId: msg.requestId,
            ok: true,
            data: { app: "Spotify" },
          });
        } else if (msg.command === "close_app") {
          bridge.handleResult({
            requestId: msg.requestId,
            ok: true,
            data: { app: "Spotify", closed: false, note: "pode pedir para salvar" },
          });
        }
      }
    });

    expect(bridge.isAvailable()).toBe(true);
    const vol = await bridge.setVolume(65);
    expect(vol.volumePercent).toBe(65);
    expect(vol.muted).toBe(false);

    const app = await bridge.openApp("spotify");
    expect(app).toEqual({ ok: true, app: "Spotify" });
    expect(await bridge.closeApp("spotify")).toEqual({
      ok: true,
      app: "Spotify",
      closed: false,
      note: "pode pedir para salvar",
    });
    expect(sent).toHaveLength(3);

    bridge.detach("ws-desktop-1");
    expect(bridge.isAvailable()).toBe(false);
    await expect(bridge.setVolume(40)).rejects.toThrow(/app Desktop/i);
  });
});
