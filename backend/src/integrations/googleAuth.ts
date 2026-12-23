import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// ============================================================================
// Gerenciador OAuth 2.0 Multi-Contas do Google (Agenda, Gmail R/O e Tasks)
// ============================================================================

/**
 * Escopos mínimos necessários (princípio do menor privilégio):
 * - Calendar: ler e criar eventos
 * - Gmail: SOMENTE LEITURA (impossível enviar ou apagar e-mails)
 * - Tasks: ler e criar tarefas
 * - Userinfo email: identificar qual conta foi vinculada
 */
export const GOOGLE_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/tasks",
  "https://www.googleapis.com/auth/userinfo.email",
];

export interface StoredGoogleToken {
  account: string;
  email?: string;
  accessToken: string;
  refreshToken: string;
  /** Timestamp (ms) de expiração do accessToken. */
  expiresAt: number;
  scopes: string[];
}

export type GoogleTokenMap = Record<string, StoredGoogleToken>;

/** Interface abstrata de armazenamento (arquivo local hoje -> Cloudflare KV na Etapa 6). */
export interface GoogleTokenStore {
  load(): GoogleTokenMap;
  save(tokens: GoogleTokenMap): void;
}

/** Implementação em arquivo JSON local (protegido pelo .gitignore). */
export class FileGoogleTokenStore implements GoogleTokenStore {
  private readonly filePath: string;

  constructor(
    filePath: string = resolve(process.cwd(), "data", "google-tokens.json"),
  ) {
    this.filePath = filePath;
  }

  public load(): GoogleTokenMap {
    try {
      const raw = readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as GoogleTokenMap;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  public save(tokens: GoogleTokenMap): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(tokens, null, 2), "utf-8");
  }
}

export interface GoogleAuthManagerOptions {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  store?: GoogleTokenStore;
  fetchImpl?: typeof fetch;
}

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";

/** Normaliza rótulos de conta (ex.: "Faculdade" -> "faculdade", "utfpr" -> "faculdade"). */
export function normalizeAccountLabel(label?: string): string {
  const clean = (label ?? "pessoal").trim().toLowerCase();
  if (clean === "utfpr" || clean === "universidade" || clean === "academico") {
    return "faculdade";
  }
  return clean || "pessoal";
}

/**
 * Gerencia autenticação OAuth 2.0 e renovação automática de tokens para
 * múltiplas contas Google (ex.: "pessoal" e "faculdade") via `fetch` puro.
 */
export class GoogleAuthManager {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly store: GoogleTokenStore;
  private readonly fetchImpl: typeof fetch;
  /** Mapa temporário de `state` anti-CSRF -> rótulo da conta sendo conectada. */
  private readonly pendingStates = new Map<
    string,
    { account: string; createdAt: number }
  >();
  /** Evita múltiplos refresh_token simultâneos para a mesma conta (ex.: Agenda + Gmail em paralelo). */
  private readonly inFlightRefreshes = new Map<
    string,
    Promise<{ account: string; email?: string; accessToken: string }>
  >();

  constructor(options: GoogleAuthManagerOptions) {
    this.clientId = options.clientId?.trim() ?? "";
    this.clientSecret = options.clientSecret?.trim() ?? "";
    this.redirectUri =
      options.redirectUri?.trim() ||
      "http://localhost:3001/auth/google/callback";
    this.store = options.store ?? new FileGoogleTokenStore();
    this.fetchImpl =
      options.fetchImpl ?? ((...args) => fetch(...args));
  }

  /** Indica se Client ID e Client Secret foram configurados no .env. */
  public isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  /** Lista as contas atualmente conectadas (sem expor tokens sensíveis). */
  public listConnectedAccounts(): Array<{ account: string; email?: string }> {
    const map = this.store.load();
    return Object.values(map).map((item) => ({
      account: item.account,
      email: item.email,
    }));
  }

