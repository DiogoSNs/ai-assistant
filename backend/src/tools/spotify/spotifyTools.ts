import { z } from "zod";
import type { SpotifyAuthManager } from "../../integrations/spotifyAuth.js";
import type { ToolDefinition } from "../types.js";

const SPOTIFY_API_BASE = "https://api.spotify.com/v1";

interface SpotifyDevice {
  id: string | null;
  is_active: boolean;
  name: string;
  type: string;
  volume_percent?: number;
}

interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  type?: string;
  artists?: Array<{ name: string }>;
  album?: { name: string };
  show?: { name: string };
}

interface SpotifyPlaylist {
  id: string;
  uri: string;
  name: string;
  collaborative?: boolean;
  owner?: { id?: string; display_name?: string };
}

/** Traduz erros HTTP da API do Spotify em mensagens claras (reusável com texto já lido). */
function throwSpotifyHttpError(
  status: number,
  text: string,
  action: string,
): never {
  if (status === 404 || text.includes("NO_ACTIVE_DEVICE")) {
    throw new Error(
      "Nenhum dispositivo com o Spotify aberto ou ativo no momento. Peça ao Didi para abrir o Spotify no PC ou no celular.",
    );
  }
  if (status === 403 && text.includes("PREMIUM_REQUIRED")) {
    throw new Error("Este comando exige conta Spotify Premium.");
  }
  if (status === 403 && text.includes("VOLUME_CONTROL_DISALLOW")) {
    throw new Error(
      "O Spotify não permite alterar o volume remotamente nesse aparelho (como celulares). Peça ao Didi para usar os botões de volume do próprio aparelho.",
    );
  }
  if (
    status === 403 &&
    (text.includes("Restriction violated") || text.includes("PLAYER_COMMAND_FAILED"))
  ) {
    throw new Error(
      "O Spotify recusou o comando no estado atual (pode estar pausado, sem próxima música na fila, ou o app no celular entrou em suspensão em segundo plano). Peça ao Didi para abrir o Spotify e tentar de novo.",
    );
  }
  throw new Error(
    `Spotify (${action}) erro HTTP ${status}: ${text.slice(0, 150)}`,
  );
}

/** Traduz erros comuns da API do Spotify em mensagens claras para a Kiki falar. */
async function assertSpotifyOk(res: Response, action: string): Promise<void> {
  if (res.ok || res.status === 204) return;
  const text = await res.text().catch(() => "");
  throwSpotifyHttpError(res.status, text, action);
}

