import type { PreferenceStore, SessionPreferences } from "../session/preferences.js";
import type {
  GoogleTokenMap,
  GoogleTokenStore,
} from "../integrations/googleAuth.js";
import {
  SAFE_GIF_NAME,
  buildMochiCatalog,
  type MochiGifCatalog,
  type MochiGifStore,
} from "../integrations/mochiGifs.js";
import type { LightStateStore } from "../integrations/phoneLight.js";
import type {
  SmartDevice,
  VirtualHomeStore,
} from "../integrations/smartHome.js";
import type {
  StoredSpotifyToken,
  SpotifyTokenStore,
} from "../integrations/spotifyAuth.js";
import {
  parseReminders,
  type Reminder,
  type ReminderStore,
} from "../session/reminders.js";
import type { NoteStore, StoredNote } from "../tools/memoryTools.js";
import type {
  TtsUsageRecord,
  TtsUsageStore,
} from "../voice/googleCloudTtsProvider.js";

// ============================================================================
// Adaptadores de Persistência SQLite para Cloudflare Durable Object (KikiBrainDO)
// Como `ctx.storage.sql.exec()` é síncrono, pluga 1:1 em todas as interfaces existentes!
// ============================================================================

/** Subconjunto mínimo de SqlStorage do Cloudflare Durable Object (testável com mock). */
export interface SqliteExecutor {
  exec(
    query: string,
    ...bindings: unknown[]
  ): { toArray(): Array<Record<string, unknown>> };
}

/** Inicializa o schema SQLite idempotente dentro de `KikiBrainDO`. */
export function initKikiSqliteSchema(sql: SqliteExecutor): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS kv_store (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);
  sql.exec(`
    CREATE TABLE IF NOT EXISTS mochi_gifs (
      filename TEXT PRIMARY KEY,
      data BLOB NOT NULL
    )
  `);
}

/** Helper síncrono para leitura e escrita JSON na tabela `kv_store`. */
export class SqliteKvStore {
  constructor(private readonly sql: SqliteExecutor) {}

  public getJson<T>(key: string): T | null {
    const rows = this.sql
      .exec("SELECT value FROM kv_store WHERE key = ?", key)
      .toArray();
    const raw = rows[0]?.value;
    if (typeof raw !== "string") return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  public has(key: string): boolean {
    return this.getJson<unknown>(key) !== null;
  }

  public setJson(key: string, value: unknown): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)",
      key,
      JSON.stringify(value),
    );
  }
}

export class SqliteGoogleTokenStore implements GoogleTokenStore {
  constructor(private readonly kv: SqliteKvStore) {}
  public load(): GoogleTokenMap {
    return this.kv.getJson<GoogleTokenMap>("google_tokens") ?? {};
  }
  public save(tokens: GoogleTokenMap): void {
    this.kv.setJson("google_tokens", tokens);
  }
}

export class SqliteSpotifyTokenStore implements SpotifyTokenStore {
  constructor(private readonly kv: SqliteKvStore) {}
  public load(): StoredSpotifyToken | null {
    const data = this.kv.getJson<StoredSpotifyToken>("spotify_tokens");
    return data && typeof data.accessToken === "string" ? data : null;
  }
  public save(token: StoredSpotifyToken): void {
    this.kv.setJson("spotify_tokens", token);
  }
}

export class SqliteNoteStore implements NoteStore {
  constructor(private readonly kv: SqliteKvStore) {}
  public load(): StoredNote[] {
    const data = this.kv.getJson<StoredNote[]>("notes");
    return Array.isArray(data) ? data : [];
  }
  public save(notes: StoredNote[]): void {
    this.kv.setJson("notes", notes);
  }
}

export class SqliteReminderStore implements ReminderStore {
  constructor(private readonly kv: SqliteKvStore) {}
  public load(): Reminder[] {
    return parseReminders(this.kv.getJson<unknown>("reminders"));
  }
  public save(reminders: Reminder[]): void {
    this.kv.setJson("reminders", reminders);
  }
}

export class SqliteTtsUsageStore implements TtsUsageStore {
  constructor(private readonly kv: SqliteKvStore) {}
  public load(): TtsUsageRecord | null {
    const data = this.kv.getJson<TtsUsageRecord>("tts_usage");
    if (
      data &&
      typeof data.monthKey === "string" &&
      typeof data.charsUsed === "number" &&
      Number.isFinite(data.charsUsed)
    ) {
      return data;
    }
    return null;
  }
  public save(record: TtsUsageRecord): void {
    this.kv.setJson("tts_usage", record);
  }
}

export class SqlitePreferenceStore implements PreferenceStore {
  constructor(private readonly kv: SqliteKvStore) {}
  public load(): SessionPreferences {
    return this.kv.getJson<SessionPreferences>("preferences") ?? {};
  }
  public save(preferences: SessionPreferences): void {
    this.kv.setJson("preferences", preferences);
  }
}

export class SqliteLightStateStore implements LightStateStore {
  constructor(private readonly kv: SqliteKvStore) {}
  public load(): boolean | null {
    const isOn = this.kv.getJson<unknown>("phone_light");
    return typeof isOn === "boolean" ? isOn : null;
  }
  public save(isOn: boolean): void {
    this.kv.setJson("phone_light", isOn);
  }
}

export class SqliteVirtualHomeStore implements VirtualHomeStore {
  constructor(private readonly kv: SqliteKvStore) {}
  public load(): SmartDevice[] | null {
    const data = this.kv.getJson<SmartDevice[]>("virtual_home");
    return Array.isArray(data) ? data : null;
  }
  public save(devices: SmartDevice[]): void {
    this.kv.setJson("virtual_home", devices);
  }
}

/**
 * Armazena os GIFs privados do Mochi como BLOBs no SQLite privado do Durable Object
 * (~2 MB total para 33 GIFs, 100% grátis no Workers Free Plan e nunca versionado no Git!).
 */
export class SqliteMochiGifStore implements MochiGifStore {
  constructor(private readonly sql: SqliteExecutor) {}

  public getCatalog(): MochiGifCatalog {
    const rows = this.sql
      .exec("SELECT filename FROM mochi_gifs ORDER BY filename ASC")
      .toArray();
    const names = rows
      .map((r) => r.filename)
      .filter((f): f is string => typeof f === "string");
    return buildMochiCatalog(names);
  }

  public readGif(filename: string): Uint8Array | null {
    if (!SAFE_GIF_NAME.test(filename)) return null;
    const rows = this.sql
      .exec("SELECT data FROM mochi_gifs WHERE filename = ?", filename)
      .toArray();
    const blob = rows[0]?.data;
    if (!blob) return null;
    if (blob instanceof Uint8Array) return blob;
    if (blob instanceof ArrayBuffer) return new Uint8Array(blob);
    return null;
  }

  public putGif(filename: string, data: Uint8Array): boolean {
    if (!SAFE_GIF_NAME.test(filename)) return false;
    this.sql.exec(
      "INSERT OR REPLACE INTO mochi_gifs (filename, data) VALUES (?, ?)",
      filename,
      data,
    );
    return true;
  }

  public deleteGif(filename: string): boolean {
    if (!SAFE_GIF_NAME.test(filename)) return false;
    this.sql.exec("DELETE FROM mochi_gifs WHERE filename = ?", filename);
    return true;
  }

  public clearGifs(): void {
    this.sql.exec("DELETE FROM mochi_gifs");
  }
}