  /** Gera a URL oficial de consentimento do Google para conectar uma conta. */
  public createAuthorizationUrl(accountLabel: string = "pessoal"): string {
    if (!this.isConfigured()) {
      throw new Error(
        "Google OAuth não configurado (preencha GOOGLE_OAUTH_CLIENT_ID e GOOGLE_OAUTH_CLIENT_SECRET no .env).",
      );
    }

    const account = normalizeAccountLabel(accountLabel);
    const state = randomBytes(16).toString("hex");
    this.pendingStates.set(state, { account, createdAt: Date.now() });

    // Limpa states antigos (> 15 min)
    for (const [key, val] of this.pendingStates.entries()) {
      if (Date.now() - val.createdAt > 15 * 60_000) {
        this.pendingStates.delete(key);
      }
    }

    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: "code",
      scope: GOOGLE_OAUTH_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      state,
    });

    return `${GOOGLE_AUTH_URL}?${params.toString()}`;
  }

  /** Troca o código OAuth retornado pelo Google pelos tokens e salva no store. */
  public async handleCallback(
    code: string,
    state: string,
  ): Promise<{ account: string; email?: string }> {
    const pending = this.pendingStates.get(state);
    if (!pending) {
      throw new Error(
        "Estado OAuth inválido ou expirado. Tente iniciar o login novamente.",
      );
    }
    this.pendingStates.delete(state);

    const tokenRes = await this.fetchImpl(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: this.redirectUri,
        grant_type: "authorization_code",
      }),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text().catch(() => "");
      throw new Error(
        `Falha ao trocar código OAuth (HTTP ${tokenRes.status}): ${errText.slice(0, 180)}`,
      );
    }

    const tokenData = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope?: string;
    };

    const existing = this.store.load();
    const prev = existing[pending.account];
    const refreshToken = tokenData.refresh_token ?? prev?.refreshToken ?? "";
    if (!refreshToken) {
      throw new Error(
        "Google não retornou refresh_token. Remova o acesso do app em myaccount.google.com/permissions e tente novamente.",
      );
    }

    // Busca o endereço de e-mail para exibição amigável
    let email: string | undefined;
    try {
      const userRes = await this.fetchImpl(GOOGLE_USERINFO_URL, {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      if (userRes.ok) {
        const userJson = (await userRes.json()) as { email?: string };
        email = userJson.email;
      }
    } catch {
      // Opcional
    }

    existing[pending.account] = {
      account: pending.account,
      email,
      accessToken: tokenData.access_token,
      refreshToken,
      expiresAt: Date.now() + tokenData.expires_in * 1000,
      scopes: tokenData.scope
        ? tokenData.scope.split(" ")
        : GOOGLE_OAUTH_SCOPES,
    };
    this.store.save(existing);

    return { account: pending.account, email };
  }

  /**
   * Retorna um `access_token` válido para a conta pedida, renovando
   * automaticamente via `refresh_token` se estiver próximo de expirar.
   */
  public async getAccessToken(
    accountLabel?: string,
    signal?: AbortSignal,
  ): Promise<{ account: string; email?: string; accessToken: string }> {
    const map = this.store.load();
    const desired = normalizeAccountLabel(accountLabel);

    const record =
      map[desired] ??
      (!accountLabel ? Object.values(map)[0] : undefined);

    if (!record) {
      const connected = Object.keys(map);
      const hint =
        connected.length > 0
          ? `Contas conectadas: ${connected.join(", ")}.`
          : "Nenhuma conta Google conectada ainda (acesse /voice e clique em Conectar Conta Google).";
      throw new Error(`Conta Google "${desired}" não conectada. ${hint}`);
    }

    // Reaproveita token se ainda tiver mais de 60s de validade
    if (record.expiresAt - Date.now() > 60_000) {
      return {
        account: record.account,
        email: record.email,
        accessToken: record.accessToken,
      };
    }

    if (!this.isConfigured()) {
      throw new Error("Google OAuth não configurado para renovar o token.");
    }

    const existingRefresh = this.inFlightRefreshes.get(record.account);
    if (existingRefresh) {
      return existingRefresh;
    }

    const refreshPromise = (async () => {
      const refreshRes = await this.fetchImpl(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          refresh_token: record.refreshToken,
          grant_type: "refresh_token",
        }),
        signal,
      });

      if (!refreshRes.ok) {
        const errText = await refreshRes.text().catch(() => "");
        throw new Error(
          `Falha ao renovar token da conta "${record.account}" (HTTP ${refreshRes.status}): ${errText.slice(0, 150)}`,
        );
      }

      const refreshed = (await refreshRes.json()) as {
        access_token: string;
        expires_in: number;
      };

      const latestMap = this.store.load();
      const target = latestMap[record.account] ?? record;
      target.accessToken = refreshed.access_token;
      target.expiresAt = Date.now() + refreshed.expires_in * 1000;
      latestMap[record.account] = target;
      this.store.save(latestMap);

      return {
        account: target.account,
        email: target.email,
        accessToken: target.accessToken,
      };
    })().finally(() => {
      this.inFlightRefreshes.delete(record.account);
    });

    this.inFlightRefreshes.set(record.account, refreshPromise);
    return refreshPromise;
  }
}
