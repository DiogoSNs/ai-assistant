import type {
  PcAudioStatus,
  PcCloseAppResult,
  PcControlProvider,
  PcMediaAction,
} from "../integrations/pcControl.js";
import type { PcBridgeCommand, ServerMessage } from "../protocol/messages.js";

export interface PcBridgeResultMessage {
  requestId: string;
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

interface PendingRequest {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Ponte segura Cérebro (Cloudflare Workers) -> App Desktop Windows (Electron).
 *
 * Implementa a mesma interface `PcControlProvider` do controle local Windows,
 * mas despacha comandos via o WebSocket já autenticado por PIN do app desktop.
 * Zero portas abertas, zero túneis externos.
 */
export class RemotePcBridgeProvider implements PcControlProvider {
  public readonly name = "desktop-websocket-bridge";

  private activeSocketId: string | null = null;
  private sendFn: ((msg: ServerMessage) => void) | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly timeoutMs: number;
  private seq = 0;

  constructor(timeoutMs: number = 7_000) {
    this.timeoutMs = timeoutMs;
  }

  public attach(socketId: string, send: (msg: ServerMessage) => void): void {
    this.activeSocketId = socketId;
    this.sendFn = send;
  }

  public detach(socketId: string): void {
    if (this.activeSocketId !== socketId) return;
    this.activeSocketId = null;
    this.sendFn = null;
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(new Error("App Desktop desconectou antes de responder."));
      this.pending.delete(id);
    }
  }

  public isAvailable(): boolean {
    return this.sendFn !== null;
  }

  public handleResult(msg: PcBridgeResultMessage): boolean {
    const entry = this.pending.get(msg.requestId);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pending.delete(msg.requestId);
    if (msg.ok) {
      entry.resolve(msg.data ?? {});
    } else {
      entry.reject(new Error(msg.error || "Falha ao executar comando no PC."));
    }
    return true;
  }

  private invoke(
    command: PcBridgeCommand,
    args?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.sendFn) {
      return Promise.reject(
        new Error(
          "O app Desktop da Kiki não está aberto no Windows agora para controlar o computador.",
        ),
      );
    }

    this.seq += 1;
    const requestId = `pc-${Date.now()}-${this.seq}`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("Tempo esgotado aguardando resposta do PC Windows."));
      }, this.timeoutMs);

      this.pending.set(requestId, { resolve, reject, timer });

      try {
        this.sendFn!({
          type: "pc_command",
          requestId,
          command,
          ...(args ? { args } : {}),
        });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(
          err instanceof Error
            ? err
            : new Error("Não foi possível enviar comando ao app Desktop."),
        );
      }
    });
  }

  public async getAudioStatus(): Promise<PcAudioStatus> {
    if (!this.isAvailable()) {
      return { available: false, platform: "remote-offline" };
    }
    try {
      const data = await this.invoke("get_status");
      return {
        available: Boolean(data.available ?? true),
        platform: typeof data.platform === "string" ? data.platform : "win32",
        ...(typeof data.volumePercent === "number"
          ? { volumePercent: data.volumePercent }
          : {}),
        ...(typeof data.previousVolumePercent === "number"
          ? { previousVolumePercent: data.previousVolumePercent }
          : {}),
        ...(typeof data.muted === "boolean" ? { muted: data.muted } : {}),
      };
    } catch {
      return { available: false, platform: "remote-error" };
    }
  }

  public async setVolume(volumePercent: number): Promise<PcAudioStatus> {
    const data = await this.invoke("set_volume", { volumePercent });
    return {
      available: true,
      platform: "win32",
      volumePercent: Number(data.volumePercent ?? volumePercent),
      ...(typeof data.previousVolumePercent === "number"
        ? { previousVolumePercent: data.previousVolumePercent }
        : {}),
      muted: Boolean(data.muted),
    };
  }

  public async adjustVolume(deltaPercent: number): Promise<PcAudioStatus> {
    const data = await this.invoke("adjust_volume", { deltaPercent });
    return {
      available: true,
      platform: "win32",
      volumePercent: Number(data.volumePercent ?? 0),
      ...(typeof data.previousVolumePercent === "number"
        ? { previousVolumePercent: data.previousVolumePercent }
        : {}),
      muted: Boolean(data.muted),
    };
  }

  public async restoreVolume(): Promise<PcAudioStatus> {
    const data = await this.invoke("restore_volume");
    return {
      available: true,
      platform: "win32",
      volumePercent: Number(data.volumePercent ?? 0),
      ...(typeof data.previousVolumePercent === "number"
        ? { previousVolumePercent: data.previousVolumePercent }
        : {}),
      muted: Boolean(data.muted),
    };
  }

  public async setMute(muted: boolean): Promise<PcAudioStatus> {
    const data = await this.invoke("set_mute", { muted });
    return {
      available: true,
      platform: "win32",
      volumePercent: Number(data.volumePercent ?? 0),
      muted: Boolean(data.muted ?? muted),
    };
  }

  public async mediaControl(
    action: PcMediaAction,
  ): Promise<{ ok: true; action: PcMediaAction }> {
    await this.invoke("media_control", { action });
    return { ok: true, action };
  }

  public async openApp(appName: string): Promise<{ ok: true; app: string }> {
    const data = await this.invoke("open_app", { appName });
    return {
      ok: true,
      app: typeof data.app === "string" ? data.app : appName,
    };
  }

  public async closeApp(appName: string): Promise<PcCloseAppResult> {
    const data = await this.invoke("close_app", { appName });
    return {
      ok: true,
      app: typeof data.app === "string" ? data.app : appName,
      closed: data.closed !== false,
      ...(typeof data.note === "string" ? { note: data.note } : {}),
    };
  }

  public async quitKiki(): Promise<{ ok: true; action: "quit_kiki" }> {
    await this.invoke("quit_kiki");
    return { ok: true, action: "quit_kiki" };
  }

  public async lockScreen(): Promise<{ ok: true; action: "lock" }> {
    await this.invoke("lock");
    return { ok: true, action: "lock" };
  }

  public async sleepPc(): Promise<{ ok: true; action: "sleep" }> {
    await this.invoke("sleep");
    return { ok: true, action: "sleep" };
  }

  public async shutdownPc(): Promise<{ ok: true; action: "shutdown" }> {
    await this.invoke("shutdown");
    return { ok: true, action: "shutdown" };
  }
}
