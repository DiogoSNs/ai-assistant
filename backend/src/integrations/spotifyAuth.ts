import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// ============================================================================
// Gerenciador OAuth 2.0 do Spotify Web API (Controle Completo — Premium)
// ============================================================================

/**
 * Escopos necessários para todos os comandos da Kiki no Spotify:
 * - `streaming`, `user-read-email`, `user-read-private`: exigidos pelo Web Playback SDK ("Kiki (Mesa)");
 * - leitura e controle do player/dispositivos;
 * - leitura de playlists pessoais e adição de músicas em playlists;
 * - salvar (curtir) faixas nos favoritos.
 */
export const SPOTIFY_OAUTH_SCOPES = [
  "streaming",
  "user-read-email",
  "user-read-private",
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "user-library-modify",
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-public",
  "playlist-modify-private",
];

export interface StoredSpotifyToken {
  displayName?: string;
  userId?: string;
  accessToken: string;
  refreshToken: string;
  /** Timestamp (ms) de expiração do accessToken. */
  expiresAt: number;
  scopes: string[];
}

/** Interface abstrata (arquivo local hoje -> Cloudflare KV na Etapa 6). */
export interface SpotifyTokenStore {
  load(): StoredSpotifyToken | null;
  save(token: StoredSpotifyToken): void;
}

/** Armazenamento local em arquivo JSON protegido pelo .gitignore. */
export class FileSpotifyTokenStore implements SpotifyTokenStore {
  private readonly filePath: string;

  constructor(
    filePath: string = resolve(process.cwd(), "data", "spotify-tokens.json"),
  ) {
    this.filePath = filePath;
  }

  public load(): StoredSpotifyToken | null {
    try {
      const raw = readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as StoredSpotifyToken;
      return parsed && typeof parsed.accessToken === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  public save(token: StoredSpotifyToken): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(token, null, 2), "utf-8");
  }
}

export interface SpotifyAuthManagerOptions {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  store?: SpotifyTokenStore;
  fetchImpl?: typeof fetch;
}

const SPOTIFY_AUTH_URL = "https://accounts.spotify.com/authorize";
const SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";
const SPOTIFY_ME_URL = "https://api.spotify.com/v1/me";

/**
 * Gerencia autenticação OAuth 2.0 e renovação automática de tokens do Spotify
 * usando `fetch` puro (compatível com Node.js e Cloudflare Workers).
 */
export class SpotifyAuthManager {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly store: SpotifyTokenStore;
  private readonly fetchImpl: typeof fetch;
  private readonly pendingStates = new Map<string, number>();
  /** Evita múltiplos refresh_token simultâneos que poderiam rotacionar e invalidar um ao outro. */
  private inFlightRefresh: Promise<string> | null = null;

  constructor(options: SpotifyAuthManagerOptions) {
    this.clientId = options.clientId?.trim() ?? "";
    this.clientSecret = options.clientSecret?.trim() ?? "";
    // Política do Spotify: usar 127.0.0.1 em vez de localhost em ambiente local
    this.redirectUri =
      options.redirectUri?.trim() ||
      "http://127.0.0.1:3001/auth/spotify/callback";
    this.store = options.store ?? new FileSpotifyTokenStore();
    this.fetchImpl =
      options.fetchImpl ?? ((...args) => fetch(...args));
  }

  public isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  public getStatus(): {
    configured: boolean;
    connected: boolean;
    hasStreamingScope: boolean;
    displayName?: string;
    userId?: string;
    redirectUri: string;
  } {
    const token = this.store.load();
    return {
      configured: this.isConfigured(),
      connected: Boolean(token?.refreshToken),
      hasStreamingScope: Boolean(token?.scopes?.includes("streaming")),
      displayName: token?.displayName,
      userId: token?.userId,
      redirectUri: this.redirectUri,
    };
  }

  private getBasicAuthHeader(): string {
    const encoded = Buffer.from(
      `${this.clientId}:${this.clientSecret}`,
    ).toString("base64");
    return `Basic ${encoded}`;
  }

