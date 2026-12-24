/**
 * Kiki Desktop — App Flutuante Redondo no Windows (Electron — Etapa 6B / ADR #008)
 *
 * Recursos:
 * - Janela redonda transparente sem moldura (304x320 compacta <-> 780x580 expandida)
 * - Sempre por cima + posição persistida no cantinho da tela
 * - Ícone na bandeja (System Tray) + Iniciar com o Windows
 * - Atalho global `Alt+K` para chamar/interromper a Kiki de qualquer aplicativo
 * - Motor offline PT-BR (`vosk-browser`) ouvindo "Kiki" e palavras de parada
 * - Ponte segura de controle do Windows via WebSocket autenticado da nuvem
 */
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
  session,
  shell,
} = require("electron");
const { executePcCommand } = require("./windowsPcControl");

const KIKI_URL = process.env.KIKI_URL || "https://kiki.diogosns.workers.dev";
const KIKI_ORIGIN = new URL(KIKI_URL).origin;
const OFFLINE_PAGE = path.join(__dirname, "offline.html");
// Portas fixas: o cache do modelo de voz (54 MB) é por endereço, e porta aleatória criava uma cópia por abertura
const WAKE_PORTS = [47653, 47654, 47655, 47656];
const FIRST_RANDOM_PORT = 49152;
// Janela 304x320 com respiro superior de 34px para ficar 100% abaixo da faixa DWM (0..30px) do Windows!
const COMPACT_WIDTH = 304;
const COMPACT_HEIGHT = 320;
const EXPANDED_WIDTH = 780;
const EXPANDED_HEIGHT = 580;
const HOTKEY = "Alt+K";
const MODEL_TAR_GZ = path.resolve(__dirname, "..", "models", "vosk-model-small-pt.tar.gz");
const ICON_ICO_PATH = path.resolve(__dirname, "..", "assets", "kiki.ico");
const ICON_PNG_PATH = path.resolve(__dirname, "..", "assets", "kiki.png");

if (process.platform === "win32") {
  app.setAppUserModelId("com.didi.kiki.desktop");
}

let mainWindow = null;
let wakeWorkerWindow = null;
let wakeStaticServer = null;
let tray = null;

let isExpanded = false;
let isAlwaysOnTop = true;
let isQuitting = false;
let compactBounds = null;
let hotkeyRegistered = false;
let savePositionTimer = null;
let reloadTimer = null;
let loadFailures = 0;
let wakeRestarts = 0;
let wakeStatus = fs.existsSync(MODEL_TAR_GZ) ? "loading" : "missing_model";
let wakeStatusDetail = fs.existsSync(MODEL_TAR_GZ)
  ? "Iniciando modelo offline..."
  : "Modelo offline não baixado (rode npm run setup:model)";
let currentWakeMode = "sleeping";
let quitTimer = null;
let farewellStarted = false;
let lastAssistantText = "";

// Garante apenas 1 instância da Kiki aberta no Windows
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

function getPrefsPath() {
  return path.join(app.getPath("userData"), "kiki-desktop-prefs.json");
}

