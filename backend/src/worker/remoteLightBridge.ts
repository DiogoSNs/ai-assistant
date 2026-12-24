import type { LightSwitch } from "../integrations/phoneLight.js";
import type { ServerMessage } from "../protocol/messages.js";

export interface LightResultMessage {
  requestId: string;
  ok: boolean;
  error?: string;
}

/**
 * Ponte Cérebro (nuvem) -> app Android, pelo WebSocket já autenticado por PIN.
 * O celular é quem está perto da lâmpada e fala Bluetooth com ela.
 */
export class RemoteLightBridge implements LightSwitch {
  private activeSocketId: string | null = null;
  private send: ((msg: ServerMessage) => void) | null = null;
  private readonly pending = new Map<string, (error?: string) => void>();
  private seq = 0;

  constructor(private readonly timeoutMs: number = 12_000) {}

  public attach(socketId: string, send: (msg: ServerMessage) => void): void {
    this.activeSocketId = socketId;
    this.send = send;
  }

  public detach(socketId: string): void {
    if (this.activeSocketId !== socketId) return;
    this.activeSocketId = null;
    this.send = null;
    for (const finish of [...this.pending.values()]) {
      finish("O celular desconectou antes de responder.");
    }
  }

  public isAvailable(): boolean {
    return this.send !== null;
  }

  public handleResult(msg: LightResultMessage): void {
    this.pending.get(msg.requestId)?.(
      msg.ok ? undefined : msg.error || "O celular não conseguiu enviar o sinal.",
    );
  }

  public setLight(on: boolean): Promise<void> {
    const send = this.send;
    if (!send) {
      return Promise.reject(
        new Error("Não mexi na luz: a Kiki precisa estar aberta no celular, perto do quarto."),
      );
    }

    this.seq += 1;
    const requestId = `light-${Date.now()}-${this.seq}`;
    return new Promise((resolve, reject) => {
      const finish = (error?: string) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        if (error) reject(new Error(error));
        else resolve();
      };
      const timer = setTimeout(
        () => finish("O celular não respondeu. Abra a Kiki nele e peça de novo."),
        this.timeoutMs,
      );
      this.pending.set(requestId, finish);
      send({ type: "light_command", requestId, on });
    });
  }
}
