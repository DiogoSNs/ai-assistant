import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { registerRoutes } from "../src/app.js";
import {
  SPOTIFY_OAUTH_SCOPES,
  SpotifyAuthManager,
  type SpotifyTokenStore,
  type StoredSpotifyToken,
} from "../src/integrations/spotifyAuth.js";
import {
  createLongTermMemoryTools,
  type NoteStore,
  type StoredNote,
} from "../src/tools/memoryTools.js";
import { createSpotifyTools } from "../src/tools/spotify/spotifyTools.js";

function createMemorySpotifyStore(
  initial: StoredSpotifyToken | null = null,
): SpotifyTokenStore {
  let token = initial ? { ...initial } : null;
  return {
    load: () => (token ? { ...token } : null),
    save: (next) => {
      token = { ...next };
    },
  };
}

function createMemoryNoteStore(): NoteStore {
  let notes: StoredNote[] = [];
  return {
    load: () => [...notes],
    save: (next) => {
      notes = [...next];
    },
  };
}

function jsonRes(body: unknown, status: number = 200): Response {
  if (status === 204) return new Response(null, { status: 204 });
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("SpotifyAuthManager (OAuth 2.0 com 127.0.0.1 e auto-refresh)", () => {
  it("usa redirect URI 127.0.0.1, conclui callback e renova token expirado", async () => {
    const store = createMemorySpotifyStore();
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("accounts.spotify.com/api/token")) {
        return jsonRes({
          access_token: "sp-access-1",
          refresh_token: "sp-refresh-1",
          expires_in: 3600,
        });
      }
      if (url.includes("api.spotify.com/v1/me")) {
        return jsonRes({ id: "didi123", display_name: "Didi" });
      }
      return jsonRes({}, 404);
    });

    const auth = new SpotifyAuthManager({
      clientId: "sp-id",
      clientSecret: "sp-sec",
      store,
      fetchImpl: fetchMock,
    });

    const url = new URL(auth.createAuthorizationUrl());
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://127.0.0.1:3001/auth/spotify/callback",
    );

    const state = url.searchParams.get("state")!;
    const linked = await auth.handleCallback("code-xyz", state);
    expect(linked).toEqual({ displayName: "Didi", userId: "didi123" });

    // Força expiração -> deve renovar automaticamente
    const saved = store.load()!;
    saved.expiresAt = Date.now() - 10_000;
    store.save(saved);

    fetchMock.mockResolvedValueOnce(
      jsonRes({ access_token: "sp-access-2", expires_in: 3600 }),
    );
    expect(await auth.getAccessToken()).toBe("sp-access-2");
  });
});

