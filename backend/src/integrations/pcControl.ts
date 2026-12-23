import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// ============================================================================
// Provedor de Controle do Computador (Windows nativo hoje -> HASS.Agent Etapa 6)
// ============================================================================

export interface PcAudioStatus {
  available: boolean;
  platform: string;
  volumePercent?: number;
  previousVolumePercent?: number;
  muted?: boolean;
}

export type PcMediaAction = "play_pause" | "next" | "previous";

export interface PcCloseAppResult {
  ok: true;
  app: string;
  closed: boolean;
  note?: string;
}

export interface PcControlProvider {
  readonly name: string;
  isAvailable(): boolean;
  getAudioStatus(): Promise<PcAudioStatus>;
  setVolume(volumePercent: number): Promise<PcAudioStatus>;
  adjustVolume(deltaPercent: number): Promise<PcAudioStatus>;
  restoreVolume(): Promise<PcAudioStatus>;
  setMute(muted: boolean): Promise<PcAudioStatus>;
  mediaControl(action: PcMediaAction): Promise<{ ok: true; action: PcMediaAction }>;
  openApp?(appName: string): Promise<{ ok: true; app: string }>;
  /** Fecha as janelas do app como o X faria; `closed: false` se ele ainda estiver aberto. */
  closeApp?(appName: string): Promise<PcCloseAppResult>;
  /** Encerra o app desktop da Kiki depois da despedida. */
  quitKiki?(): Promise<{ ok: true; action: "quit_kiki" }>;
  lockScreen(): Promise<{ ok: true; action: "lock" }>;
  sleepPc(): Promise<{ ok: true; action: "sleep" }>;
  shutdownPc(): Promise<{ ok: true; action: "shutdown" }>;
}

/**
 * Helper C# compilado uma vez por chamada via PowerShell usando a API COM oficial
 * do Windows Core Audio (`IAudioEndpointVolume`) + `keybd_event` para teclas de mídia.
 * Zero dependências externas, zero apps terceiros necessários.
 */
const WINDOWS_AUDIO_CSHARP = `
using System;
using System.Runtime.InteropServices;

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr pNotify);
  int UnregisterControlChangeNotify(IntPtr pNotify);
  int GetChannelCount(out uint pnChannelCount);
  int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int GetMasterVolumeLevel(out float pfLevelDB);
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int SetChannelVolumeLevel(uint nChannel, float fLevelDB, Guid pguidEventContext);
  int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, Guid pguidEventContext);
  int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
  int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
  int GetMute(out bool pbMute);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  int NotImpl1();
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMDeviceEnumeratorComObject { }

public static class KikiWinAudio {
  private static IAudioEndpointVolume GetVol() {
    var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    IMMDevice dev;
    enumerator.GetDefaultAudioEndpoint(0, 1, out dev);
    Guid iid = typeof(IAudioEndpointVolume).GUID;
    IAudioEndpointVolume vol;
    dev.Activate(ref iid, 23, 0, out vol);
    return vol;
  }

  public static int GetVolumePct() {
    float level;
    GetVol().GetMasterVolumeLevelScalar(out level);
    return (int)Math.Round(level * 100.0f);
  }

  public static bool GetMute() {
    bool muted;
    GetVol().GetMute(out muted);
    return muted;
  }

  public static void SetVolumePct(int pct) {
    float clamped = Math.Max(0, Math.Min(100, pct)) / 100.0f;
    var vol = GetVol();
    vol.SetMasterVolumeLevelScalar(clamped, Guid.Empty);
    if (pct > 0) vol.SetMute(false, Guid.Empty);
  }

  public static void SetMute(bool muted) {
    GetVol().SetMute(muted, Guid.Empty);
  }

  [DllImport("user32.dll")]
  private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

  public static void SendMediaKey(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
  }
}
`;

async function runPowerShell(script: string): Promise<string> {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { timeout: 8_000, windowsHide: true },
  );
  return stdout.trim();
}

function buildAudioCommand(body: string): string {
  return `
$code = @'
${WINDOWS_AUDIO_CSHARP}
'@
if (-not ('KikiWinAudio' -as [type])) { Add-Type -TypeDefinition $code -Language CSharp }
${body}
`;
}

