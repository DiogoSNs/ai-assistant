/**
 * Preload seguro do App Desktop da Kiki (`contextIsolation: true`).
 * Expõe `window.kikiDesktop` para o Corpo Virtual da Kiki (carregado da nuvem)
 * integrar janela redonda, painel expansível, wake-word offline e ponte PC Windows.
 */
const { contextBridge, ipcRenderer } = require("electron");

// Páginas de login (Google/Spotify) abrem nesta janela e não recebem nenhum controle do app.
// O processo principal confere a origem de novo em cada comando.
const kikiOrigin = process.argv.find((a) => a.startsWith("--kiki-origin="))?.slice(14);

if (location.origin === kikiOrigin) contextBridge.exposeInMainWorld("kikiDesktop", {
  isDesktop: true,
  platform: process.platform,

  /** Expande a janela ao abrir o painel lateral e volta à bolinha redonda ao fechar. */
  setExpanded: (expanded) => ipcRenderer.invoke("kiki:set-expanded", Boolean(expanded)),

  /** Move a janela diretamente (arrasto suave em JavaScript sem bugs do -webkit-app-region). */
  getWindowPosition: () => ipcRenderer.invoke("kiki:get-window-pos"),
  setWindowPosition: (x, y) => ipcRenderer.send("kiki:set-window-pos", { x, y }),

  /** Abre o menu nativo de clique direito (Sempre por cima, Bandeja, Sair, etc.). */
  openContextMenu: () => ipcRenderer.send("kiki:open-context-menu"),

  /** Informa o estado atual da Kiki para o motor de wake-word offline (standby / speaking / off). */
  setWakeMode: (mode) => ipcRenderer.send("kiki:set-wake-mode", String(mode || "sleeping")),

  /** Envia a última fala da Kiki para evitar auto-eco nas palavras de interrupção. */
  setLastAssistantText: (text) =>
    ipcRenderer.send("kiki:set-last-assistant-text", String(text || "")),

  /** Executa um comando da ponte PC Windows recebido pelo WebSocket da nuvem. */
  executePcCommand: (command, args) =>
    ipcRenderer.invoke("kiki:pc-command", { command, args }),

  /** Consulta o status atual do motor offline de palavras-chave e configurações da janela. */
  getStatus: () => ipcRenderer.invoke("kiki:get-status"),

  onWakeWord: (cb) => {
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on("kiki:wake-word", handler);
    return () => ipcRenderer.removeListener("kiki:wake-word", handler);
  },

  onInterruptWord: (cb) => {
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on("kiki:interrupt-word", handler);
    return () => ipcRenderer.removeListener("kiki:interrupt-word", handler);
  },

  onHotkey: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("kiki:hotkey", handler);
    return () => ipcRenderer.removeListener("kiki:hotkey", handler);
  },

  onToggleDrawer: (cb) => {
    const handler = (_ev, open) => cb(open);
    ipcRenderer.on("kiki:toggle-drawer", handler);
    return () => ipcRenderer.removeListener("kiki:toggle-drawer", handler);
  },

  onWakeStatus: (cb) => {
    const handler = (_ev, status) => cb(status);
    ipcRenderer.on("kiki:wake-status", handler);
    return () => ipcRenderer.removeListener("kiki:wake-status", handler);
  },
});