describe("Ferramentas Spotify Premium (Bloco 3C)", () => {
  const ctx = {
    timeZone: "America/Sao_Paulo",
    signal: new AbortController().signal,
  };

  function makeConnectedAuth() {
    return new SpotifyAuthManager({
      clientId: "id",
      clientSecret: "sec",
      store: createMemorySpotifyStore({
        displayName: "Didi",
        userId: "didi123",
        accessToken: "valid-token",
        refreshToken: "ref-token",
        expiresAt: Date.now() + 600_000,
        scopes: [],
      }),
    });
  }

  it("consulta música atual, curte faixa e transfere dispositivo para celular", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/me/player?") && !init?.method) {
        return jsonRes({
          is_playing: true,
          shuffle_state: false,
          repeat_state: "off",
          device: { id: "pc-1", name: "Predator Helios", type: "Computer", volume_percent: 60 },
          item: {
            id: "trk-1",
            uri: "spotify:track:trk-1",
            name: "Numb",
            artists: [{ name: "Linkin Park" }],
            album: { name: "Meteora" },
          },
        });
      }
      if (url.includes("/me/player/devices")) {
        return jsonRes({
          devices: [
            { id: "pc-1", name: "Predator Helios", type: "Computer", is_active: true },
            { id: "cel-2", name: "Galaxy Didi", type: "Smartphone", is_active: false },
          ],
        });
      }
      if (url.includes("/me/player/currently-playing")) {
        return jsonRes({
          item: {
            id: "trk-1",
            uri: "spotify:track:trk-1",
            name: "Numb",
            artists: [{ name: "Linkin Park" }],
          },
        });
      }
      if (url.includes("/me/library?uris=spotify%3Atrack%3Atrk-1") && init?.method === "PUT") {
        return jsonRes(null, 204);
      }
      if (url.endsWith("/me/player") && init?.method === "PUT") {
        return jsonRes(null, 204);
      }
      return jsonRes({}, 404);
    });

    const [nowPlaying, control] = createSpotifyTools(makeConnectedAuth(), fetchMock);

    const np = JSON.parse(await nowPlaying.execute({}, ctx));
    expect(np.track).toBe("Numb");
    expect(np.artists).toBe("Linkin Park");
    expect(np.devices).toHaveLength(2);

    const liked = JSON.parse(
      await control.execute({ action: "like_current" }, ctx),
    );
    expect(liked.liked).toBe(true);

    const transferred = JSON.parse(
      await control.execute(
        { action: "transfer_device", deviceName: "celular" },
        ctx,
      ),
    );
    expect(transferred.transferredTo).toBe("Galaxy Didi");
  });

  it("toca playlist pessoal pelo nome, coloca música na fila e salva música em playlist", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/me/playlists")) {
        return jsonRes({
          items: [
            { id: "pl-treino", uri: "spotify:playlist:pl-treino", name: "Treino Pesado" },
          ],
        });
      }
      if (url.includes("/search?")) {
        return jsonRes({
          tracks: {
            items: [
              {
                id: "trk-2",
                uri: "spotify:track:trk-2",
                name: "Faint",
                artists: [{ name: "Linkin Park" }],
              },
            ],
          },
        });
      }
      if (url.includes("/me/player/play") && init?.method === "PUT") {
        return jsonRes(null, 204);
      }
      if (url.includes("/me/player/queue") && init?.method === "POST") {
        return jsonRes(null, 204);
      }
      if (url.includes("/me/player/currently-playing")) {
        return jsonRes({
          item: {
            id: "trk-2",
            uri: "spotify:track:trk-2",
            name: "Faint",
          },
        });
      }
      if (url.includes("/playlists/pl-treino/items") && init?.method === "POST") {
        return jsonRes({ snapshot_id: "snap-1" }, 201);
      }
      return jsonRes({}, 404);
    });

    const [, , playSearch, addToPlaylist] = createSpotifyTools(
      makeConnectedAuth(),
      fetchMock,
    );

    const plOut = JSON.parse(
      await playSearch.execute({ query: "treino", type: "playlist", queue: false }, ctx),
    );
    expect(plOut.source).toBe("personal_playlist");
    expect(plOut.name).toBe("Treino Pesado");

    const qOut = JSON.parse(
      await playSearch.execute({ query: "Faint Linkin Park", type: "track", queue: true }, ctx),
    );
    expect(qOut.queued).toBe(true);
    expect(qOut.track).toBe("Faint");

    const addOut = JSON.parse(
      await addToPlaylist.execute({ playlistName: "treino" }, ctx),
    );
    expect(addOut.ok).toBe(true);
    expect(addOut.playlist).toBe("Treino Pesado");
  });

  it("seleciona automaticamente o celular disponível quando nenhum dispositivo está ativo", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/me/player/play") && init?.method === "PUT") {
        return jsonRes({ error: { reason: "NO_ACTIVE_DEVICE" } }, 404);
      }
      if (url.includes("/me/player/devices")) {
        return jsonRes({
          devices: [
            { id: "cel-9", name: "Celular do Didi", type: "Smartphone", is_active: false },
          ],
        });
      }
      if (url.includes("/me/player/play?device_id=cel-9") && init?.method === "PUT") {
        return jsonRes(null, 204);
      }
      return jsonRes({}, 404);
    });

    const [, control] = createSpotifyTools(makeConnectedAuth(), fetchMock);
    const out = JSON.parse(await control.execute({ action: "play" }, ctx));
    expect(out.ok).toBe(true);
    expect(out.device).toBe("Celular do Didi");
  });

  it("toca direto no celular quando deviceName='celular' e avisa se o celular não estiver aberto", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/search?")) {
        return jsonRes({
          tracks: {
            items: [
              {
                id: "trk-3",
                uri: "spotify:track:trk-3",
                name: "In The End",
                artists: [{ name: "Linkin Park" }],
              },
            ],
          },
        });
      }
      if (url.includes("/me/player/devices")) {
        return jsonRes({
          devices: [
            { id: "pc-1", name: "Predator Helios", type: "Computer", is_active: true },
          ],
        });
      }
      return jsonRes(null, 204);
    });

    const [, , playSearch] = createSpotifyTools(makeConnectedAuth(), fetchMock);

    // Pediu explicitamente "celular", mas só o PC está aberto -> avisa sem jogar pro PC!
    await expect(
      playSearch.execute(
        { query: "In The End", type: "track", queue: false, deviceName: "celular" },
        ctx,
      ),
    ).rejects.toThrow(/abrir o app do Spotify nele/i);
  });

  it("faz fallback de dispositivo em next/volume e traduz Restriction violated (403)", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/me/player/next") && init?.method === "POST") {
        return jsonRes({ error: { reason: "NO_ACTIVE_DEVICE" } }, 404);
      }
      if (url.includes("/me/player/devices")) {
        return jsonRes({
          devices: [
            { id: "cel-9", name: "Galaxy Didi", type: "Smartphone", is_active: false },
          ],
        });
      }
      if (url.includes("/me/player/next?device_id=cel-9") && init?.method === "POST") {
        return jsonRes(null, 204);
      }
      if (
        url.includes("/me/player/volume?volume_percent=40&device_id=cel-9") &&
        init?.method === "PUT"
      ) {
        return jsonRes(null, 204);
      }
      if (url.endsWith("/me/player/previous") && init?.method === "POST") {
        return jsonRes(
          { error: { status: 403, message: "Player command failed: Restriction violated" } },
          403,
        );
      }
      return jsonRes({}, 404);
    });

    const [, control] = createSpotifyTools(makeConnectedAuth(), fetchMock);

    const nextOut = JSON.parse(await control.execute({ action: "next" }, ctx));
    expect(nextOut.ok).toBe(true);
    expect(nextOut.device).toBe("Galaxy Didi");

    const volOut = JSON.parse(
      await control.execute(
        { action: "volume", volumePercent: 40, deviceName: "celular" },
        ctx,
      ),
    );
    expect(volOut.ok).toBe(true);
    expect(volOut.device).toBe("Galaxy Didi");

    await expect(
      control.execute({ action: "previous" }, ctx),
    ).rejects.toThrow(/suspensão em segundo plano/i);
  });

  it("prioriza dispositivo externo no fallback e cai na Kiki (Mesa) quando só ela está online, além de aceitar deviceName='Kiki'", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/me/player/play") && init?.method === "PUT") {
        return jsonRes({ error: { reason: "NO_ACTIVE_DEVICE" } }, 404);
      }
      if (url.includes("/me/player/devices")) {
        return jsonRes({
          devices: [
            { id: "kiki-web-1", name: "Kiki (Mesa)", type: "Computer", is_active: false },
          ],
        });
      }
      if (
        url.includes("/me/player/play?device_id=kiki-web-1") &&
        init?.method === "PUT"
      ) {
        return jsonRes(null, 204);
      }
      return jsonRes({}, 404);
    });

    const [, control] = createSpotifyTools(makeConnectedAuth(), fetchMock);

    // Sem nenhum outro dispositivo aberto -> fallback automático para Kiki (Mesa)
    const autoOut = JSON.parse(await control.execute({ action: "play" }, ctx));
    expect(autoOut.ok).toBe(true);
    expect(autoOut.device).toBe("Kiki (Mesa)");

    // Pedindo explicitamente "na Kiki" -> seleciona Kiki (Mesa)
    const explicitOut = JSON.parse(
      await control.execute({ action: "play", deviceName: "Kiki" }, ctx),
    );
    expect(explicitOut.ok).toBe(true);
    expect(explicitOut.device).toBe("Kiki (Mesa)");
  });

  it("trata computador, notebook, laptop e PC como o mesmo dispositivo (sem confundir com Kiki)", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/me/player/devices")) {
        return jsonRes({
          devices: [
            { id: "kiki-web-1", name: "Kiki (Mesa)", type: "Computer", is_active: false },
            { id: "pc-predator", name: "DESKTOP-HELIOS", type: "Computer", is_active: false },
          ],
        });
      }
      if (
        url.includes("/me/player/play?device_id=pc-predator") &&
        init?.method === "PUT"
      ) {
        return jsonRes(null, 204);
      }
      return jsonRes({}, 404);
    });

    const [, control] = createSpotifyTools(makeConnectedAuth(), fetchMock);

    for (const alias of ["computador", "notebook", "laptop", "PC", "note"]) {
      const out = JSON.parse(
        await control.execute({ action: "play", deviceName: alias }, ctx),
      );
      expect(out.ok).toBe(true);
      expect(out.device).toBe("DESKTOP-HELIOS");
    }
  });

  it("expõe /auth/spotify/player-token exigindo escopo streaming para o Web Playback SDK", async () => {
    expect(SPOTIFY_OAUTH_SCOPES).toContain("streaming");

    const dummyUpgrade = (() => async (_c: unknown, next: () => Promise<void>) =>
      next()) as unknown as Parameters<typeof registerRoutes>[1]["upgradeWebSocket"];

    // 1. Token antigo sem escopo streaming -> HTTP 403 RECONNECT_REQUIRED
    const authOld = new SpotifyAuthManager({
      clientId: "id",
      clientSecret: "sec",
      store: createMemorySpotifyStore({
        displayName: "Didi",
        userId: "didi",
        accessToken: "tok-old",
        refreshToken: "ref-old",
        expiresAt: Date.now() + 600_000,
        scopes: ["user-modify-playback-state"],
      }),
    });
    const appOld = registerRoutes(new Hono(), {
      upgradeWebSocket: dummyUpgrade,
      spotifyAuth: authOld,
    });
    const res403 = await appOld.request("/auth/spotify/player-token");
    expect(res403.status).toBe(403);
    expect(((await res403.json()) as { error: string }).error).toBe("RECONNECT_REQUIRED");

    // 2. Token com escopo streaming -> HTTP 200 com accessToken e Kiki (Mesa)
    const authOk = new SpotifyAuthManager({
      clientId: "id",
      clientSecret: "sec",
      store: createMemorySpotifyStore({
        displayName: "Didi",
        userId: "didi",
        accessToken: "tok-stream",
        refreshToken: "ref-stream",
        expiresAt: Date.now() + 600_000,
        scopes: [...SPOTIFY_OAUTH_SCOPES],
      }),
    });
    const appOk = registerRoutes(new Hono(), {
      upgradeWebSocket: dummyUpgrade,
      spotifyAuth: authOk,
    });
    const res200 = await appOk.request("/auth/spotify/player-token");
    expect(res200.status).toBe(200);
    expect(await res200.json()).toEqual({
      accessToken: "tok-stream",
      deviceName: "Kiki (Mesa)",
    });
  });

  it("prioriza playlist editável do próprio dono e traduz VOLUME_CONTROL_DISALLOW no celular", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes("/me/player/currently-playing")) {
        return jsonRes({
          item: { id: "trk-5", uri: "spotify:track:trk-5", name: "Papercut" },
        });
      }
      if (url.includes("/me/playlists")) {
        return jsonRes({
          items: [
            {
              id: "pl-spotify-readonly",
              uri: "spotify:playlist:pl-spotify-readonly",
              name: "Treino Spotify Oficial",
              collaborative: false,
              owner: { id: "spotify" },
            },
            {
              id: "pl-didi-own",
              uri: "spotify:playlist:pl-didi-own",
              name: "Treino do Didi",
              collaborative: false,
              owner: { id: "didi123" },
            },
          ],
        });
      }
      if (url.includes("/playlists/pl-didi-own/items") && init?.method === "POST") {
        return jsonRes({ snapshot_id: "snap-2" }, 201);
      }
      if (url.includes("/me/player/volume")) {
        return jsonRes(
          { error: { status: 403, reason: "VOLUME_CONTROL_DISALLOW" } },
          403,
        );
      }
      return jsonRes({}, 404);
    });

    const [, control, , addToPlaylist] = createSpotifyTools(
      makeConnectedAuth(),
      fetchMock,
    );

    const added = JSON.parse(
      await addToPlaylist.execute({ playlistName: "treino" }, ctx),
    );
    expect(added.playlist).toBe("Treino do Didi");

    await expect(
      control.execute({ action: "volume", volumePercent: 80 }, ctx),
    ).rejects.toThrow(/não permite alterar o volume remotamente/i);
  });
});

