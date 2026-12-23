/**
 * Executor local de controle do PC Windows para o App Desktop da Kiki (Etapa 6B).
 *
 * Recebe comandos `pc_command` encaminhados pelo Cérebro na nuvem via WebSocket
 * autenticado por PIN e executa nativamente via Windows Core Audio / user32.dll
 * e lista segura de aplicativos.
 */
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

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

const SAFE_APPS = {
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

async function runPowerShell(script) {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    // Menor que os 7s que a nuvem espera, para o erro real chegar até a Kiki
    { timeout: 6_000, windowsHide: true },
  );
  return stdout.trim();
}

function buildAudioCommand(body) {
  return `
$code = @'
${WINDOWS_AUDIO_CSHARP}
'@
if (-not ('KikiWinAudio' -as [type])) { Add-Type -TypeDefinition $code -Language CSharp }
${body}
`;
}

let previousVolumePercent;

async function executePcCommand(command, args = {}) {
  if (process.platform !== "win32") {
    throw new Error("Controle local do PC suportado apenas no Windows.");
  }

  switch (command) {
    case "get_status": {
      const raw = await runPowerShell(
        buildAudioCommand(
          `$v=[KikiWinAudio]::GetVolumePct(); $m=[KikiWinAudio]::GetMute(); Write-Output "$v|$m"`,
        ),
      );
      const [volStr, muteStr] = raw.split("|");
      return {
        available: true,
        platform: "win32",
        volumePercent: Number(volStr ?? 0),
        ...(previousVolumePercent !== undefined ? { previousVolumePercent } : {}),
        muted: String(muteStr).toLowerCase() === "true",
      };
    }

    case "set_volume": {
      const clamped = Math.max(0, Math.min(100, Math.round(Number(args.volumePercent ?? 50))));
      const raw = await runPowerShell(
        buildAudioCommand(
          `$prev=[KikiWinAudio]::GetVolumePct(); [KikiWinAudio]::SetVolumePct(${clamped}); $v=[KikiWinAudio]::GetVolumePct(); $m=[KikiWinAudio]::GetMute(); Write-Output "$prev|$v|$m"`,
        ),
      );
      const [prevStr, volStr, muteStr] = raw.split("|");
      const prev = Number(prevStr);
      const next = Number(volStr ?? clamped);
      if (Number.isFinite(prev) && prev !== next) previousVolumePercent = prev;
      return {
        available: true,
        platform: "win32",
        volumePercent: next,
        ...(previousVolumePercent !== undefined ? { previousVolumePercent } : {}),
        muted: String(muteStr).toLowerCase() === "true",
      };
    }

    case "adjust_volume": {
      const delta = Math.round(Number(args.deltaPercent ?? 15));
      const raw = await runPowerShell(
        buildAudioCommand(
          `$prev=[KikiWinAudio]::GetVolumePct(); $target=[Math]::Max(0,[Math]::Min(100,$prev+(${delta}))); [KikiWinAudio]::SetVolumePct($target); $v=[KikiWinAudio]::GetVolumePct(); $m=[KikiWinAudio]::GetMute(); Write-Output "$prev|$v|$m"`,
        ),
      );
      const [prevStr, volStr, muteStr] = raw.split("|");
      const prev = Number(prevStr);
      const next = Number(volStr ?? 0);
      if (Number.isFinite(prev) && prev !== next) previousVolumePercent = prev;
      return {
        available: true,
        platform: "win32",
        volumePercent: next,
        ...(previousVolumePercent !== undefined ? { previousVolumePercent } : {}),
        muted: String(muteStr).toLowerCase() === "true",
      };
    }

    case "restore_volume": {
      if (previousVolumePercent === undefined) {
        throw new Error(
          "Ainda não alterei o volume do computador antes para saber qual era o valor anterior.",
        );
      }
      return executePcCommand("set_volume", { volumePercent: previousVolumePercent });
    }

    case "set_mute": {
      const psBool = args.muted ? "$true" : "$false";
      const raw = await runPowerShell(
        buildAudioCommand(
          `[KikiWinAudio]::SetMute(${psBool}); $v=[KikiWinAudio]::GetVolumePct(); $m=[KikiWinAudio]::GetMute(); Write-Output "$v|$m"`,
        ),
      );
      const [volStr, muteStr] = raw.split("|");
      return {
        available: true,
        platform: "win32",
        volumePercent: Number(volStr ?? 0),
        muted: String(muteStr).toLowerCase() === "true",
      };
    }

    case "media_control": {
      const vkMap = { play_pause: 0xb3, next: 0xb0, previous: 0xb1 };
      const vk = vkMap[args.action];
      if (!vk) throw new Error(`Ação de mídia inválida: ${args.action}`);
      await runPowerShell(buildAudioCommand(`[KikiWinAudio]::SendMediaKey(${vk})`));
      return { ok: true, action: args.action };
    }

    case "open_app": {
      const rawName = String(args.appName ?? "");
      const key = rawName
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
      const match = SAFE_APPS[key];
      if (!match) {
        throw new Error(
          `Aplicativo "${rawName}" não está na lista segura (disponíveis: Spotify, Chrome, Edge, VS Code, Discord, WhatsApp, Calculadora, Bloco de Notas, Explorador, Terminal e YouTube).`,
        );
      }
      await runPowerShell(match.ps);
      return { ok: true, app: match.label };
    }

    case "lock":
      await execFileAsync("rundll32.exe", ["user32.dll,LockWorkStation"], { timeout: 5_000 });
      return { ok: true, action: "lock" };

    case "sleep":
      await runPowerShell(
        `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)`,
      );
      return { ok: true, action: "sleep" };

    case "shutdown":
      await execFileAsync("shutdown.exe", ["/s", "/t", "5"], { timeout: 5_000 });
      return { ok: true, action: "shutdown" };

    default:
      throw new Error(`Comando de PC desconhecido: ${command}`);
  }
}

module.exports = { executePcCommand };
