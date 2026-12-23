// ============================================================================
// Hierarquia de Confirmação de Segurança (inspirada no OpenUltron)
// ============================================================================

export interface PendingConfirmation {
  description: string;
  expiresAt: number;
  /** Só vira `true` quando o usuário fala de novo depois do pedido. */
  armed: boolean;
  execute: () => Promise<string>;
}

const DEFAULT_CONFIRMATION_TTL_MS = 30_000;

/**
 * Gerencia ações críticas por sessão (ex.: desligar/suspender/bloquear PC ou
 * desligar todos os dispositivos da casa de uma vez).
 *
 * A ação NUNCA executa na primeira chamada: fica retida por até 30 segundos
 * aguardando confirmação verbal explícita do Didi ("sim", "confirmo", "pode fazer").
 * A confirmação só vale em uma fala POSTERIOR ao pedido: a IA não consegue pedir e
 * confirmar sozinha dentro da mesma resposta.
 */
export class ConfirmationManager {
  private pending: PendingConfirmation | null = null;
  private readonly ttlMs: number;

  constructor(ttlMs: number = DEFAULT_CONFIRMATION_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  /** Marca o início de uma nova fala do usuário, liberando a confirmação do pedido anterior. */
  public beginTurn(): void {
    if (this.pending) this.pending.armed = true;
  }

  /** Registra uma ação crítica pendente de aprovação do usuário. */
  public request(
    description: string,
    execute: () => Promise<string>,
  ): {
    confirmationRequired: true;
    description: string;
    expiresInSeconds: number;
    instruction: string;
  } {
    this.pending = {
      description,
      expiresAt: Date.now() + this.ttlMs,
      armed: false,
      execute,
    };
    const seconds = Math.round(this.ttlMs / 1000);
    return {
      confirmationRequired: true,
      description,
      expiresInSeconds: seconds,
      instruction: `AÇÃO SENSÍVEL BLOQUEADA AGUARDANDO CONFIRMAÇÃO: pergunte ao Didi com clareza se ele tem certeza de que deseja "${description}". Só será executada se ele confirmar nos próximos ${seconds} segundos.`,
    };
  }

  /** Indica se existe uma confirmação ainda válida (não expirada). */
  public hasPending(): boolean {
    if (!this.pending) return false;
    if (Date.now() > this.pending.expiresAt) {
      this.pending = null;
      return false;
    }
    return true;
  }

  /** Retorna a descrição da ação pendente (ou null se não houver/expirou). */
  public getPendingDescription(): string | null {
    return this.hasPending() ? this.pending!.description : null;
  }

  /** Confirma e executa a ação pendente. */
  public async confirm(): Promise<{
    executed: boolean;
    description?: string;
    result?: string;
    message?: string;
  }> {
    if (!this.hasPending()) {
      return {
        executed: false,
        message: "Não há nenhuma ação pendente de confirmação (ou o prazo expirou).",
      };
    }

    const current = this.pending!;
    if (!current.armed) {
      return {
        executed: false,
        message: `A ação "${current.description}" ainda não foi confirmada. Pergunte ao Didi e espere a resposta dele antes de confirmar.`,
      };
    }
    this.pending = null;
    const result = await current.execute();
    return {
      executed: true,
      description: current.description,
      result,
    };
  }

  /** Cancela e descarta a ação pendente com segurança. */
  public cancel(): { cancelled: boolean; description?: string } {
    if (!this.hasPending()) {
      return { cancelled: false };
    }
    const desc = this.pending!.description;
    this.pending = null;
    return { cancelled: true, description: desc };
  }

  /** Limpa qualquer pendência (ex.: ao entrar em modo soneca ou encerrar sessão). */
  public clear(): void {
    this.pending = null;
  }
}