/** Implementação real de controle do Windows (volume, mídia, bloqueio, suspensão e desligamento). */
export class WindowsPcControlProvider implements PcControlProvider {
  public readonly name = "windows-native";
  private readonly enabled: boolean;
  private previousVolumePercent?: number;
  private cachedStatus?: { status: PcAudioStatus; fetchedAt: number };
  private inFlightStatus: Promise<PcAudioStatus> | null = null;

  constructor(enabled: boolean = process.platform === "win32") {
    this.enabled = enabled && process.platform === "win32";
  }

  public isAvailable(): boolean {
    return this.enabled;
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      throw new Error(
        "Controle local do Windows está desabilitado neste ambiente.",
      );
    }
  }

  public async getAudioStatus(): Promise<PcAudioStatus> {
    if (!this.enabled) {
      return { available: false, platform: process.platform };
    }
    // Cache curto de 3s evita disparar vários PowerShells em cliques rápidos no painel
    if (this.cachedStatus && Date.now() - this.cachedStatus.fetchedAt < 3_000) {
      return { ...this.cachedStatus.status };
    }
    if (this.inFlightStatus) {
      return this.inFlightStatus;
    }

    this.inFlightStatus = (async () => {
      const raw = await runPowerShell(
        buildAudioCommand(
          `$v=[KikiWinAudio]::GetVolumePct(); $m=[KikiWinAudio]::GetMute(); Write-Output "$v|$m"`,
        ),
      );
      const [volStr, muteStr] = raw.split("|");
      const status: PcAudioStatus = {
        available: true,
        platform: "win32",
        volumePercent: Number(volStr ?? 0),
        ...(this.previousVolumePercent !== undefined
          ? { previousVolumePercent: this.previousVolumePercent }
          : {}),
        muted: muteStr?.toLowerCase() === "true",
      };
      this.cachedStatus = { status, fetchedAt: Date.now() };
      return status;
    })().finally(() => {
      this.inFlightStatus = null;
    });

    return this.inFlightStatus;
  }

  public async setVolume(volumePercent: number): Promise<PcAudioStatus> {
    this.assertEnabled();
    const clamped = Math.max(0, Math.min(100, Math.round(volumePercent)));
    const raw = await runPowerShell(
      buildAudioCommand(
        `$prev=[KikiWinAudio]::GetVolumePct(); [KikiWinAudio]::SetVolumePct(${clamped}); $v=[KikiWinAudio]::GetVolumePct(); $m=[KikiWinAudio]::GetMute(); Write-Output "$prev|$v|$m"`,
      ),
    );
    const [prevStr, volStr, muteStr] = raw.split("|");
    const prev = Number(prevStr);
    const next = Number(volStr ?? clamped);
    if (Number.isFinite(prev) && prev !== next) {
      this.previousVolumePercent = prev;
    }
    const status: PcAudioStatus = {
      available: true,
      platform: "win32",
      volumePercent: next,
      ...(this.previousVolumePercent !== undefined
        ? { previousVolumePercent: this.previousVolumePercent }
        : {}),
      muted: muteStr?.toLowerCase() === "true",
    };
    this.cachedStatus = { status, fetchedAt: Date.now() };
    return status;
  }

  public async adjustVolume(deltaPercent: number): Promise<PcAudioStatus> {
    this.assertEnabled();
    const delta = Math.round(deltaPercent);
    // Lê e aplica em 1 único processo PowerShell (metade da latência!)
    const raw = await runPowerShell(
      buildAudioCommand(
        `$prev=[KikiWinAudio]::GetVolumePct(); $target=[Math]::Max(0,[Math]::Min(100,$prev+(${delta}))); [KikiWinAudio]::SetVolumePct($target); $v=[KikiWinAudio]::GetVolumePct(); $m=[KikiWinAudio]::GetMute(); Write-Output "$prev|$v|$m"`,
      ),
    );
    const [prevStr, volStr, muteStr] = raw.split("|");
    const prev = Number(prevStr);
    const next = Number(volStr ?? 0);
    if (Number.isFinite(prev) && prev !== next) {
      this.previousVolumePercent = prev;
    }
    const status: PcAudioStatus = {
      available: true,
      platform: "win32",
      volumePercent: next,
      ...(this.previousVolumePercent !== undefined
        ? { previousVolumePercent: this.previousVolumePercent }
        : {}),
      muted: muteStr?.toLowerCase() === "true",
    };
    this.cachedStatus = { status, fetchedAt: Date.now() };
    return status;
  }

  public async restoreVolume(): Promise<PcAudioStatus> {
    this.assertEnabled();
    if (this.previousVolumePercent === undefined) {
      throw new Error(
        "Ainda não alterei o volume do computador antes para saber qual era o valor anterior.",
      );
    }
    return this.setVolume(this.previousVolumePercent);
  }

  public async setMute(muted: boolean): Promise<PcAudioStatus> {
    this.assertEnabled();
    const psBool = muted ? "$true" : "$false";
    const raw = await runPowerShell(
      buildAudioCommand(
        `[KikiWinAudio]::SetMute(${psBool}); $v=[KikiWinAudio]::GetVolumePct(); $m=[KikiWinAudio]::GetMute(); Write-Output "$v|$m"`,
      ),
    );
    const [volStr, muteStr] = raw.split("|");
    const status: PcAudioStatus = {
      available: true,
      platform: "win32",
      volumePercent: Number(volStr ?? 0),
      ...(this.previousVolumePercent !== undefined
        ? { previousVolumePercent: this.previousVolumePercent }
        : {}),
      muted: muteStr?.toLowerCase() === "true",
    };
    this.cachedStatus = { status, fetchedAt: Date.now() };
    return status;
  }

  public async mediaControl(
    action: PcMediaAction,
  ): Promise<{ ok: true; action: PcMediaAction }> {
    this.assertEnabled();
    // Códigos VK oficiais do Windows: Play/Pause=0xB3, Next=0xB0, Previous=0xB1
    const vkMap: Record<PcMediaAction, number> = {
      play_pause: 0xb3,
      next: 0xb0,
      previous: 0xb1,
    };
    await runPowerShell(
      buildAudioCommand(`[KikiWinAudio]::SendMediaKey(${vkMap[action]})`),
    );
    return { ok: true, action };
  }

  public async openApp(appName: string): Promise<{ ok: true; app: string }> {
    this.assertEnabled();
    const key = appName
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

    const APP_COMMANDS: Record<string, { label: string; ps: string }> = {
      spotify: { label: "Spotify", ps: "Start-Process 'spotify:'" },
      chrome: { label: "Google Chrome", ps: "Start-Process 'chrome.exe'" },
      "google chrome": { label: "Google Chrome", ps: "Start-Process 'chrome.exe'" },
      edge: { label: "Microsoft Edge", ps: "Start-Process 'msedge.exe'" },
      vscode: { label: "VS Code", ps: "Start-Process 'code'" },
      "vs code": { label: "VS Code", ps: "Start-Process 'code'" },
      discord: { label: "Discord", ps: "Start-Process 'discord:'" },
      whatsapp: { label: "WhatsApp", ps: "Start-Process 'whatsapp:'" },
      calculadora: { label: "Calculadora", ps: "Start-Process 'calc.exe'" },
      calc: { label: "Calculadora", ps: "Start-Process 'calc.exe'" },
      notepad: { label: "Bloco de Notas", ps: "Start-Process 'notepad.exe'" },
      "bloco de notas": { label: "Bloco de Notas", ps: "Start-Process 'notepad.exe'" },
      explorador: { label: "Explorador de Arquivos", ps: "Start-Process 'explorer.exe'" },
      arquivos: { label: "Explorador de Arquivos", ps: "Start-Process 'explorer.exe'" },
      terminal: { label: "Terminal", ps: "Start-Process 'wt.exe'" },
      youtube: { label: "YouTube", ps: "Start-Process 'https://www.youtube.com'" },
    };

    const match = APP_COMMANDS[key];
    if (!match) {
      throw new Error(
        `Aplicativo "${appName}" não está na lista segura (disponíveis: Spotify, Chrome, Edge, VS Code, Discord, WhatsApp, Calculadora, Bloco de Notas, Explorador, Terminal e YouTube).`,
      );
    }

    await runPowerShell(match.ps);
    return { ok: true, app: match.label };
  }

  public async lockScreen(): Promise<{ ok: true; action: "lock" }> {
    this.assertEnabled();
    await execFileAsync("rundll32.exe", ["user32.dll,LockWorkStation"], {
      timeout: 5_000,
    });
    return { ok: true, action: "lock" };
  }

  public async sleepPc(): Promise<{ ok: true; action: "sleep" }> {
    this.assertEnabled();
    await runPowerShell(
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)`,
    );
    return { ok: true, action: "sleep" };
  }

  public async shutdownPc(): Promise<{ ok: true; action: "shutdown" }> {
    this.assertEnabled();
    await execFileAsync("shutdown.exe", ["/s", "/t", "5"], {
      timeout: 5_000,
    });
    return { ok: true, action: "shutdown" };
  }
}

/** Mock em memória para testes unitários (sem mexer no Windows real durante Vitest!). */
export class MockPcControlProvider implements PcControlProvider {
  public readonly name = "mock-pc";
  public volumePercent = 60;
  public previousVolumePercent?: number;
  public muted = false;
  public lastAction?: string;

  public isAvailable(): boolean {
    return true;
  }

  public async closeApp(appName: string): Promise<PcCloseAppResult> {
    this.lastAction = `close:${appName}`;
    return { ok: true, app: appName, closed: true };
  }

  public async quitKiki(): Promise<{ ok: true; action: "quit_kiki" }> {
    this.lastAction = "quit_kiki";
    return { ok: true, action: "quit_kiki" };
  }

  public async getAudioStatus(): Promise<PcAudioStatus> {
    return {
      available: true,
      platform: "mock",
      volumePercent: this.volumePercent,
      ...(this.previousVolumePercent !== undefined
        ? { previousVolumePercent: this.previousVolumePercent }
        : {}),
      muted: this.muted,
    };
  }

  public async setVolume(volumePercent: number): Promise<PcAudioStatus> {
    const next = Math.max(0, Math.min(100, Math.round(volumePercent)));
    if (next !== this.volumePercent) {
      this.previousVolumePercent = this.volumePercent;
    }
    this.volumePercent = next;
    if (this.volumePercent > 0) this.muted = false;
    this.lastAction = `volume:${this.volumePercent}`;
    return this.getAudioStatus();
  }

  public async adjustVolume(deltaPercent: number): Promise<PcAudioStatus> {
    return this.setVolume(this.volumePercent + deltaPercent);
  }

  public async restoreVolume(): Promise<PcAudioStatus> {
    if (this.previousVolumePercent === undefined) {
      throw new Error(
        "Ainda não alterei o volume do computador antes para saber qual era o valor anterior.",
      );
    }
    return this.setVolume(this.previousVolumePercent);
  }

  public async setMute(muted: boolean): Promise<PcAudioStatus> {
    this.muted = muted;
    this.lastAction = muted ? "mute" : "unmute";
    return this.getAudioStatus();
  }

  public async mediaControl(
    action: PcMediaAction,
  ): Promise<{ ok: true; action: PcMediaAction }> {
    this.lastAction = `media:${action}`;
    return { ok: true, action };
  }

  public async openApp(appName: string): Promise<{ ok: true; app: string }> {
    this.lastAction = `open_app:${appName}`;
    return { ok: true, app: appName };
  }

  public async lockScreen(): Promise<{ ok: true; action: "lock" }> {
    this.lastAction = "lock";
    return { ok: true, action: "lock" };
  }

  public async sleepPc(): Promise<{ ok: true; action: "sleep" }> {
    this.lastAction = "sleep";
    return { ok: true, action: "sleep" };
  }

  public async shutdownPc(): Promise<{ ok: true; action: "shutdown" }> {
    this.lastAction = "shutdown";
    return { ok: true, action: "shutdown" };
  }
}
