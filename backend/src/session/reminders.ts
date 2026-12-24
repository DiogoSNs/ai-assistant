import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";

// ============================================================================
// Lembretes persistentes ("me lembra em 2 horas")
// Ficam fora da sessão para sobreviver a quedas de Wi-Fi e reinícios do servidor.
// ============================================================================

const ReminderSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** Momento do aviso em epoch ms. */
  dueAt: z.number().finite(),
  /** Aparelho que pediu o lembrete (tem preferência na hora de avisar). */
  deviceId: z.string().optional(),
});
export type Reminder = z.infer<typeof ReminderSchema>;

export interface ReminderStore {
  load(): Reminder[];
  save(reminders: Reminder[]): void;
}

/** Descarta itens corrompidos sem perder os válidos. */
export function parseReminders(raw: unknown): Reminder[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = ReminderSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Persistência local em `backend/data/reminders.json` (protegido no .gitignore). */
export class FileReminderStore implements ReminderStore {
  constructor(
    private readonly filePath: string = resolve(
      process.cwd(),
      "data",
      "reminders.json",
    ),
  ) {}

  public load(): Reminder[] {
    try {
      return parseReminders(JSON.parse(readFileSync(this.filePath, "utf-8")));
    } catch {
      return [];
    }
  }

  public save(reminders: Reminder[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(reminders, null, 2), "utf-8");
  }
}

export interface ReminderSubscriber {
  deviceId?: string;
  /** Recebe os lembretes vencidos; `late` indica que ninguém estava conectado na hora. */
  deliver(labels: string[], late: boolean): void;
}

/** Agenda o próximo despertar (`null` = nada pendente). Node usa timer; a nuvem usa alarme. */
export type ReminderWakeup = (dueAt: number | null) => void;

/** Acima deste atraso o aviso reconhece que chegou tarde. */
const LATE_THRESHOLD_MS = 15_000;
/** Os aparelhos mandam um sinal a cada 30 s: calado por mais que isso, avisa os outros. */
const UNANSWERED_AFTER_MS = 90_000;

export class ReminderService {
  private reminders: Reminder[];
  private readonly subscribers = new Set<ReminderSubscriber>();
  /** Entregues, à espera de o aparelho dar sinal de vida. */
  private readonly sent = new Map<string, { targets: Set<ReminderSubscriber>; at: number }>();
  private readonly setWakeup: ReminderWakeup;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: ReminderStore,
    setWakeup?: ReminderWakeup,
  ) {
    this.reminders = store.load();
    this.setWakeup = setWakeup ?? ((dueAt) => this.armLocalTimer(dueAt));
    this.rearm();
  }

  public schedule(delayMs: number, label: string, deviceId?: string): void {
    this.reminders.push({
      id: randomUUID(),
      label,
      dueAt: Date.now() + delayMs,
      ...(deviceId ? { deviceId } : {}),
    });
    this.store.save(this.reminders);
    this.rearm();
  }

  /** O que ainda não tocou, do mais próximo ao mais distante. */
  public list(): Reminder[] {
    const now = Date.now();
    return this.reminders.filter((r) => r.dueAt > now).sort((a, b) => a.dueAt - b.dueAt);
  }

  public cancel(id: string): void {
    this.reminders = this.reminders.filter((r) => r.id !== id);
    this.store.save(this.reminders);
    this.rearm();
  }

  /** Conecta um aparelho e já entrega o que venceu enquanto ninguém ouvia. */
  public subscribe(subscriber: ReminderSubscriber): () => void {
    // O aparelho voltou: o que foi para a conexão antiga e não teve resposta se perdeu
    for (const old of [...this.subscribers]) {
      if (old.deviceId !== undefined && old.deviceId === subscriber.deviceId) this.forget(old);
    }
    this.subscribers.add(subscriber);
    this.flushDue();
    return () => {
      const lostSomething = this.forget(subscriber);
      this.subscribers.delete(subscriber);
      if (lostSomething) this.flushDue();
    };
  }

  /**
   * O aparelho deu sinal de vida. O Wi-Fi pode cair sem a conexão perceber, então só depois
   * disso o lembrete enviado a ele é apagado.
   */
  public confirm(subscriber: ReminderSubscriber): void {
    if (this.sent.size === 0) return;
    const now = Date.now();
    const received = new Set<string>();
    const unanswered: Reminder[] = [];
    for (const [id, delivery] of this.sent) {
      if (delivery.targets.has(subscriber)) {
        received.add(id);
        this.sent.delete(id);
      } else if (now - delivery.at > UNANSWERED_AFTER_MS) {
        const reminder = this.reminders.find((r) => r.id === id);
        if (!reminder) continue;
        delivery.targets.add(subscriber);
        unanswered.push(reminder);
      }
    }
    if (received.size > 0) {
      this.reminders = this.reminders.filter((r) => !received.has(r.id));
      this.store.save(this.reminders);
    }
    if (unanswered.length > 0) subscriber.deliver(unanswered.map((r) => r.label), true);
  }

  /** O aviso foi atropelado por outra fala antes de tocar: avisa de novo. */
  public redeliver(subscriber: ReminderSubscriber): void {
    if (this.forget(subscriber)) this.flushDue();
  }

  /** Esquece as entregas sem resposta deste aparelho. Verdadeiro se algum lembrete voltou à fila. */
  private forget(subscriber: ReminderSubscriber): boolean {
    let requeued = false;
    for (const [id, { targets }] of this.sent) {
      if (!targets.delete(subscriber) || targets.size > 0) continue;
      this.sent.delete(id);
      requeued = true;
    }
    return requeued;
  }

  /** Entrega os lembretes vencidos. Sem ninguém conectado, eles continuam guardados. */
  public flushDue(): void {
    const now = Date.now();
    const due = this.reminders.filter((r) => r.dueAt <= now && !this.sent.has(r.id));

    if (due.length > 0 && this.subscribers.size > 0) {
      const perSubscriber = new Map<ReminderSubscriber, Reminder[]>();
      for (const reminder of due) {
        const all = [...this.subscribers];
        const owners = all.filter((s) => s.deviceId === reminder.deviceId);
        const targets = new Set(owners.length > 0 ? owners : all);
        this.sent.set(reminder.id, { targets, at: now });
        for (const target of targets) {
          const list = perSubscriber.get(target) ?? [];
          list.push(reminder);
          perSubscriber.set(target, list);
        }
      }
      for (const [target, list] of perSubscriber) {
        target.deliver(
          list.map((r) => r.label),
          list.every((r) => now - r.dueAt > LATE_THRESHOLD_MS),
        );
      }
    }

    this.rearm();
  }

  private rearm(): void {
    const now = Date.now();
    const upcoming = this.reminders
      .map((r) => r.dueAt)
      .filter((dueAt) => dueAt > now);
    this.setWakeup(upcoming.length > 0 ? Math.min(...upcoming) : null);
  }

  private armLocalTimer(dueAt: number | null): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (dueAt === null) return;
    this.timer = setTimeout(
      () => this.flushDue(),
      Math.max(0, dueAt - Date.now()),
    );
  }
}