  public createAuthorizationUrl(): string {
    if (!this.isConfigured()) {
      throw new Error(
        "Spotify OAuth não configurado (preencha SPOTIFY_CLIENT_ID e SPOTIFY_CLIENT_SECRET no .env).",
      );
    }

    const state = randomBytes(16).toString("hex");
    this.pendingStates.set(state, Date.now());

    for (const [key, createdAt] of this.pendingStates.entries()) {
      if (Date.now() - createdAt > 15 * 60_000) {
        this.pendingStates.delete(key);
      }
    }

    const params = new URLSearchParams({
      client_id: this.clientId,
      response_type: "code",
      redirect_uri: this.redirectUri,
      scope: SPOTIFY_OAUTH_SCOPES.join(" "),
      state,
      show_dialog: "true",
    });

    return `${SPOTIFY_AUTH_URL}?${params.toString()}`;
  }

  public async handleCallback(
    code: string,
    state: string,
  ): Promise<{ displayName?: string; userId?: string }> {
    if (!this.pendingStates.has(state)) {
      throw new Error(
        "Estado OAuth do Spotify inválido ou expirado. Tente conectar novamente.",
      );
    }
    this.pendingStates.delete(state);

    const tokenRes = await this.fetchImpl(SPOTIFY_TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: this.getBasicAuthHeader(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: this.redirectUri,
      }),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text().catch(() => "");
      throw new Error(
        `Spotify OAuth falhou (HTTP ${tokenRes.status}): ${errText.slice(0, 180)}`,
      );
    }

    const data = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope?: string;
    };

    const prev = this.store.load();
    const refreshToken = data.refresh_token ?? prev?.refreshToken ?? "";
    if (!refreshToken) {
      throw new Error("Spotify não retornou refresh_token.");
    }

    let displayName: string | undefined;
    let userId: string | undefined;
    try {
      const meRes = await this.fetchImpl(SPOTIFY_ME_URL, {
        headers: { Authorization: `Bearer ${data.access_token}` },
      });
      if (meRes.ok) {
        const me = (await meRes.json()) as {
          id?: string;
          display_name?: string;
        };
        userId = me.id;
        displayName = me.display_name ?? me.id;
      }
    } catch {
      // Opcional
    }

    this.store.save({
      displayName,
      userId,
      accessToken: data.access_token,
      refreshToken,
      expiresAt: Date.now() + data.expires_in * 1000,
      scopes: data.scope ? data.scope.split(" ") : SPOTIFY_OAUTH_SCOPES,
    });

    return { displayName, userId };
  }

  /** Retorna um `access_token` válido, renovando automaticamente se próximo de expirar. */
  public async getAccessToken(signal?: AbortSignal): Promise<string> {
    const token = this.store.load();
    if (!token) {
      throw new Error(
        "Spotify ainda não conectado. Acesse /voice e clique em 'Conectar Spotify'.",
      );
    }

    if (token.expiresAt - Date.now() > 60_000) {
      return token.accessToken;
    }

    if (!this.isConfigured()) {
      throw new Error("Spotify OAuth não configurado para renovar o token.");
    }

    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }

    this.inFlightRefresh = (async () => {
      const refreshRes = await this.fetchImpl(SPOTIFY_TOKEN_URL, {
        method: "POST",
        headers: {
          Authorization: this.getBasicAuthHeader(),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: token.refreshToken,
        }),
        signal,
      });

      if (!refreshRes.ok) {
        const errText = await refreshRes.text().catch(() => "");
        throw new Error(
          `Falha ao renovar token do Spotify (HTTP ${refreshRes.status}): ${errText.slice(0, 150)}`,
        );
      }

      const refreshed = (await refreshRes.json()) as {
        access_token: string;
        refresh_token?: string;
        expires_in: number;
      };

      token.accessToken = refreshed.access_token;
      if (refreshed.refresh_token) {
        token.refreshToken = refreshed.refresh_token;
      }
      token.expiresAt = Date.now() + refreshed.expires_in * 1000;
      this.store.save(token);

      return token.accessToken;
    })().finally(() => {
      this.inFlightRefresh = null;
    });

    return this.inFlightRefresh;
  }
}