async function fetchDevices(
  token: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<SpotifyDevice[]> {
  const res = await fetchImpl(`${SPOTIFY_API_BASE}/me/player/devices`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { devices?: SpotifyDevice[] };
  return data.devices ?? [];
}

async function fetchUserPlaylists(
  token: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<SpotifyPlaylist[]> {
  const res = await fetchImpl(`${SPOTIFY_API_BASE}/me/playlists?limit=50`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { items?: SpotifyPlaylist[] };
  return data.items ?? [];
}

/**
 * Localiza um dispositivo Spotify pelo nome parcial ou apelido em português
 * ("celular" -> Smartphone, "pc"/"computador"/"notebook" -> Computer,
 *  "tv" -> TV, "kiki"/"mesa"/"aqui" -> player embutido Kiki (Mesa)).
 */
function findMatchingDevice(
  devices: SpotifyDevice[],
  deviceName: string,
): SpotifyDevice | undefined {
  const targetQuery = normalizeText(deviceName);
  return devices.find((d) => {
    if (!d.id) return false;
    const nameNorm = normalizeText(d.name);
    const typeNorm = normalizeText(d.type);

    if (
      targetQuery.includes("kiki") ||
      targetQuery.includes("mesa") ||
      targetQuery.includes("navegador") ||
      targetQuery === "aqui" ||
      targetQuery.includes("voce")
    ) {
      return nameNorm.includes("kiki");
    }
    if (
      targetQuery.includes("celular") ||
      targetQuery.includes("telefone") ||
      targetQuery.includes("phone") ||
      targetQuery.includes("android")
    ) {
      return typeNorm === "smartphone" || nameNorm.includes(targetQuery);
    }
    if (
      targetQuery.includes("pc") ||
      targetQuery.includes("computador") ||
      targetQuery.includes("notebook") ||
      targetQuery.includes("laptop") ||
      targetQuery.includes("predator") ||
      /\bnote\b/.test(targetQuery)
    ) {
      return (
        (typeNorm === "computer" && !nameNorm.includes("kiki")) ||
        (!nameNorm.includes("kiki") && nameNorm.includes(targetQuery))
      );
    }
    if (targetQuery.includes("tv") || targetQuery.includes("televisao")) {
      return typeNorm === "tv" || nameNorm.includes(targetQuery);
    }
    return nameNorm.includes(targetQuery) || typeNorm.includes(targetQuery);
  });
}

function appendDeviceId(url: string, deviceId: string): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}device_id=${encodeURIComponent(deviceId)}`;
}

/**
 * Envia comando para um dispositivo específico, fazendo transferência explícita
 * (`PUT /me/player`) e reenvio caso um player inativo (ex.: Web Playback SDK "Kiki (Mesa)")
 * recuse o primeiro comando direto.
 */
async function sendToDeviceWithTransferRetry(params: {
  device: SpotifyDevice;
  token: string;
  url: string;
  method: "PUT" | "POST";
  headers: Record<string, string>;
  payload?: string;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  action: string;
}): Promise<void> {
  const targetedUrl = appendDeviceId(params.url, params.device.id!);
  let res = await params.fetchImpl(targetedUrl, {
    method: params.method,
    headers: params.headers,
    ...(params.payload ? { body: params.payload } : {}),
    signal: params.signal,
  });

  if (!res.ok && res.status !== 204 && !params.device.is_active) {
    const transferRes = await params.fetchImpl(`${SPOTIFY_API_BASE}/me/player`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${params.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ device_ids: [params.device.id!], play: false }),
      signal: params.signal,
    });
    if (transferRes.ok || transferRes.status === 204) {
      res = await params.fetchImpl(targetedUrl, {
        method: params.method,
        headers: params.headers,
        ...(params.payload ? { body: params.payload } : {}),
        signal: params.signal,
      });
    }
  }

  await assertSpotifyOk(res, params.action);
}

/**
 * Executa qualquer comando do player Spotify (`/me/player/play`, `pause`, `next`,
 * `previous`, `volume`, `shuffle`, `repeat`, `queue`) com suporte a:
 * 1. `deviceName` explícito (ex.: "celular", "PC" ou "Kiki"): envia direto pro aparelho pedido
 *    e, se não estiver disponível, avisa para abrir o Spotify lá em vez de mexer em outro;
 * 2. Sem `deviceName`: tenta no dispositivo ativo padrão e faz fallback automático para o
 *    dispositivo externo disponível ou "Kiki (Mesa)" se responder `404 / NO_ACTIVE_DEVICE`.
 */
async function executePlayerCommandWithDeviceFallback(params: {
  token: string;
  url: string;
  method: "PUT" | "POST";
  body?: Record<string, unknown>;
  deviceName?: string;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  action: string;
}): Promise<{ deviceName?: string }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.token}`,
    ...(params.body ? { "Content-Type": "application/json" } : {}),
  };
  const payload = params.body ? JSON.stringify(params.body) : undefined;

  // Caso 1: usuário escolheu um dispositivo específico ("próxima música no celular")
  if (params.deviceName) {
    const devices = await fetchDevices(
      params.token,
      params.fetchImpl,
      params.signal,
    );
    const matched = findMatchingDevice(devices, params.deviceName);
    if (!matched?.id) {
      const openList =
        devices.length > 0
          ? ` Dispositivos visíveis agora: ${devices.map((d) => d.name).join(", ")}.`
          : "";
      throw new Error(
        `Não encontrei "${params.deviceName}" ativo no Spotify agora (se estiver em segundo plano no celular, o sistema pode ter suspendido o Spotify Connect). Peça ao Didi para abrir o app do Spotify nele e tentar novamente.${openList}`,
      );
    }

    await sendToDeviceWithTransferRetry({
      device: matched,
      token: params.token,
      url: params.url,
      method: params.method,
      headers,
      payload,
      fetchImpl: params.fetchImpl,
      signal: params.signal,
      action: params.action,
    });
    return { deviceName: matched.name };
  }

  // Caso 2: comportamento padrão (dispositivo ativo ou fallback pro externo / Kiki (Mesa))
  const firstRes = await params.fetchImpl(params.url, {
    method: params.method,
    headers,
    ...(payload ? { body: payload } : {}),
    signal: params.signal,
  });

  if (firstRes.ok || firstRes.status === 204) {
    return {};
  }

  const firstErr = await firstRes.text().catch(() => "");
  if (firstRes.status === 404 || firstErr.includes("NO_ACTIVE_DEVICE")) {
    const devices = await fetchDevices(
      params.token,
      params.fetchImpl,
      params.signal,
    );
    // Fallback inteligente:
    // 1. Dispositivo já ativo (se houver);
    // 2. Dispositivo externo (PC/celular/TV) se estiver aberto;
    // 3. Player embutido "Kiki (Mesa)" quando nenhum outro dispositivo estiver online!
    const available =
      devices.find((d) => d.is_active && d.id) ??
      devices.find((d) => Boolean(d.id) && !normalizeText(d.name).includes("kiki")) ??
      devices.find((d) => Boolean(d.id));

    if (available?.id) {
      await sendToDeviceWithTransferRetry({
        device: available,
        token: params.token,
        url: params.url,
        method: params.method,
        headers,
        payload,
        fetchImpl: params.fetchImpl,
        signal: params.signal,
        action: params.action,
      });
      return { deviceName: available.name };
    }

    throw new Error(
      "Nenhum dispositivo com o Spotify ativo no momento (em segundo plano no celular, o Spotify Connect costuma hibernar). Peça ao Didi para abrir o Spotify no PC ou no celular.",
    );
  }

  throwSpotifyHttpError(firstRes.status, firstErr, params.action);
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

const ControlArgsSchema = z.object({
  action: z.enum([
    "play",
    "pause",
    "next",
    "previous",
    "volume",
    "shuffle_on",
    "shuffle_off",
    "repeat_track",
    "repeat_context",
    "repeat_off",
    "like_current",
    "transfer_device",
  ]),
  volumePercent: z.number().int().min(0).max(100).optional(),
  deviceName: z.string().trim().min(1).optional(),
});

const PlaySearchArgsSchema = z.object({
  query: z.string().trim().min(1).max(160),
  type: z.enum(["track", "artist", "album", "playlist"]).default("track"),
  queue: z.boolean().default(false),
  deviceName: z.string().trim().min(1).optional(),
});

const AddToPlaylistArgsSchema = z.object({
  playlistName: z.string().trim().min(1).max(120),
});

/**
 * Cria o pacote completo de 4 ferramentas do Spotify Premium (Bloco 3C):
 * 1. `spotify_now_playing`: música atual + dispositivos disponíveis;
 * 2. `spotify_control`: play, pause, pular, voltar, volume, shuffle, repeat, curtir atual, trocar dispositivo;
 * 3. `spotify_play_search`: busca e toca agora OU coloca na fila (incluindo playlists pessoais);
 * 4. `spotify_add_to_playlist`: salva a música atual dentro de uma playlist do usuário.
 */
export function createSpotifyTools(
  auth: SpotifyAuthManager,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
) {
  const nowPlayingTool: ToolDefinition<Record<string, never>> = {
    name: "spotify_now_playing",
    description:
      "Verifica qual música está tocando agora no Spotify e lista os dispositivos abertos (PC, celular, etc.).",
    activity: "controlling_music",
    jsonSchema: {
      type: "object",
      properties: {},
    },
    argsSchema: z.object({}).passthrough().transform(() => ({})),

    async execute(_args, ctx) {
      const token = await auth.getAccessToken(ctx.signal);

      const [playerRes, devices] = await Promise.all([
        fetchImpl(`${SPOTIFY_API_BASE}/me/player?additional_types=track,episode`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: ctx.signal,
        }),
        fetchDevices(token, fetchImpl, ctx.signal),
      ]);

      if (playerRes.status === 204) {
        return JSON.stringify({
          isPlaying: false,
          message: "Nenhuma música tocando no momento.",
          devices: devices.map((d) => ({
            name: d.name,
            type: d.type,
            active: d.is_active,
          })),
        });
      }

      await assertSpotifyOk(playerRes, "now_playing");
      const data = (await playerRes.json()) as {
        is_playing?: boolean;
        shuffle_state?: boolean;
        repeat_state?: string;
        device?: SpotifyDevice;
        item?: SpotifyTrack | null;
      };

      const item = data.item;
      return JSON.stringify({
        isPlaying: Boolean(data.is_playing),
        itemType: item?.type ?? "track",
        track: item?.name ?? null,
        artists:
          item?.artists?.map((a) => a.name).join(", ") ??
          item?.show?.name ??
          null,
        album: item?.album?.name ?? null,
        device: data.device?.name ?? null,
        volumePercent: data.device?.volume_percent ?? null,
        shuffle: Boolean(data.shuffle_state),
        repeat: data.repeat_state ?? "off",
        devices: devices.map((d) => ({
          name: d.name,
          type: d.type,
          active: d.is_active,
        })),
      });
    },
  };

  const controlTool: ToolDefinition<z.infer<typeof ControlArgsSchema>> = {
    name: "spotify_control",
    description:
      "Controla a reprodução do Spotify: play, pause, next (próxima), previous (anterior), volume (0-100), shuffle_on/off, repeat_track/context/off, like_current (curtir música atual) ou transfer_device (trocar dispositivo).",
    activity: "controlling_music",
    jsonSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description: "Ação de controle desejada no Spotify.",
          enum: [
            "play",
            "pause",
            "next",
            "previous",
            "volume",
            "shuffle_on",
            "shuffle_off",
            "repeat_track",
            "repeat_context",
            "repeat_off",
            "like_current",
            "transfer_device",
          ],
        },
        volumePercent: {
          type: "integer",
          description: "Volume de 0 a 100 (obrigatório quando action='volume').",
        },
        deviceName: {
          type: "string",
          description:
            "Dispositivo específico opcional pedido pelo usuário (ex.: 'PC', 'celular', 'Kiki', 'TV'). Considere 'PC', 'computador', 'notebook' e 'laptop' como o mesmo aparelho (passe 'PC'). IMPORTANTE: a própria Kiki é um player Spotify ('Kiki (Mesa)'); se o usuário disser 'na Kiki', 'aqui', 'na mesa' ou 'em você', preencha deviceName='Kiki'. Omita apenas se ele não especificou o aparelho.",
        },
      },
      required: ["action"],
    },
    argsSchema: ControlArgsSchema,

    async execute(args, ctx) {
      const token = await auth.getAccessToken(ctx.signal);
      const headers = { Authorization: `Bearer ${token}` };

      switch (args.action) {
        case "play": {
          const { deviceName } = await executePlayerCommandWithDeviceFallback({
            token,
            url: `${SPOTIFY_API_BASE}/me/player/play`,
            method: "PUT",
            deviceName: args.deviceName,
            fetchImpl,
            signal: ctx.signal,
            action: "play",
          });
          return JSON.stringify({
            ok: true,
            action: "play",
            ...(deviceName ? { device: deviceName } : {}),
          });
        }

        case "pause": {
          const { deviceName } = await executePlayerCommandWithDeviceFallback({
            token,
            url: `${SPOTIFY_API_BASE}/me/player/pause`,
            method: "PUT",
            deviceName: args.deviceName,
            fetchImpl,
            signal: ctx.signal,
            action: "pause",
          });
          return JSON.stringify({
            ok: true,
            action: "pause",
            ...(deviceName ? { device: deviceName } : {}),
          });
        }

        case "next": {
          const { deviceName } = await executePlayerCommandWithDeviceFallback({
            token,
            url: `${SPOTIFY_API_BASE}/me/player/next`,
            method: "POST",
            deviceName: args.deviceName,
            fetchImpl,
            signal: ctx.signal,
            action: "next",
          });
          return JSON.stringify({
            ok: true,
            action: "next",
            ...(deviceName ? { device: deviceName } : {}),
          });
        }

        case "previous": {
          const { deviceName } = await executePlayerCommandWithDeviceFallback({
            token,
            url: `${SPOTIFY_API_BASE}/me/player/previous`,
            method: "POST",
            deviceName: args.deviceName,
            fetchImpl,
            signal: ctx.signal,
            action: "previous",
          });
          return JSON.stringify({
            ok: true,
            action: "previous",
            ...(deviceName ? { device: deviceName } : {}),
          });
        }

        case "volume": {
          const vol = args.volumePercent ?? 50;
          const { deviceName } = await executePlayerCommandWithDeviceFallback({
            token,
            url: `${SPOTIFY_API_BASE}/me/player/volume?volume_percent=${vol}`,
            method: "PUT",
            deviceName: args.deviceName,
            fetchImpl,
            signal: ctx.signal,
            action: "volume",
          });
          return JSON.stringify({
            ok: true,
            action: "volume",
            volumePercent: vol,
            ...(deviceName ? { device: deviceName } : {}),
          });
        }

        case "shuffle_on":
        case "shuffle_off": {
          const state = args.action === "shuffle_on" ? "true" : "false";
          const { deviceName } = await executePlayerCommandWithDeviceFallback({
            token,
            url: `${SPOTIFY_API_BASE}/me/player/shuffle?state=${state}`,
            method: "PUT",
            deviceName: args.deviceName,
            fetchImpl,
            signal: ctx.signal,
            action: args.action,
          });
          return JSON.stringify({
            ok: true,
            action: args.action,
            ...(deviceName ? { device: deviceName } : {}),
          });
        }

        case "repeat_track":
        case "repeat_context":
        case "repeat_off": {
          const modeMap = {
            repeat_track: "track",
            repeat_context: "context",
            repeat_off: "off",
          } as const;
          const { deviceName } = await executePlayerCommandWithDeviceFallback({
            token,
            url: `${SPOTIFY_API_BASE}/me/player/repeat?state=${modeMap[args.action]}`,
            method: "PUT",
            deviceName: args.deviceName,
            fetchImpl,
            signal: ctx.signal,
            action: args.action,
          });
          return JSON.stringify({
            ok: true,
            action: args.action,
            ...(deviceName ? { device: deviceName } : {}),
          });
        }

        case "like_current": {
          const curRes = await fetchImpl(
            `${SPOTIFY_API_BASE}/me/player/currently-playing?additional_types=track,episode`,
            { headers, signal: ctx.signal },
          );
          if (curRes.status === 204) {
            throw new Error("Não há nenhuma música tocando agora para curtir.");
          }
          await assertSpotifyOk(curRes, "currently_playing");
          const cur = (await curRes.json()) as { item?: SpotifyTrack | null };
          if (cur.item?.type === "episode") {
            throw new Error(
              "O que está tocando agora é um episódio de podcast, não uma música para salvar nos favoritos.",
            );
          }
          if (!cur.item?.id) {
            throw new Error("Não encontrei a faixa atual para curtir.");
          }
          const saveRes = await fetchImpl(
            `${SPOTIFY_API_BASE}/me/library?uris=${encodeURIComponent(`spotify:track:${cur.item.id}`)}`,
            { method: "PUT", headers, signal: ctx.signal },
          );
          await assertSpotifyOk(saveRes, "like_current");
          return JSON.stringify({
            ok: true,
            liked: true,
            track: cur.item.name,
            artists: cur.item.artists?.map((a) => a.name).join(", "),
          });
        }

        case "transfer_device": {
          const devices = await fetchDevices(token, fetchImpl, ctx.signal);
          if (devices.length === 0) {
            throw new Error(
              "Nenhum dispositivo Spotify encontrado. Abra o app no aparelho desejado primeiro.",
            );
          }

          const chosen = args.deviceName
            ? findMatchingDevice(devices, args.deviceName)
            : devices[0];

          if (!chosen?.id) {
            throw new Error(
              `Não encontrei "${args.deviceName}" com o Spotify aberto. Dispositivos disponíveis: ${devices.map((d) => d.name).join(", ")}.`,
            );
          }

          const res = await fetchImpl(`${SPOTIFY_API_BASE}/me/player`, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ device_ids: [chosen.id], play: true }),
            signal: ctx.signal,
          });
          await assertSpotifyOk(res, "transfer_device");
          return JSON.stringify({
            ok: true,
            transferredTo: chosen.name,
            deviceType: chosen.type,
          });
        }
      }
    },
  };

  const playSearchTool: ToolDefinition<z.infer<typeof PlaySearchArgsSchema>> = {
    name: "spotify_play_search",
    description:
      "Busca e toca no Spotify uma música, artista, álbum ou playlist (priorizando as playlists pessoais do Didi). Use queue=true para colocar na fila. IMPORTANTE: se o usuário disser 'toca X na Kiki', 'toca X aqui' ou 'toca X no celular', coloque apenas 'X' em query e passe o aparelho em deviceName ('Kiki', 'celular', 'PC').",
    activity: "controlling_music",
    jsonSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Apenas o nome da música, artista, álbum ou playlist (ex.: 'Linkin Park', 'treino', 'Bohemian Rhapsody'), SEM o nome do dispositivo.",
        },
        type: {
          type: "string",
          description: "Tipo de busca: track (padrão), artist, album ou playlist.",
          enum: ["track", "artist", "album", "playlist"],
        },
        queue: {
          type: "boolean",
          description:
            "Se true, adiciona a música à fila de reprodução sem cortar a música atual.",
        },
        deviceName: {
          type: "string",
          description:
            "Dispositivo específico opcional pedido pelo usuário ('Kiki', 'celular', 'PC', 'TV'). Considere 'PC', 'computador', 'notebook' e 'laptop' como o mesmo aparelho (passe 'PC'). Se ele disser 'na Kiki', 'aqui', 'na mesa' ou 'em você', passe 'Kiki'. Omita apenas se ele não especificou onde tocar.",
        },
      },
      required: ["query"],
    },
    argsSchema: PlaySearchArgsSchema,

    async execute(args, ctx) {
      const token = await auth.getAccessToken(ctx.signal);
      const headers = { Authorization: `Bearer ${token}` };

      // 1. Se o usuário pediu playlist (ou não for queue), verifica primeiro as playlists pessoais dele
      if (args.type === "playlist" && !args.queue) {
        const myPlaylists = await fetchUserPlaylists(token, fetchImpl, ctx.signal);
        const queryNorm = normalizeText(args.query);
        const personalMatch = myPlaylists.find((p) =>
          normalizeText(p.name).includes(queryNorm),
        );

        if (personalMatch) {
          const { deviceName } = await executePlayerCommandWithDeviceFallback({
            token,
            url: `${SPOTIFY_API_BASE}/me/player/play`,
            method: "PUT",
            body: { context_uri: personalMatch.uri },
            deviceName: args.deviceName,
            fetchImpl,
            signal: ctx.signal,
            action: "play_personal_playlist",
          });
          return JSON.stringify({
            ok: true,
            source: "personal_playlist",
            name: personalMatch.name,
            ...(deviceName ? { device: deviceName } : {}),
          });
        }
      }

      // 2. Busca no catálogo geral do Spotify (fila sempre busca 'track')
      const searchType = args.queue ? "track" : args.type;
      const params = new URLSearchParams({
        q: args.query,
        type: searchType,
        limit: "1",
        market: "BR",
      });

      const searchRes = await fetchImpl(
        `${SPOTIFY_API_BASE}/search?${params.toString()}`,
        { headers, signal: ctx.signal },
      );
      await assertSpotifyOk(searchRes, "search");
      const searchData = (await searchRes.json()) as {
        tracks?: { items?: SpotifyTrack[] };
        artists?: { items?: Array<{ uri: string; name: string }> };
        albums?: { items?: Array<{ uri: string; name: string }> };
        playlists?: { items?: Array<SpotifyPlaylist | null> };
      };

      if (args.queue) {
        const track = searchData.tracks?.items?.[0];
        if (!track) {
          throw new Error(`Não encontrei a música "${args.query}" no Spotify.`);
        }
        const { deviceName } = await executePlayerCommandWithDeviceFallback({
          token,
          url: `${SPOTIFY_API_BASE}/me/player/queue?uri=${encodeURIComponent(track.uri)}`,
          method: "POST",
          deviceName: args.deviceName,
          fetchImpl,
          signal: ctx.signal,
          action: "queue",
        });
        return JSON.stringify({
          ok: true,
          queued: true,
          track: track.name,
          artists: track.artists?.map((a) => a.name).join(", "),
          ...(deviceName ? { device: deviceName } : {}),
        });
      }

      let playBody: Record<string, unknown> | null = null;
      let label = "";

      if (searchType === "track") {
        const track = searchData.tracks?.items?.[0];
        if (track) {
          playBody = { uris: [track.uri] };
          label = `${track.name} — ${track.artists?.map((a) => a.name).join(", ") ?? ""}`;
        }
      } else if (searchType === "artist") {
        const artist = searchData.artists?.items?.[0];
        if (artist) {
          playBody = { context_uri: artist.uri };
          label = artist.name;
        }
      } else if (searchType === "album") {
        const album = searchData.albums?.items?.[0];
        if (album) {
          playBody = { context_uri: album.uri };
          label = album.name;
        }
      } else if (searchType === "playlist") {
        const pl = searchData.playlists?.items?.find((p) => p !== null);
        if (pl) {
          playBody = { context_uri: pl.uri };
          label = pl.name;
        }
      }

      if (!playBody) {
        throw new Error(`Não encontrei "${args.query}" no Spotify.`);
      }

      const { deviceName } = await executePlayerCommandWithDeviceFallback({
        token,
        url: `${SPOTIFY_API_BASE}/me/player/play`,
        method: "PUT",
        body: playBody,
        deviceName: args.deviceName,
        fetchImpl,
        signal: ctx.signal,
        action: "play_search",
      });

      return JSON.stringify({
        ok: true,
        playing: label,
        type: searchType,
        ...(deviceName ? { device: deviceName } : {}),
      });
    },
  };

  const addToPlaylistTool: ToolDefinition<
    z.infer<typeof AddToPlaylistArgsSchema>
  > = {
    name: "spotify_add_to_playlist",
    description:
      "Adiciona a música que está tocando agora no Spotify dentro de uma das playlists pessoais do Didi.",
    activity: "controlling_music",
    jsonSchema: {
      type: "object",
      properties: {
        playlistName: {
          type: "string",
          description: "Nome da playlist do usuário (ex.: 'treino', 'foco').",
        },
      },
      required: ["playlistName"],
    },
    argsSchema: AddToPlaylistArgsSchema,

    async execute(args, ctx) {
      const token = await auth.getAccessToken(ctx.signal);
      const headers = { Authorization: `Bearer ${token}` };

      const [curRes, playlists] = await Promise.all([
        fetchImpl(`${SPOTIFY_API_BASE}/me/player/currently-playing`, {
          headers,
          signal: ctx.signal,
        }),
        fetchUserPlaylists(token, fetchImpl, ctx.signal),
      ]);

      if (curRes.status === 204) {
        throw new Error("Não há nenhuma música tocando agora para salvar.");
      }
      await assertSpotifyOk(curRes, "currently_playing");
      const cur = (await curRes.json()) as { item?: SpotifyTrack | null };
      if (!cur.item?.uri) {
        throw new Error("Não consegui identificar a música atual.");
      }

      const queryNorm = normalizeText(args.playlistName);
      const myUserId = auth.getStatus().userId;
      // Prioriza playlists que o próprio Didi pode editar (dono ou colaborativa)
      const matchingPlaylists = playlists.filter((p) =>
        normalizeText(p.name).includes(queryNorm),
      );
      const target =
        (myUserId
          ? matchingPlaylists.find(
              (p) => p.owner?.id === myUserId || p.collaborative === true,
            )
          : undefined) ?? matchingPlaylists[0];
      if (!target) {
        throw new Error(
          `Não encontrei nenhuma playlist sua com o nome "${args.playlistName}".`,
        );
      }

      const addRes = await fetchImpl(
        `${SPOTIFY_API_BASE}/playlists/${encodeURIComponent(target.id)}/items`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ uris: [cur.item.uri] }),
          signal: ctx.signal,
        },
      );
      await assertSpotifyOk(addRes, "add_to_playlist");

      return JSON.stringify({
        ok: true,
        track: cur.item.name,
        playlist: target.name,
      });
    },
  };

  return [nowPlayingTool, controlTool, playSearchTool, addToPlaylistTool] as const;
}