function loadPrefs() {
  try {
    const raw = fs.readFileSync(getPrefsPath(), "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function savePrefs(patch) {
  try {
    const next = { ...loadPrefs(), ...patch };
    fs.writeFileSync(getPrefsPath(), JSON.stringify(next, null, 2), "utf8");
  } catch {}
}

/** Compara a origem inteira: "https://kiki.exemplo.com.site-falso.com" não passa. */
function hasKikiOrigin(url) {
  try {
    return new URL(url).origin === KIKI_ORIGIN;
  } catch {
    return false;
  }
}

/**
 * Só a própria Kiki pode comandar o app. Durante o login, páginas do Google/Spotify
 * abrem nesta mesma janela e não podem mexer no computador.
 */
function isTrustedSender(ev) {
  return (
    Boolean(mainWindow) &&
    !mainWindow.isDestroyed() &&
    ev.sender === mainWindow.webContents &&
    ev.senderFrame === mainWindow.webContents.mainFrame &&
    hasKikiOrigin(ev.senderFrame.url)
  );
}

function isWakeWorker(ev) {
  return (
    Boolean(wakeWorkerWindow) &&
    !wakeWorkerWindow.isDestroyed() &&
    ev.sender === wakeWorkerWindow.webContents
  );
}

function openInBrowser(url) {
  try {
    if (["https:", "http:"].includes(new URL(url).protocol)) void shell.openExternal(url);
  } catch {}
}

/** Remove as cópias do modelo de voz deixadas pelas antigas portas aleatórias. */
function removeStaleVoiceCaches() {
  const dir = path.join(app.getPath("userData"), "IndexedDB");
  const kikiPort = Number(new URL(KIKI_URL).port);
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const port = Number(/^http_127\.0\.0\.1_(\d+)\.indexeddb\.(?:blob|leveldb)$/.exec(name)?.[1]);
    if (!port || port < FIRST_RANDOM_PORT || port === kikiPort) continue;
    try {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    } catch {}
  }
}

/** Carrega o ícone oficial da Kiki em PNG/ICO real (evita fallback do átomo Electron no Windows). */
function loadKikiIcon(size) {
  const iconFile = fs.existsSync(ICON_PNG_PATH)
    ? ICON_PNG_PATH
    : fs.existsSync(ICON_ICO_PATH)
      ? ICON_ICO_PATH
      : null;
  if (iconFile) {
    const img = nativeImage.createFromPath(iconFile);
    if (!img.isEmpty()) {
      return size ? img.resize({ width: size, height: size }) : img;
    }
  }
  return nativeImage.createEmpty();
}

function getDefaultCompactBounds() {
  const saved = loadPrefs();
  if (typeof saved.x === "number" && typeof saved.y === "number") {
    // Monitor onde ela estava (ou o mais próximo, se ele foi desconectado)
    const area = screen.getDisplayMatching({
      x: Math.round(saved.x),
      y: Math.round(saved.y),
      width: COMPACT_WIDTH,
      height: COMPACT_HEIGHT,
    }).workArea;
    const clampedX = Math.max(area.x, Math.min(saved.x, area.x + area.width - COMPACT_WIDTH));
    const clampedY = Math.max(area.y, Math.min(saved.y, area.y + area.height - COMPACT_HEIGHT));
    return { x: clampedX, y: clampedY, width: COMPACT_WIDTH, height: COMPACT_HEIGHT };
  }
  const area = screen.getPrimaryDisplay().workArea;
  return {
    x: area.x + area.width - COMPACT_WIDTH - 24,
    y: area.y + area.height - COMPACT_HEIGHT - 24,
    width: COMPACT_WIDTH,
    height: COMPACT_HEIGHT,
  };
}

/**
 * Constrói uma máscara circular nativa (Win32 HRGN via `setShape`) em qualquer centro `(cx, cy)`.
 */
function buildCircleShapeAt(maxW, maxH, cx, cy, radius) {
  const rects = [];
  const r2 = radius * radius;
  const top = Math.max(0, Math.floor(cy - radius));
  const bottom = Math.min(maxH - 1, Math.ceil(cy + radius));
  for (let y = top; y <= bottom; y += 1) {
    const dy = y + 0.5 - cy;
    const dx = Math.sqrt(Math.max(0, r2 - dy * dy));
    const x = Math.max(0, Math.floor(cx - dx));
    const right = Math.min(maxW, Math.ceil(cx + dx));
    const width = right - x;
    if (width > 0) {
      rects.push({ x, y, width, height: 1 });
    }
  }
  return rects;
}

// Ambos os círculos começam ABAIXO de y=34px -> 100% fora da faixa branca DWM (y=0..30px) do Windows!
// - Kiki principal: 244px de diâmetro centrada em (152, 180) -> y de 58 até 302 (raio da máscara 124)
// - Botão satélite do menu: 34px centrado em (34, 58) -> y de 41 até 75 (raio da máscara 19)
const COMPACT_CIRCLE_SHAPE = [
  ...buildCircleShapeAt(COMPACT_WIDTH, COMPACT_HEIGHT, 152, 180, 124),
  ...buildCircleShapeAt(COMPACT_WIDTH, COMPACT_HEIGHT, 34, 58, 19),
];

function applyWindowSizeLock(w, h) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setMinimumSize(w, h);
  mainWindow.setMaximumSize(w, h);
}