describe("Memória de Longo Prazo da Kiki (remember / recall / forget)", () => {
  const ctx = {
    timeZone: "America/Sao_Paulo",
    signal: new AbortController().signal,
  };

  it("salva, busca por palavra-chave/categoria e apaga lembretes persistentes", async () => {
    const store = createMemoryNoteStore();
    const [remember, recall, forget] = createLongTermMemoryTools(store);

    const saved1 = JSON.parse(
      await remember.execute(
        { content: "Prova de Redes dia 12 às 14h", category: "estudo" },
        ctx,
      ),
    );
    expect(saved1.saved).toBe(true);

    await remember.execute(
      { content: "Comprar filamento preto para carcaça da Kiki", category: "projeto" },
      ctx,
    );

    const onlyStudy = JSON.parse(
      await recall.execute({ category: "estudo" }, ctx),
    );
    expect(onlyStudy.count).toBe(1);
    expect(onlyStudy.notes[0].content).toContain("Prova de Redes");

    const byQuery = JSON.parse(await recall.execute({ query: "filamento" }, ctx));
    expect(byQuery.count).toBe(1);

    const forgotten = JSON.parse(await forget.execute({ query: "Redes" }, ctx));
    expect(forgotten.removed).toBe(1);
    expect(forgotten.remaining).toBe(1);
  });

  it("acha a nota com outras palavras e nunca apaga várias de uma vez", async () => {
    const store = createMemoryNoteStore();
    const [remember, recall, forget] = createLongTermMemoryTools(store);
    for (const content of ["Prova de redes dia 12", "Prova de cálculo dia 15", "Senha do portão é azul"]) {
      await remember.execute({ content, category: "geral" }, ctx);
    }
    const run = async (json: Promise<string>) => JSON.parse(await json);

    const byWords = await run(recall.execute({ query: "quando é a minha prova de redes" }, ctx));
    expect(byWords.notes[0].content).toBe("Prova de redes dia 12");
    expect(byWords.count).toBe(1);

    const noMatch = await run(recall.execute({ query: "churrasco" }, ctx));
    expect(noMatch.aviso).toBeTruthy();
    expect(noMatch.count).toBe(3);

    const unsure = await run(forget.execute({ query: "prova" }, ctx));
    expect(unsure.removed).toBe(0);
    expect(unsure.candidates).toHaveLength(2);
    expect((await run(forget.execute({ query: "prova de física" }, ctx))).removed).toBe(0);
    expect(store.load()).toHaveLength(3);
    expect((await run(forget.execute({ query: unsure.candidates[1].id }, ctx))).removed).toBe(1);
    expect(store.load().map((n) => n.content)).not.toContain("Prova de cálculo dia 15");
  });
});
