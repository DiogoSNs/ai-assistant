import { createHash } from "node:crypto";

// ============================================================================
// Limite de tentativas de PIN (por endereço + teto global)
// ============================================================================

interface AttemptRecord {
  /** Impressões digitais dos palpites errados: repetir o mesmo palpite não conta de novo. */
  seen: string[];
  windowStart: number;
  blockedUntil: number;
}
export type AttemptMap = Record<string, AttemptRecord>;

export interface AttemptStore {
  load(): AttemptMap;
  save(attempts: AttemptMap): void;
}

/** Contrato usado pelas rotas; na nuvem é atendido pelo Durable Object. */
export interface PinGuard {
  /** Segundos até poder tentar de novo (0 = liberado). */
  retryAfter(client: string): number | Promise<number>;
  recordFailure(client: string, guess: string): void | Promise<void>;
  recordSuccess(client: string): void | Promise<void>;
}

/**
 * Logo após uma publicação, o Durable Object pode seguir minutos no código antigo,
 * sem estes métodos. Nesse intervalo, conta as tentativas localmente em vez de derrubar o site.
 */
export function withFallbackGuard(primary: PinGuard, fallback: PinGuard): PinGuard {
  const attempt = async <T>(
    call: (guard: PinGuard) => T | Promise<T>,
  ): Promise<T> => {
    try {
      return await call(primary);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!msg.includes("does not implement the method")) throw error;
      return call(fallback);
    }
  };
  return {
    retryAfter: (client) => attempt((g) => g.retryAfter(client)),
    recordFailure: (client, guess) => attempt((g) => g.recordFailure(client, guess)),
    recordSuccess: (client) => attempt((g) => g.recordSuccess(client)),
  };
}

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES_PER_CLIENT = 5;
/** Barra ataques distribuídos. Aparelhos já autenticados por cookie não são afetados. */
const MAX_FAILURES_GLOBAL = 50;
const GLOBAL_KEY = "*";

export interface PinLimits {
  windowMs: number;
  maxPerClient: number;
}
const LOGIN_LIMITS: PinLimits = { windowMs: WINDOW_MS, maxPerClient: MAX_FAILURES_PER_CLIENT };
/**
 * PIN do modo segurança: quem digita já entrou na Kiki. Errar custa um minuto, para uma
 * visita mexendo no menu não deixar o dono sem o PIN por muito tempo.
 */
export const SAFE_MODE_LIMITS: PinLimits = { windowMs: 60_000, maxPerClient: 10 };

/** Agrupa IPv6 por /64, já que um único aparelho controla o bloco inteiro. */
export function normalizeClientKey(ip: string | null | undefined): string {
  const clean = ip?.trim();
  if (!clean) return "desconhecido";
  if (!clean.includes(":") || clean.includes(".")) return clean;
  return clean.split(":").slice(0, 4).join(":");
}

export class PinRateLimiter implements PinGuard {
  private memory: AttemptMap = {};

  constructor(
    private readonly store?: AttemptStore,
    private readonly limits: PinLimits = LOGIN_LIMITS,
  ) {}

  public retryAfter(client: string): number {
    const now = Date.now();
    const attempts = this.load(now);
    const until = Math.max(
      attempts[client]?.blockedUntil ?? 0,
      attempts[GLOBAL_KEY]?.blockedUntil ?? 0,
    );
    return Math.max(0, Math.ceil((until - now) / 1000));
  }

  public recordFailure(client: string, guess: string): void {
    const now = Date.now();
    const attempts = this.load(now);
    // Já bloqueado: anotar mais palpites só faria o registro crescer durante um ataque
    if (attempts[client]?.blockedUntil || attempts[GLOBAL_KEY]?.blockedUntil) return;
    const print = createHash("sha256").update(guess).digest("hex").slice(0, 16);

    const known = attempts[client]?.seen.includes(print) ?? false;
    if (known) return;
    this.count(attempts, client, print, this.limits.maxPerClient, now);
    this.count(attempts, GLOBAL_KEY, `${client}|${print}`, MAX_FAILURES_GLOBAL, now);
    this.save(attempts);
  }

  public recordSuccess(client: string): void {
    const attempts = this.load(Date.now());
    if (!attempts[client]) return;
    delete attempts[client];
    this.save(attempts);
  }

  private count(
    attempts: AttemptMap,
    key: string,
    print: string,
    max: number,
    now: number,
  ): void {
    const record = (attempts[key] ??= {
      seen: [],
      windowStart: now,
      blockedUntil: 0,
    });
    record.seen.push(print);
    if (record.seen.length >= max) record.blockedUntil = now + this.limits.windowMs;
  }

  /** Carrega já descartando janelas vencidas (mantém o armazenamento pequeno). */
  private load(now: number): AttemptMap {
    const raw = this.store ? this.store.load() : this.memory;
    return Object.fromEntries(
      Object.entries(raw).filter(([, r]) =>
        r.blockedUntil > 0 ? r.blockedUntil > now : now - r.windowStart < this.limits.windowMs,
      ),
    );
  }

  private save(attempts: AttemptMap): void {
    if (this.store) this.store.save(attempts);
    else this.memory = attempts;
  }
}