function setExpandedMode(expanded) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (expanded === isExpanded) return;

  const display = screen.getDisplayMatching(mainWindow.getBounds());
  const area = display.workArea;

  if (expanded) {
    compactBounds = mainWindow.getBounds();
    savePrefs({ x: compactBounds.x, y: compactBounds.y });
    isExpanded = true;

    const w = Math.round(Math.min(EXPANDED_WIDTH, area.width - 32));
    const h = Math.round(Math.min(EXPANDED_HEIGHT, area.height - 32));
    let x = compactBounds.x + compactBounds.width - w;
    let y = compactBounds.y + compactBounds.height - h;
    x = Math.max(area.x + 12, Math.min(x, area.x + area.width - w - 12));
    y = Math.max(area.y + 12, Math.min(y, area.y + area.height - h - 12));

    applyWindowSizeLock(w, h);
    mainWindow.setShape([]);
    mainWindow.setBounds({ x: Math.round(x), y: Math.round(y), width: w, height: h }, false);
  } else {
    isExpanded = false;
    const target = compactBounds || getDefaultCompactBounds();
    applyWindowSizeLock(COMPACT_WIDTH, COMPACT_HEIGHT);
    mainWindow.setBounds(
      {
        x: Math.round(target.x),
        y: Math.round(target.y),
        width: COMPACT_WIDTH,
        height: COMPACT_HEIGHT,
      },
      false,
    );
    mainWindow.setShape(COMPACT_CIRCLE_SHAPE);
  }

  rebuildTrayMenu();
}

function applyAlwaysOnTop(flag) {
  isAlwaysOnTop = Boolean(flag);
  savePrefs({ alwaysOnTop: isAlwaysOnTop });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(isAlwaysOnTop, "floating");
  }
  rebuildTrayMenu();
}

/** O Windows só reconhece o registro se consultarmos com o mesmo programa e argumentos. */
function loginItemOptions() {
  const appDir = path.resolve(__dirname, "..");
  return {
    path: process.execPath,
    args: [appDir.includes(" ") ? `"${appDir}"` : appDir],
  };
}

function getAutoLaunchEnabled() {
  try {
    return Boolean(app.getLoginItemSettings(loginItemOptions()).openAtLogin);
  } catch {
    return false;
  }
}

function setAutoLaunchEnabled(enabled) {
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      ...loginItemOptions(),
    });
  } catch {}
  rebuildTrayMenu();
}

function quitKiki() {
  isQuitting = true;
  app.quit();
}

/** Fecha por voz: espera a Kiki terminar a despedida (ou no máximo 20s). */
function quitAfterFarewell() {
  clearTimeout(quitTimer);
  farewellStarted = false;
  quitTimer = setTimeout(quitKiki, 20_000);
}

function triggerHotkeyAction() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.webContents.send("kiki:hotkey");
}

function buildContextMenu() {
  const wakeLabel =
    wakeStatus === "ready"
      ? "Voz offline: ativa (\"Kiki\")"
      : wakeStatus === "loading"
        ? "Voz offline: carregando..."
        : wakeStatus === "missing_model"
          ? "Voz offline: modelo pendente"
          : "Voz offline: indisponível";

  return Menu.buildFromTemplate([
    {
      label: hotkeyRegistered
        ? `Chamar / Interromper Kiki (${HOTKEY})`
        : `Chamar / Interromper Kiki (${HOTKEY} em uso por outro app)`,
      click: () => triggerHotkeyAction(),
    },
    {
      label: isExpanded ? "Compactar (bolinha OLED)" : "Abrir painel da Kiki",
      click: () => {
        if (!mainWindow) return;
        if (!mainWindow.isVisible()) mainWindow.show();
        const nextOpen = !isExpanded;
        setExpandedMode(nextOpen);
        mainWindow.webContents.send("kiki:toggle-drawer", nextOpen);
      },
    },
    { type: "separator" },
    {
      label: mainWindow?.isVisible() ? "Esconder na bandeja" : "Mostrar Kiki",
      click: () => {
        if (!mainWindow) return;
        if (mainWindow.isVisible()) mainWindow.hide();
        else {
          mainWindow.show();
          mainWindow.focus();
        }
        rebuildTrayMenu();
      },
    },
    {
      label: "Sempre por cima",
      type: "checkbox",
      checked: isAlwaysOnTop,
      click: (item) => applyAlwaysOnTop(item.checked),
    },
    {
      label: "Iniciar com o Windows",
      type: "checkbox",
      checked: getAutoLaunchEnabled(),
      click: (item) => setAutoLaunchEnabled(item.checked),
    },
    { type: "separator" },
    { label: wakeLabel, enabled: false },
    {
      label: "Abrir Kiki no navegador",
      click: () => shell.openExternal(KIKI_URL),
    },
    {
      label: "Recarregar Kiki",
      click: () => loadKiki(),
    },
    { type: "separator" },
    {
      label: "Sair da Kiki",
      click: quitKiki,
    },
  ]);
}

function rebuildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(buildContextMenu());
}

function loadKiki() {
  clearTimeout(reloadTimer);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadURL(KIKI_URL).catch(() => {}); // falhas são tratadas em did-fail-load
}

/** Tenta de novo em 2s, 4s, 8s... até 1 minuto. */
function scheduleReload() {
  clearTimeout(reloadTimer);
  const delay = Math.min(60_000, 2000 * 2 ** loadFailures);
  loadFailures += 1;
  reloadTimer = setTimeout(loadKiki, delay);
}

function createMainWindow() {
  const prefs = loadPrefs();
  if (typeof prefs.alwaysOnTop === "boolean") {
    isAlwaysOnTop = prefs.alwaysOnTop;
  }

  compactBounds = getDefaultCompactBounds();

  mainWindow = new BrowserWindow({
    x: compactBounds.x,
    y: compactBounds.y,
    width: COMPACT_WIDTH,
    height: COMPACT_HEIGHT,
    minWidth: COMPACT_WIDTH,
    maxWidth: COMPACT_WIDTH,
    minHeight: COMPACT_HEIGHT,
    maxHeight: COMPACT_HEIGHT,
    title: "Kiki",
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    roundedCorners: false,
    backgroundMaterial: "none",
    // Manter resizable:true + min/max travados evita o bug clássico do Electron no Windows 11
    // onde resizable:false faz o DWM pintar uma faixa branca de título ao perder foco (WM_NCACTIVATE)!
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    skipTaskbar: false,
    alwaysOnTop: isAlwaysOnTop,
    backgroundColor: "#00000000",
    icon: fs.existsSync(ICON_ICO_PATH) ? ICON_ICO_PATH : loadKikiIcon(256),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: [`--kiki-origin=${KIKI_ORIGIN}`],
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  // Remove a barra de menu padrão e aplica o recorte circular nativo no Windows
  mainWindow.removeMenu();
  mainWindow.setShape(COMPACT_CIRCLE_SHAPE);
  mainWindow.once("ready-to-show", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  // Remove assinatura "Electron/..." do User-Agent para compatibilidade com OAuth Google/Spotify
  const cleanUa = mainWindow.webContents
    .getUserAgent()
    .replace(/\sElectron\/[^\s]+/g, "")
    .replace(/\skiki-desktop\/[^\s]+/g, "");
  mainWindow.webContents.setUserAgent(cleanUa);

  if (isAlwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, "floating");
  }

  mainWindow.on("moved", () => {
    if (!isExpanded && mainWindow && !mainWindow.isDestroyed()) {
      const b = mainWindow.getBounds();
      compactBounds = b;
      savePrefs({ x: b.x, y: b.y });
    }
  });

  // Se o usuário fechar a janela pelo Alt+F4, minimiza para a bandeja em vez de encerrar
  mainWindow.on("close", (ev) => {
    if (!isQuitting) {
      ev.preventDefault();
      mainWindow.hide();
      rebuildTrayMenu();
    }
  });

  // Links externos (ex.: resultados de pesquisa) abrem no navegador padrão
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openInBrowser(url);
    return { action: "deny" };
  });

  // Computador ligou antes do Wi-Fi, servidor fora do ar: mostra o aviso e segue tentando
  mainWindow.webContents.on("did-fail-load", (_ev, code, _desc, _url, isMainFrame) => {
    const ABORTED = -3; // navegação trocada por outra, não é falha
    if (!isMainFrame || code === ABORTED) return;
    setExpandedMode(false);
    mainWindow.loadFile(OFFLINE_PAGE).catch(() => {});
    scheduleReload();
  });
  mainWindow.webContents.on("did-navigate", (_ev, url, httpCode) => {
    if (!hasKikiOrigin(url)) return;
    // O servidor respondeu com defeito (publicação no meio, por exemplo): tenta de novo sozinha
    if (httpCode >= 500) scheduleReload();
    else loadFailures = 0;
  });
  mainWindow.webContents.on("render-process-gone", (_ev, details) => {
    if (!isQuitting && details.reason !== "clean-exit") scheduleReload();
  });

  mainWindow.webContents.on("did-finish-load", () => {
    mainWindow?.webContents.send("kiki:wake-status", {
      status: wakeStatus,
      detail: wakeStatusDetail,
    });
  });

  loadKiki();
}

function startWakeStaticServer() {
  return new Promise((resolve, reject) => {
    const wakeHtmlPath = path.join(__dirname, "wakeword.html");
    const voskJsPath = path.resolve(__dirname, "..", "node_modules", "vosk-browser", "dist", "vosk.js");

    const server = http.createServer((req, res) => {
      if (req.url === "/" || req.url === "/wakeword.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        fs.createReadStream(wakeHtmlPath).pipe(res);
        return;
      }
      if (req.url === "/vosk.js") {
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        fs.createReadStream(voskJsPath).pipe(res);
        return;
      }
      if (req.url === "/model.tar.gz") {
        res.writeHead(200, { "Content-Type": "application/gzip" });
        fs.createReadStream(MODEL_TAR_GZ).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end("Not Found");
    });

    const candidates = [...WAKE_PORTS, 0]; // 0 = qualquer porta livre, só em último caso
    const tryNextPort = () => server.listen(candidates.shift(), "127.0.0.1");
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE" && candidates.length > 0) tryNextPort();
      else reject(err);
    });
    server.on("listening", () => {
      wakeStaticServer = server;
      resolve(`http://127.0.0.1:${server.address().port}/wakeword.html`);
    });
    tryNextPort();
  });
}

async function createWakeWorkerWindow() {
  if (!fs.existsSync(MODEL_TAR_GZ)) {
    wakeStatus = "missing_model";
    wakeStatusDetail = "Modelo PT-BR não encontrado em desktop/models/";
    rebuildTrayMenu();
    return;
  }

  let wakeUrl;
  try {
    wakeUrl = await startWakeStaticServer();
  } catch (err) {
    wakeStatus = "error";
    wakeStatusDetail = err.message;
    rebuildTrayMenu();
    return;
  }
  wakeWorkerWindow = new BrowserWindow({
    show: false,
    width: 200,
    height: 100,
    webPreferences: {
      preload: path.join(__dirname, "wakeword-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  wakeWorkerWindow.webContents.on("render-process-gone", (_ev, details) => {
    if (isQuitting || details.reason === "clean-exit" || wakeRestarts >= 5) return;
    wakeRestarts += 1;
    setTimeout(() => {
      if (wakeWorkerWindow && !wakeWorkerWindow.isDestroyed()) wakeWorkerWindow.loadURL(wakeUrl);
    }, 3000 * wakeRestarts);
  });
  // A Kiki pode ter pedido a escuta antes desta janela carregar; sem reenviar, ela nunca começaria
  wakeWorkerWindow.webContents.on("did-finish-load", syncWakeWorkerMode);
  wakeWorkerWindow.loadURL(wakeUrl);
}

function syncWakeWorkerMode() {
  if (wakeWorkerWindow && !wakeWorkerWindow.isDestroyed()) {
    wakeWorkerWindow.webContents.send("wakeworker:set-mode", {
      mode: currentWakeMode,
      lastAssistantText,
    });
  }
}

app.on("second-instance", () => {
  if (mainWindow) {
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  if (!gotLock) return;
  removeStaleVoiceCaches();

  // Microfone, localização e tela cheia: só para a Kiki. A janela oculta de voz recebe só o microfone
  const KIKI_PERMISSIONS = ["media", "audioCapture", "fullscreen", "geolocation"];
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const fromWakeWorker = wakeWorkerWindow?.webContents === wc && permission === "media";
    callback(
      fromWakeWorker ||
        (hasKikiOrigin(details.requestingUrl) && KIKI_PERMISSIONS.includes(permission)),
    );
  });

  // IPC: janela, arrasto suave, menu de contexto, wake-word e ponte local do Windows
  ipcMain.handle("kiki:set-expanded", (ev, expanded) => {
    if (!isTrustedSender(ev)) return { expanded: isExpanded };
    setExpandedMode(Boolean(expanded));
    return { expanded: isExpanded };
  });

  ipcMain.handle("kiki:get-window-pos", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { x: 0, y: 0 };
    const [x, y] = mainWindow.getPosition();
    return { x, y };
  });

  ipcMain.on("kiki:set-window-pos", (ev, { x, y }) => {
    if (!isTrustedSender(ev)) return;
    const nx = Math.round(Number(x));
    const ny = Math.round(Number(y));
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    // IMPORTANTE no Windows com escala DPI (125%/150%): usar setBounds travando
    // width/height exatos em vez de setPosition evita o bug do Electron crescer a janela ao arrastar!
    if (isExpanded) {
      const display = screen.getDisplayMatching(mainWindow.getBounds());
      const area = display.workArea;
      const w = Math.min(EXPANDED_WIDTH, area.width - 32);
      const h = Math.min(EXPANDED_HEIGHT, area.height - 32);
      mainWindow.setBounds({ x: nx, y: ny, width: Math.round(w), height: Math.round(h) }, false);
    } else {
      mainWindow.setBounds({ x: nx, y: ny, width: COMPACT_WIDTH, height: COMPACT_HEIGHT }, false);
      compactBounds = { x: nx, y: ny, width: COMPACT_WIDTH, height: COMPACT_HEIGHT };
      // Grava em disco só quando o arrasto para, não a cada pixel
      clearTimeout(savePositionTimer);
      savePositionTimer = setTimeout(() => savePrefs({ x: nx, y: ny }), 400);
    }
  });

  ipcMain.on("kiki:open-context-menu", (ev) => {
    if (!isTrustedSender(ev)) return;
    buildContextMenu().popup({ window: mainWindow });
  });

  ipcMain.on("kiki:set-wake-mode", (ev, mode) => {
    if (!isTrustedSender(ev)) return;
    currentWakeMode = mode;
    if (quitTimer) {
      if (mode === "speaking") farewellStarted = true;
      else if (farewellStarted) quitKiki();
    }
    syncWakeWorkerMode();
  });

  ipcMain.on("kiki:set-last-assistant-text", (ev, text) => {
    if (!isTrustedSender(ev)) return;
    lastAssistantText = text;
    syncWakeWorkerMode();
  });

  ipcMain.handle("kiki:get-status", () => ({
    isDesktop: true,
    expanded: isExpanded,
    alwaysOnTop: isAlwaysOnTop,
    hotkey: HOTKEY,
    wakeStatus,
    wakeStatusDetail,
  }));

  ipcMain.handle("kiki:pc-command", async (ev, { command, args }) => {
    if (!isTrustedSender(ev)) return { ok: false, error: "Origem não permitida." };
    try {
      if (command === "quit_kiki") {
        quitAfterFarewell();
        return { ok: true, data: { action: "quit_kiki" } };
      }
      const data = await executePcCommand(command, args);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  // IPC do worker oculto de wake-word offline (Vosk)
  ipcMain.on("wakeworker:status", (ev, payload) => {
    if (!isWakeWorker(ev)) return;
    wakeStatus = payload.status;
    wakeStatusDetail = payload.detail || "";
    rebuildTrayMenu();
    mainWindow?.webContents.send("kiki:wake-status", payload);
  });

  ipcMain.on("wakeworker:wake-detected", (ev, payload) => {
    if (!isWakeWorker(ev) || !mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) {
      mainWindow.showInactive(); // aparece sem tirar o foco do programa ou jogo em uso
      rebuildTrayMenu();
    }
    mainWindow.webContents.send("kiki:wake-word", payload);
  });

  ipcMain.on("wakeworker:interrupt-detected", (ev, payload) => {
    if (!isWakeWorker(ev)) return;
    mainWindow?.webContents.send("kiki:interrupt-word", payload);
  });

  createMainWindow();
  void createWakeWorkerWindow();

  // Ícone na bandeja ao lado do relógio
  tray = new Tray(loadKikiIcon(32));
  tray.setToolTip("Kiki");
  tray.on("click", () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) mainWindow.focus();
    else mainWindow.show();
  });
  rebuildTrayMenu();

  // Atalho global Alt+K para chamar ou interromper a Kiki de qualquer janela
  hotkeyRegistered = globalShortcut.register(HOTKEY, () => {
    triggerHotkeyAction();
  });
  rebuildTrayMenu();
  if (!hotkeyRegistered) {
    tray.displayBalloon({
      title: "Kiki",
      content: `O atalho ${HOTKEY} já é usado por outro programa. Chame dizendo "Kiki" ou pelo ícone.`,
    });
  }
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (wakeStaticServer) {
    try { wakeStaticServer.close(); } catch {}
    wakeStaticServer = null;
  }
});

app.on("window-all-closed", () => {
  if (isQuitting) app.quit();
});
