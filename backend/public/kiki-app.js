/**
 * KikiApp — Orquestrador do Corpo Virtual (Etapa 5 / ADR #006)
 *
 * Conecta:
 * - WebSocket em tempo real com o Cérebro (/ws)
 * - Motor Vetorial 60 FPS (KikiFaceEngine) + Lip-sync real via AnalyserNode
 * - Escalas de GIFs do Mochi em standby por toque + GIFs aleatórios ociosos
 * - Reações físicas universais: tonta (sacudir mouse/acelerômetro), cafuné, spam de cliques
 * - Contagem regressiva de sono (-10s tired -> -5s yawn -> 0s sleeping)
 * - Spotify Web Playback SDK ("Kiki (Mesa)") com ducking + modo dançando
 * - Screen Wake Lock para o Android antigo não apagar na mesa
 */
(function () {
  "use strict";

  const WAKE_WORD_REGEX =
    /\b(?:kiki|quiqui|quique|kike|kick|ki\s*ki|que\s+que|qui\s+que|que\s+qui)\b/i;
  const INTERRUPT_WORD_REGEX =
    /\b(?:pode\s+parar|kiki\s+para|para\s+kiki|sil[eê]ncio|chega|t[aá]\s+bom|beleza|entendi)\b/i;

  const $ = (id) => document.getElementById(id);
  const desktopApi = window.kikiDesktop && window.kikiDesktop.isDesktop ? window.kikiDesktop : null;
  if (desktopApi) {
    document.documentElement.classList.add("desktop-mode");
    document.body.classList.add("desktop-mode");
    desktopApi.setExpanded?.(false);
  }
  const faceShell = $("face-shell");
  const canvas = $("kiki-canvas");
  const mochiOverlay = $("mochi-overlay");
  const mochiImg = $("mochi-gif");
  const sleepBlackout = $("sleep-blackout");
  const subtitleBar = $("subtitle-bar");
  const subtitleText = $("subtitle-text");
  const btnMenu = $("btn-menu");
  const btnCloseDrawer = $("btn-close-drawer");
  const drawer = $("drawer");

  const lblStatus = $("lbl-status");
  const statusDot = $("status-dot");
  const lblPassive = $("lbl-passive");
  const lblPowerBtn = $("lbl-power-btn");
  const lblMochiCount = $("lbl-mochi-count");
  const lblScaleInfo = $("lbl-scale-info");
  const lblSpotifyMini = $("lbl-spotify-mini");
  const badgeSpotify = $("badge-spotify");
  const btnSpotifyLink = $("btn-spotify-link");
  const lblGooglePessoal = $("lbl-google-pessoal");
  const badgeGooglePessoal = $("badge-google-pessoal");
  const btnGooglePessoalLink = $("btn-google-pessoal-link");
  const lblGoogleFaculdade = $("lbl-google-faculdade");
  const badgeGoogleFaculdade = $("badge-google-faculdade");
  const btnGoogleFaculdadeLink = $("btn-google-faculdade-link");
  const badgeGps = $("badge-gps");
  const lblHomeMini = $("lbl-home-mini");
  const badgeHome = $("badge-home");
  const lblGpsSub = $("lbl-gps-sub");
  const chatEmpty = $("chat-empty");

  const btnWake = $("btn-wake");
  const btnListen = $("btn-listen");
  const btnTalk = $("btn-talk");
  const btnInterrupt = $("btn-interrupt");
  const btnSleep = $("btn-sleep");
  const btnFullscreen = $("btn-fullscreen");
  const btnFrameToggle = $("btn-frame-toggle");
  const btnNextScaleGif = $("btn-next-scale-gif");
  const btnToggleSubtitles = $("btn-toggle-subtitles");
  const btnToggleTalk = $("btn-toggle-talk");
  const btnToggleScreen = $("btn-toggle-screen");
  const btnLocation = $("btn-location");
  const btnVoiceTeach = $("btn-voice-teach");
  const chatBox = $("chat-box");
  const txtMsg = $("txt-msg");
  const btnSend = $("btn-send");
  const exprGrid = $("expr-grid");
  const vmodeBtns = document.querySelectorAll(".vmode-btn");
  const tabBtns = document.querySelectorAll(".tab-btn");
  const sceneBtns = document.querySelectorAll(".scene-btn");

  const STATE_LABELS = {
    sleeping: "Dormindo",
    standby: "Pronta",
    listening: "Ouvindo",
    thinking: "Pensando",
    speaking: "Falando",
    error: "Reconectando",
  };

  const EXPR_LABELS_PT = {
    neutral: "Neutra",
    happy: "Feliz",
    laughing: "Rindo",
    loving: "Apaixonada",
    kissy: "Carinho",
    cool: "Estilosa",
    curious: "Curiosa",
    focused: "Focada",
    surprised: "Surpresa",
    shocked: "Chocada",
    confused: "Confusa",
    embarrassed: "Tímida",
    silly: "Zoeira",
    winking: "Piscando",
    sad: "Triste",
    crying: "Chorando",
    angry: "Brava",
    furious: "Furiosa",
    tired: "Cansada",
    yawn: "Bocejo",
    sleeping: "Dormindo",
    dizzy: "Tonta",
    eyeroll: "Revirando olhos",
    dancing: "Música",
  };

  function setConnBadge(el, tone, label) {
    if (!el) return;
    el.className = tone ? `conn-badge ${tone}` : "conn-badge";
    el.textContent = label;
  }

  function setCloudConnectedUi(isOnline) {
    if (!isOnline && statusDot) {
      statusDot.classList.remove("online", "active");
      statusDot.classList.add("offline");
    }
  }

  function updateStatusBadge(state) {
    lblStatus.textContent = STATE_LABELS[state] || state;
    if (!statusDot) return;
    statusDot.classList.remove("online", "active", "offline");
    if (state === "error") {
      statusDot.classList.add("offline");
      setCloudConnectedUi(false);
      return;
    }
    setCloudConnectedUi(true);
    if (state === "standby" || state === "sleeping") statusDot.classList.add("online");
    else if (state === "listening" || state === "thinking" || state === "speaking") {
      statusDot.classList.add("active");
    }
  }

  // Motor Vetorial 60 FPS
  const face = new window.KikiFaceEngine(canvas);
  face.start();

  // Estado da aplicação
  let ws = null;
  let wsPingTimer = null;
  let wsReconnectTimer = null;
  let wsFailures = 0;
  let wsLastMessageAt = 0;
  let pendingTexts = []; // mensagens digitadas sem conexão, enviadas quando ela voltar
  let shouldStayAwake = false;
  let currentState = "sleeping";
  let followUpWindowMs = 8000;
  let standbyTimeoutMs = 5 * 60_000;
  let followUpEndAt = 0;
  let followUpRaf = null;
  let lastAssistantText = "";
  let visualMode = "hybrid"; // "hybrid" | "vector" | "mochi"
  let subtitlesEnabled = false;
  let subtitleTimer = null;
  let wakeWordDebounceTimer = null;
  let kikiVolume = 1.0;

  // Áudio TTS + Web Audio API (volume firme desde o 1º ms + AnalyserNode pro lip-sync)
  let currentAudio = null;
  let currentBufferSource = null;
  let currentUtterance = null;
  let playbackAudioCtx = null;
  let playbackGain = null;
  let playbackAnalyser = null;
  let lipSyncRaf = null;

  // Microfone / VAD / Escuta passiva
  let mediaStream = null;
  let micRequest = null; // { generation, promise } do pedido de microfone em andamento
  let micGeneration = 0; // muda sempre que o microfone é liberado, invalidando pedidos antigos
  let micAudioCtx = null;
  let micAnalyser = null;
  let mediaRecorder = null;
  let recordedChunks = [];
  let isRecording = false;
  let cancelRecordingOnStop = false;
  let speechDetectedInTurn = false;
  let vadInterval = null;
  let recordingStartedAt = 0;
  let lastLoudAt = 0;

  // Dentro do app Android o reconhecimento do navegador existe, mas não funciona
  const androidApp = /\bKikiAndroid\//.test(navigator.userAgent);
  const SpeechRecognitionAPI = androidApp
    ? undefined
    : window.SpeechRecognition || window.webkitSpeechRecognition;
  // O app oferece `setLight` quando sabe acionar a luz do quarto por Bluetooth
  const phoneLight =
    androidApp && window.KikiAndroid?.canControlLight?.() ? window.KikiAndroid : null;
  // O app ouve "Kiki" por fora da página, até com a tela apagada, e cuida de quando ela apaga
  const androidWake =
    androidApp && typeof window.KikiAndroid?.setWakeMode === "function" ? window.KikiAndroid : null;
  /** Quem escuta "Kiki" sem depender do navegador: o app do PC ou o do celular. */
  const wakeEngine = desktopApi || androidWake;
  const voiceId = window.KikiVoiceId;
  let voiceIdReady = false; // os arquivos do modelo existem neste servidor
  let voiceMode = null; // "off" | "recognize" | "owner_only"; nulo = o servidor ainda não disse
  let voiceCheckId = 0;
  let voiceLesson = null; // AbortController enquanto ele ensina a voz
  /** O app chama com `error` vazio quando a lâmpada confirmou, ou com o motivo da falha. */
  function sendLightResult(requestId, error) {
    sendWs({ type: "light_command_result", requestId, ok: !error, ...(error ? { error } : {}) });
  }
  if (phoneLight) window.kikiLightResult = sendLightResult;
  // Sem como ouvir "Kiki", a tela mostra um botão para falar
  const needsTalkButton = !desktopApi && !SpeechRecognitionAPI;
  const canKeepScreenOn = typeof window.KikiAndroid?.setKeepScreenOn === "function";
  let passiveRecognition = null;
  let passiveActive = false;
  let passiveWakeCooldownUntil = 0;
  // Reconhecimento do navegador: para de insistir sem permissão e espaça falhas de rede
  const RECOGNITION_BASE_DELAY_MS = 250;
  const RECOGNITION_MAX_DELAY_MS = 30_000;
  let recognitionBlocked = false;
  let recognitionDelayMs = RECOGNITION_BASE_DELAY_MS;

  // Catálogo e escalas de GIFs do Mochi (standby)
  let mochiCatalog = { available: false, total: 0, scales: [], idlePool: [] };
  let currentScaleIdx = 0;
  let currentStepIdx = 0;
  let lastScaleTapAt = 0;
  const MOCHI_FALLBACK_MS = 4600; // se não der para ler a duração do GIF
  const MOCHI_LAST_FRAME_MS = 300; // respiro no último quadro antes de voltar ao rosto
  let mochiHideTimer = null;
  let mochiIdleTimer = null;
  let mochiVisible = false;
  let mochiShowId = 0;
  let mochiObjectUrl = null;
  const mochiBlobs = new Map(); // GIFs já baixados nesta sessão e sua duração (uns 2 MB no total)

  // Contagem regressiva de sono (-10s tired -> -5s yawn -> 0s sleeping -> +30s tela preta OLED)
  const SLEEP_BLACKOUT_DELAY_MS = 30_000;
  let sleepWarnTiredTimer = null;
  let sleepWarnYawnTimer = null;
  let sleepBlackoutTimer = null;
  let blackoutPauseTimer = null;
  let desktopNapTimer = null;

  // Reações físicas universais (tonta, cafuné, spam de cliques)
  // Carinho é devagar; tonta é rápido e por mais tempo. A velocidade separa os dois gestos.
  const FAST_FACES_PER_S = 2.4; // larguras do rosto por segundo
  const SHAKE_MS = 1400;
  const SHAKE_MIN_MS = 1200;
  const SHAKE_FLIPS = 7;
  const PET_MIN_MS = 250;
  const DIZZY_MS = 2800;
  let lastPointerX = null; // nulo = o ponteiro acabou de chegar
  let flipX = 0; // onde contamos a última mudança de direção
  let lastPointerDir = 0;
  let shakeFlips = [];
  let pointerSteps = []; // quanto o ponteiro andou há pouco: { at, faces }
  let dizzyUntil = 0;
  let petActive = false;
  let petPrevX = 0;
  let petPrevY = 0;
  let petDistance = 0;
  let petStartedAt = 0;
  let petStage = 0; // 0 = nenhum, 1 = só olhos (kissy), 2 = apaixonada (loving)
  let petTriggeredThisDrag = false;
  let petLastAt = 0;
  let dragDistance = 0; // quanto o ponteiro andou desde que apertou: arrastar não é tocar
  let gestureReactionUntil = 0; // até quando a reação a um gesto (tonta, cafuné) está no rosto
  let lastInteractionAt = 0;
  const IDLE_AFTER_INTERACTION_MS = 10_000;
  let rapidClicks = [];
  let lastStageClickAt = 0;
  let pokeStage = 0; // 0 = normal, 1 = angry, 2 = furious, 3 = crying
  let pokeStageClicks = 0;
  let pokeStageEnteredAt = 0;
  let lastPokeStageAt = 0;
  let wakeLockSentinel = null;
  let smoothedVoiceEnv = 0;

  // Spotify Web Playback SDK ("Kiki (Mesa)") + sincronização com PC/celular
  let spotifyPlayer = null;
  let spotifyPlayerReady = false;
  let spotifyPlayerIsPlaying = false;
  let externalSpotifyIsPlaying = false;
  let spotifyPollTimer = null;
  let spotifyPausedForConversation = false;
  let spotifyIsDucked = false;
  let spotifyPreDuckVolume = 0.75;
  let spotifyDuckTargetVol = 0.12;
  let spotifySdkLoaded = false;

  function isAnyMusicPlaying() {
    return spotifyPlayerIsPlaying || externalSpotifyIsPlaying;
  }

  function applyMusicFaceState() {
    const playing = isAnyMusicPlaying();
    face.setMusicPlaying(playing);
    if (playing && currentState === "standby") {
      hideMochiGif();
    }
  }

  // =========================================================================
  // Utilitários de UI, Legendas e Wake Lock
  // =========================================================================

  const REPLY_TIMEOUT_MS = 6000;
  const MAX_UPLOAD_MS = 30_000;
  const CONVERSATION_MESSAGES = new Set(["user_audio", "user_text", "listen_stop", "interrupt"]);
  let replyTimer = null;

  function sendWs(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(payload));
    if (!CONVERSATION_MESSAGES.has(payload.type)) return;
    // O ping sempre tem resposta: o silêncio mostra que a conexão morreu no meio da conversa
    ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
    expectReply(ws, Date.now());
  }

  function expectReply(socket, sentAt) {
    clearTimeout(replyTimer);
    replyTimer = setTimeout(() => {
      if (ws !== socket || wsLastMessageAt >= sentAt) return;
      const uploading = socket.bufferedAmount > 0 && Date.now() - sentAt < MAX_UPLOAD_MS;
      if (uploading) expectReply(socket, sentAt);
      else dropConnection();
    }, REPLY_TIMEOUT_MS);
  }

  /** Tempo de leitura confortável: entre 4 e 20 segundos conforme o tamanho do texto. */
  function readingTimeMs(text) {
    return Math.min(20_000, Math.max(4000, 1500 + text.length * 65));
  }

  /** Texto da conversa: só aparece com as legendas ligadas. */
  function showSubtitle(text, durationMs) {
    if (subtitlesEnabled) showNotice(text, durationMs);
  }

  /** Avisos e erros: aparecem sempre, mesmo com as legendas desligadas. */
  function showNotice(text, durationMs = 6000) {
    if (!text) return;
    clearTimeout(subtitleTimer);
    subtitleText.textContent = text;
    subtitleBar.classList.add("visible");
    subtitleTimer = setTimeout(() => {
      subtitleBar.classList.remove("visible");
    }, durationMs);
  }

  const MAX_CHAT_MESSAGES = 200;
  function appendChat(who, text) {
    if (chatEmpty) chatEmpty.style.display = "none";
    const div = document.createElement("div");
    div.className = `chat-msg ${who}`;
    div.textContent = text;
    chatBox.appendChild(div);
    const messages = chatBox.querySelectorAll(".chat-msg");
    if (messages.length > MAX_CHAT_MESSAGES) messages[0].remove();
    chatBox.scrollTop = chatBox.scrollHeight;
  }

  async function requestWakeLock() {
    if (androidWake || !("wakeLock" in navigator) || wakeLockSentinel) return;
    try {
      wakeLockSentinel = await navigator.wakeLock.request("screen");
      wakeLockSentinel.addEventListener("release", () => {
        wakeLockSentinel = null;
      });
    } catch {}
  }

  function releaseWakeLock() {
    if (wakeLockSentinel) {
      wakeLockSentinel.release().catch(() => {});
      wakeLockSentinel = null;
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && currentState !== "sleeping") {
      requestWakeLock();
    }
    // Minimizou o app do celular no meio da escuta: solta o microfone na hora
    if (androidApp && document.visibilityState === "hidden" && currentState === "listening") {
      stopRecording(true);
      releaseMediaStreamOnly();
      sendWs({ type: "listen_stop", reason: "tap_cancel" });
    }
  });

  // =========================================================================
  // Escalas de GIFs do Mochi (Standby: Contato em Escala + Ocioso Aleatório)
  // =========================================================================

  async function loadMochiCatalog() {
    try {
      const res = await fetch("/api/mochi-gifs");
      if (!res.ok) return;
      mochiCatalog = await res.json();
      lblMochiCount.textContent =
        mochiCatalog.total > 0
          ? `${mochiCatalog.total} reações em GIF`
          : "Modo 100% vetorial";
    } catch {}
  }

  /** Tempo de uma volta completa do GIF, somando a duração de cada quadro (0 se não der para ler). */
  function readGifDurationMs(bytes) {
    const colorTableSize = (flags) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);
    let pos = 13 + colorTableSize(bytes[10]);
    let total = 0;
    while (pos < bytes.length) {
      if (bytes[pos] === 0x21) {
        if (bytes[pos + 1] === 0xf9) {
          const delay = (bytes[pos + 4] | (bytes[pos + 5] << 8)) * 10;
          total += delay <= 10 ? 100 : delay; // os navegadores trocam atrasos de até 10 ms por 100 ms
        }
        pos += 2;
      } else if (bytes[pos] === 0x2c) {
        pos += 11 + colorTableSize(bytes[pos + 9]);
      } else {
        break;
      }
      while (bytes[pos]) pos += bytes[pos] + 1; // pula os blocos de dados
      pos += 1;
    }
    return total;
  }

  async function loadMochiGif(filename) {
    const cached = mochiBlobs.get(filename);
    if (cached) return cached;
    const res = await fetch(`/api/mochi-gifs/${encodeURIComponent(filename)}`);
    if (!res.ok) throw new Error(`GIF ${filename}: HTTP ${res.status}`);
    const blob = await res.blob();
    const durationMs = readGifDurationMs(new Uint8Array(await blob.arrayBuffer()));
    const gif = { blob, durationMs: durationMs || MOCHI_FALLBACK_MS };
    mochiBlobs.set(filename, gif);
    return gif;
  }

  /** Mostra o GIF até o fim e devolve quanto tempo ele dura (0 se não chegou a aparecer). */
  async function showMochiGif(filename, infoLabel = "", keepOpen = false) {
    if (!filename) return 0;
    clearTimeout(mochiHideTimer);
    mochiHideTimer = null;
    mochiVisible = true;
    mochiShowId += 1;
    const showId = mochiShowId;
    let durationMs = 0;
    try {
      const gif = await loadMochiGif(filename);
      if (showId !== mochiShowId) return 0;
      durationMs = gif.durationMs;
      // Um endereço novo a cada exibição recomeça a animação do primeiro quadro, sem baixar de novo
      const previousUrl = mochiObjectUrl;
      mochiObjectUrl = URL.createObjectURL(gif.blob);
      mochiImg.src = mochiObjectUrl;
      if (previousUrl) URL.revokeObjectURL(previousUrl);
      await mochiImg.decode();
    } catch {
      if (showId === mochiShowId) hideMochiGif();
      return 0;
    }
    if (showId !== mochiShowId) return 0;
    mochiOverlay.classList.add("visible");
    if (infoLabel) {
      lblScaleInfo.textContent = infoLabel;
    }
    if (!keepOpen) {
      mochiHideTimer = setTimeout(hideMochiGif, durationMs + MOCHI_LAST_FRAME_MS);
    }
    return durationMs;
  }

  /** Um GIF com hora para acabar está na tela: o sono espera ele terminar. */
  function isMochiGifPlaying() {
    return mochiHideTimer !== null;
  }

  function hideMochiGif() {
    clearTimeout(mochiHideTimer);
    mochiHideTimer = null;
    mochiShowId += 1; // descarta um GIF que ainda esteja carregando
    mochiVisible = false;
    mochiOverlay.classList.remove("visible");
  }

  /** Dormindo de verdade ou só cochilando no PC (olhos fechados, mas ainda ouvindo "Kiki"). */
  function isAsleep() {
    return face.assistantState === "sleeping";
  }

  /** Toque durante o cochilo no PC: abre os olhos sem brincar; a brincadeira fica para o próximo toque. */
  function wakeFromNap() {
    hideMochiGif();
    face.setState("standby");
    scheduleSleepCountdown();
    scheduleIdleRandomGif();
  }

  function clearIdleGifTimer() {
    clearTimeout(mochiIdleTimer);
    mochiIdleTimer = null;
  }

  function scheduleIdleRandomGif() {
    clearIdleGifTimer();
    if (
      currentState !== "standby" ||
      isAsleep() ||
      visualMode === "vector" ||
      !mochiCatalog.available ||
      isAnyMusicPlaying()
    ) {
      return;
    }
    // Entre 22s e 34s sem ninguém mexer em standby -> solta 1 GIF aleatório espontâneo!
    const delay = 22_000 + Math.random() * 12_000;
    mochiIdleTimer = setTimeout(() => {
      const interacting =
        petActive || Date.now() - lastInteractionAt < IDLE_AFTER_INTERACTION_MS;
      if (currentState !== "standby" || mochiVisible || interacting || isAnyMusicPlaying()) {
        scheduleIdleRandomGif();
        return;
      }
      const pool = mochiCatalog.idlePool || [];
      if (pool.length > 0) {
        const pick = pool[Math.floor(Math.random() * pool.length)];
        showMochiGif(pick, `Ociosa em standby: ${pick.replace(".gif", "")}`);
      }
      scheduleIdleRandomGif();
    }, delay);
  }

  /**
   * Avança 1 degrau na escala de GIFs do Mochi quando o usuário toca em standby.
   * Ao concluir uma escala, avança automaticamente para a próxima lista!
   */
  function triggerNextScaleReaction() {
    const now = Date.now();
    // Se ficou mais de 9s sem tocar e já avançou bastante, começa a próxima escala
    if (now - lastScaleTapAt > 9_000 && currentStepIdx > 0) {
      currentScaleIdx = (currentScaleIdx + 1) % Math.max(1, mochiCatalog.scales.length);
      currentStepIdx = 0;
    }
    lastScaleTapAt = now;

    if (visualMode !== "vector" && mochiCatalog.available && mochiCatalog.scales.length > 0) {
      // A escala vetorial usa os mesmos índices e pode ter ido além do que há em GIFs
      currentScaleIdx %= mochiCatalog.scales.length;
      const scale = mochiCatalog.scales[currentScaleIdx];
      currentStepIdx %= scale.files.length;
      const file = scale.files[currentStepIdx];
      const stepNum = currentStepIdx + 1;
      const totalInScale = scale.files.length;

      showMochiGif(
        file,
        `Escala "${scale.label}" (${stepNum}/${totalInScale}): ${file.replace(".gif", "")}`,
        visualMode === "mochi",
      ).then((durationMs) => {
        lastScaleTapAt += durationMs; // os 9s para trocar de escala contam a partir do fim do GIF
      });

      currentStepIdx += 1;
      if (currentStepIdx >= scale.files.length) {
        currentStepIdx = 0;
        currentScaleIdx = (currentScaleIdx + 1) % mochiCatalog.scales.length;
      }
      scheduleIdleRandomGif();
      return;
    }

    // Fallback vetorial caso esteja no modo "Só Vetorial" ou sem GIFs
    const vectorScales = [
      ["happy", "laughing", "loving", "kissy"],
      ["confused", "angry", "furious", "embarrassed"],
      ["surprised", "shocked", "silly", "cool"],
      ["winking", "eyeroll", "yawn", "dancing"],
    ];
    const vScale = vectorScales[currentScaleIdx % vectorScales.length];
    const expr = vScale[currentStepIdx % vScale.length];
    face.setTemporaryExpression(expr, 3000);
    lblScaleInfo.textContent = `Escala Vetorial: ${expr}`;

    currentStepIdx += 1;
    if (currentStepIdx >= vScale.length) {
      currentStepIdx = 0;
      currentScaleIdx = (currentScaleIdx + 1) % vectorScales.length;
    }
  }

  // =========================================================================
  // Contagem Regressiva de Sono (-10s tired -> -5s yawn -> 0s sleeping)
  // =========================================================================

  function cancelSleepBlackout() {
    clearTimeout(sleepBlackoutTimer);
    sleepBlackoutTimer = null;
    setBlackout(false);
  }

  function setBlackout(active) {
    clearTimeout(blackoutPauseTimer);
    sleepBlackout?.classList.toggle("active", active);
    document.body.classList.toggle("blackout", active);
    if (active) {
      // Espera a tela terminar de escurecer (1,5s) antes de parar de desenhar o rosto
      blackoutPauseTimer = setTimeout(() => face.setPaused(true), 1600);
    } else {
      face.setPaused(false);
    }
  }

  function startSleepBlackoutTimer() {
    cancelSleepBlackout();
    // No PC Desktop ela fica sempre visível e pronta para ouvir "Kiki" — sem apagar a tela!
    if (desktopApi || currentState !== "sleeping") return;
    sleepBlackoutTimer = setTimeout(() => {
      if (currentState === "sleeping") setBlackout(true);
    }, SLEEP_BLACKOUT_DELAY_MS);
  }

  function clearSleepCountdownTimers() {
    clearTimeout(sleepWarnTiredTimer);
    clearTimeout(sleepWarnYawnTimer);
    clearTimeout(desktopNapTimer);
    sleepWarnTiredTimer = null;
    sleepWarnYawnTimer = null;
  }

  function scheduleSleepCountdown() {
    clearSleepCountdownTimers();
    if (currentState !== "standby" || standbyTimeoutMs < 15_000) return;

    sleepWarnTiredTimer = setTimeout(() => {
      if (currentState === "standby" && !isMochiGifPlaying()) {
        hideMochiGif();
        face.setTemporaryExpression("tired", 5_200);
      }
    }, Math.max(1000, standbyTimeoutMs - 10_000));

    sleepWarnYawnTimer = setTimeout(() => {
      if (currentState === "standby") {
        if (!isMochiGifPlaying()) {
          hideMochiGif();
          face.setTemporaryExpression("yawn", 5_200);
        }
        // No PC Desktop e no app Android, após o bocejo ela fecha os olhinhos (cochilo visual),
        // mas permanece 100% em standby ouvindo "Kiki" sem exigir toque para acordar!
        if (wakeEngine) {
          desktopNapTimer = setTimeout(() => {
            if (currentState === "standby") {
              if (!isMochiGifPlaying()) hideMochiGif();
              clearIdleGifTimer();
              face.setState("sleeping", "tired");
            }
          }, 5_000);
        }
      }
    }, Math.max(2000, standbyTimeoutMs - 5_000));
  }

  // =========================================================================
  // Reações Físicas Universais (Tonta @ @, Cafuné e Spam de Cutucadas)
  // =========================================================================

  /** Reação do rosto a um gesto: enquanto ela dura, nenhum GIF entra por cima. */
  function reactToGesture(expr, durationMs) {
    hideMochiGif();
    face.setTemporaryExpression(expr, durationMs);
    lastInteractionAt = Date.now();
    gestureReactionUntil = lastInteractionAt + durationMs;
  }

  function triggerDizzyUniversal() {
    if (isAsleep()) return;
    dizzyUntil = Date.now() + DIZZY_MS;
    shakeFlips = [];
    pointerSteps = [];
    petStage = 0;
    petDistance = 0;
    petStartedAt = 0;
    petTriggeredThisDrag = true; // soltar o dedo não conta como toque
    reactToGesture("dizzy", DIZZY_MS);
    lblScaleInfo.textContent = "Tonta! (@ @)";
  }

  /** Velocidade média do ponteiro, em larguras do rosto por segundo. */
  function pointerSpeed(now, windowMs) {
    const steps = pointerSteps.filter((step) => now - step.at < windowMs);
    if (steps.length === 0) return 0;
    const elapsed = Math.max(120, now - steps[0].at);
    return (steps.reduce((sum, step) => sum + step.faces, 0) * 1000) / elapsed;
  }

  function handlePointerMove(e) {
    const rect = faceShell.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    face.setPointer((relX - 0.5) * 2.2, (relY - 0.5) * 2.2, true);
    const now = Date.now();
    lastInteractionAt = now;
    if (lastPointerX === null) lastPointerX = flipX = e.clientX;
    pointerSteps = pointerSteps.filter((step) => now - step.at < SHAKE_MS);
    pointerSteps.push({ at: now, faces: Math.abs(e.clientX - lastPointerX) / rect.width });
    lastPointerX = e.clientX;

    // 1. Vaivém bem rápido, sem parar -> Tonta!
    const dx = e.clientX - flipX;
    if (Math.abs(dx) > 22) {
      const dir = dx > 0 ? 1 : -1;
      if (lastPointerDir !== 0 && dir !== lastPointerDir) shakeFlips.push(now);
      lastPointerDir = dir;
      flipX = e.clientX;
      shakeFlips = shakeFlips.filter((ts) => now - ts < SHAKE_MS);
      if (
        now > dizzyUntil &&
        shakeFlips.length >= SHAKE_FLIPS &&
        now - pointerSteps[0].at >= SHAKE_MIN_MS &&
        pointerSpeed(now, SHAKE_MS) >= FAST_FACES_PER_S
      ) {
        triggerDizzyUniversal();
      }
    }

    // 2. Detecção universal de "Cafuné" (arrastar devagar na parte superior da carinha):
    //    Começa só com os olhinhos felizes (kissy) -> se continuar fazendo carinho por ~1.5s, fica apaixonada (loving)!
    if (petActive) {
      const stepDist = Math.abs(e.clientX - petPrevX);
      dragDistance += Math.hypot(e.clientX - petPrevX, e.clientY - petPrevY);
      petPrevX = e.clientX;
      petPrevY = e.clientY;

      const gentle = now > dizzyUntil && pointerSpeed(now, 400) < FAST_FACES_PER_S;
      if (relY < 0.48 && stepDist > 0 && gentle) {
        petDistance += stepDist;
        if (isAsleep()) return; // dormindo não reage a carinho
        if (petStartedAt === 0 && petDistance >= 20) {
          petStartedAt = now;
        }

        const pettingDuration = petStartedAt > 0 ? now - petStartedAt : 0;

        // Estágio 1: começou o carinho (~65px) -> mostra só os olhinhos felizes curtindo (kissy)
        if (petStage === 0 && petDistance >= 65 && pettingDuration >= PET_MIN_MS) {
          petStage = 1;
          pokeStage = 0;
          pokeStageClicks = 0;
          rapidClicks = [];
          petTriggeredThisDrag = true;
          petLastAt = now;
          reactToGesture("kissy", 2800);
          lblScaleInfo.textContent = "Cafuné: curtindo...";
        } else if (petStage === 1) {
          // Enquanto continua fazendo carinho, mantém os olhinhos e observa se passou o tempinho pra apaixonar
          if (pettingDuration >= 1500 && petDistance >= 220) {
            petStage = 2;
            petLastAt = now;
            reactToGesture("loving", 3400);
            lblScaleInfo.textContent = "Cafuné: apaixonada!";
          } else {
            reactToGesture("kissy", 2400);
          }
        } else if (petStage === 2) {
          // Continua apaixonada enquanto o carinho segue
          petLastAt = now;
          reactToGesture("loving", 3200);
        }
      }
    }
  }

  faceShell.addEventListener("pointerdown", (e) => {
    petActive = true;
    petPrevX = e.clientX;
    petPrevY = e.clientY;
    dragDistance = 0;
    lastInteractionAt = Date.now();
    petDistance = 0;
    petStartedAt = 0;
    // Se já estava recebendo carinho há menos de 3.5s, permite continuar evoluindo direto
    petStage = Date.now() - petLastAt < 3500 ? Math.min(petStage, 1) : 0;
    petTriggeredThisDrag = false;
    lastPointerX = flipX = e.clientX;
  });

  faceShell.addEventListener("pointermove", handlePointerMove);

  window.addEventListener("pointerup", () => {
    petActive = false;
  });

  faceShell.addEventListener("pointerleave", () => {
    face.setPointer(0, 0, false);
    petActive = false;
    lastPointerX = null;
  });

  // Acelerômetro do celular: um tranco só não basta, precisa chacoalhar de verdade
  const JOLT = 22; // m/s², já com a gravidade (parado é 9,8)
  const JOLT_GAP_MS = 90;
  const JOLTS = 5;
  const JOLTS_MS = 1600;
  let jolts = [];
  window.addEventListener("devicemotion", (ev) => {
    const acc = ev.accelerationIncludingGravity;
    if (!acc) return;
    const mag = Math.sqrt(
      (acc.x || 0) ** 2 + (acc.y || 0) ** 2 + (acc.z || 0) ** 2,
    );
    const now = Date.now();
    if (mag < JOLT || now < dizzyUntil || now - (jolts.at(-1) ?? 0) < JOLT_GAP_MS) return;
    jolts = [...jolts.filter((ts) => now - ts < JOLTS_MS), now];
    if (jolts.length < JOLTS) return;
    jolts = [];
    triggerDizzyUniversal();
  });

  // Clique principal na carinha da Kiki
  faceShell.addEventListener("click", async () => {
    const dragged = dragDistance > 24;
    dragDistance = 0;
    // Se o gesto foi um cafuné (arrasto), não dispara o clique de GIF junto!
    if (petTriggeredThisDrag || petDistance > 24) {
      petTriggeredThisDrag = false;
      petDistance = 0;
      return;
    }

    if (currentState === "sleeping") {
      cancelSleepBlackout();
      await wakeKikiAction();
      return;
    }

    if (currentState === "speaking" || currentState === "thinking") {
      stopAudioPlayback();
      sendWs({ type: "interrupt" });
      return;
    }

    if (currentState === "listening") {
      if (speechDetectedInTurn) {
        stopRecording(false);
      } else {
        stopRecording(true);
        sendWs({ type: "listen_stop", reason: "tap_cancel" });
      }
      return;
    }

    if (currentState === "standby") {
      if (isAsleep()) {
        wakeFromNap();
        return;
      }

      // Arrastou, ou ela ainda está reagindo a um gesto: não solta GIF no meio
      if (dragged || Date.now() < gestureReactionUntil) return;

      // Verifica spam rápido de cutucadas: angry -> furious -> crying (sem disparar GIFs por cima!)
      const now = Date.now();
      const sincePrevClick = now - lastStageClickAt;
      lastStageClickAt = now;

      if (pokeStage > 0 && now - lastPokeStageAt > 5000) {
        pokeStage = 0;
        pokeStageClicks = 0;
        pokeStageEnteredAt = 0;
      }

      // Enquanto estiver irritada/furiosa/chorando, cliques extras só escalam/mantêm a reação (zero GIF!)
      // Cada estágio fica visível por um tempo mínimo (~1.8s–2s) para dar tempo de curtir cada carinha!
      if (pokeStage > 0) {
        pokeStageClicks += 1;
        lastPokeStageAt = now;
        const timeInStage = now - pokeStageEnteredAt;
        hideMochiGif();

        if (pokeStage === 1) {
          if (pokeStageClicks >= 3 && timeInStage >= 1800) {
            pokeStage = 2;
            pokeStageClicks = 0;
            pokeStageEnteredAt = now;
            face.setTemporaryExpression("furious", 4000);
            lblScaleInfo.textContent = "Furiosa de tanta cutucada!";
          } else {
            face.setTemporaryExpression("angry", 3400);
            lblScaleInfo.textContent = "Ei, para de cutucar!";
          }
          return;
        }

        if (pokeStage === 2) {
          if (pokeStageClicks >= 5 && timeInStage >= 4000) {
            pokeStage = 3;
            pokeStageClicks = 0;
            pokeStageEnteredAt = now;
            face.setTemporaryExpression("crying", 5000);
            lblScaleInfo.textContent = "Aaah, você fez a Kiki chorar!";
          } else {
            face.setTemporaryExpression("furious", 5000);
            lblScaleInfo.textContent = "Furiosa de tanta cutucada!";
          }
          return;
        }

        // pokeStage === 3 (chorando): continua chorando sem trocar pra GIF até acalmar ou fazer carinho
        face.setTemporaryExpression("crying", 5000);
        lblScaleInfo.textContent = "Aaah, você fez a Kiki chorar!";
        return;
      }

      // Contagem para entrar no estado irritado (4 cliques rápidos em 1.8s)
      rapidClicks.push(now);
      rapidClicks = rapidClicks.filter((ts) => now - ts < 1800);

      if (rapidClicks.length >= 4) {
        pokeStage = 1;
        pokeStageClicks = 0;
        pokeStageEnteredAt = now;
        lastPokeStageAt = now;
        rapidClicks = [];
        hideMochiGif();
        face.setTemporaryExpression("angry", 3400);
        lblScaleInfo.textContent = "Ei, para de cutucar!";
        return;
      }

      // Se o usuário está clicando freneticamente (< 380ms entre cliques), não fica trocando vários GIFs
      if (sincePrevClick < 380) {
        return;
      }

      // Clique normal e calmo em standby -> avança na escala de GIFs do Mochi!
      triggerNextScaleReaction();
    }
  });

  // =========================================================================
  // Pipeline de Voz: Áudio TTS com Lip-Sync Real + Microfone VAD + Wake Word
  // =========================================================================

  function stopLipSync() {
    if (lipSyncRaf) {
      cancelAnimationFrame(lipSyncRaf);
      lipSyncRaf = null;
    }
    smoothedVoiceEnv = 0;
    face.setVoiceLevel(0);
  }

  function ensurePlaybackAudioCtx() {
    if (!playbackAudioCtx) {
      playbackAudioCtx = new AudioContext();
      playbackGain = playbackAudioCtx.createGain();
      playbackGain.gain.value = kikiVolume;
      playbackAnalyser = playbackAudioCtx.createAnalyser();
      playbackAnalyser.fftSize = 256;
      playbackAnalyser.smoothingTimeConstant = 0.65;
      playbackGain.connect(playbackAnalyser);
      playbackAnalyser.connect(playbackAudioCtx.destination);
    }
    return playbackAudioCtx;
  }

  /**
   * Envelope follower de sílabas (Noise Gate + Attack rápido / Release suave):
   * elimina tremores de 60Hz e faz a boca abrir nas vogais e fechar nas pausas!
   */
  function startLipSyncLoop() {
    stopLipSync();
    if (!playbackAnalyser) return;
    playbackAnalyser.smoothingTimeConstant = 0.65;
    const freqBuf = new Uint8Array(playbackAnalyser.frequencyBinCount);

    let lastStepAt = performance.now();
    const step = () => {
      const frames = Math.min(3, (performance.now() - lastStepAt) / (1000 / 60));
      lastStepAt = performance.now();
      const isPlaying =
        Boolean(currentBufferSource) || Boolean(currentAudio && !currentAudio.paused);
      if (!isPlaying) {
        smoothedVoiceEnv = 0;
        face.setVoiceLevel(0);
        return;
      }

      // Usa a faixa vocal humana (~250Hz a 3.2kHz) em vez de waveform bruto -> zero tremor!
      playbackAnalyser.getByteFrequencyData(freqBuf);
      const startBin = 2;
      const endBin = Math.min(freqBuf.length - 1, 24);
      let sum = 0;
      for (let i = startBin; i <= endBin; i++) {
        sum += freqBuf[i];
      }
      const avg = sum / Math.max(1, endBin - startBin + 1) / 255;

      // Noise gate: abaixo de 0.08 fecha a boca nas pausas entre palavras/vírgulas
      const gated = avg < 0.08 ? 0 : Math.min(1, Math.pow((avg - 0.08) / 0.42, 0.78));

      // Attack mais rápido (abre na sílaba) e release suave (fecha fluido sem vibrar)
      const coef = 1 - Math.pow(gated > smoothedVoiceEnv ? 0.66 : 0.84, frames);
      smoothedVoiceEnv += (gated - smoothedVoiceEnv) * coef;

      face.setVoiceLevel(smoothedVoiceEnv < 0.03 ? 0 : smoothedVoiceEnv);
      lipSyncRaf = requestAnimationFrame(step);
    };
    lipSyncRaf = requestAnimationFrame(step);
  }

  function stopAudioPlayback() {
    stopLipSync();
    if (currentBufferSource) {
      try {
        currentBufferSource.onended = null;
        currentBufferSource.stop();
        currentBufferSource.disconnect();
      } catch {}
      currentBufferSource = null;
    }
    if (currentAudio) {
      currentAudio.onended = null;
      currentAudio.onerror = null;
      currentAudio.pause();
      currentAudio = null;
    }
    if ("speechSynthesis" in window) {
      currentUtterance = null; // ignora o onend/onerror da fala que estamos cancelando
      window.speechSynthesis.cancel();
    }
  }

  async function playBase64Audio(base64, mimeType) {
    stopAudioPlayback();
    stopPassiveWakeWord();
    // Garante que o microfone de gravação esteja 100% liberado antes de falar (evita ducking do Windows!)
    releaseMediaStreamOnly();
    hideMochiGif();

    try {
      const ctx = ensurePlaybackAudioCtx();
      if (ctx.state === "suspended") {
        // Sem um toque na tela o navegador pode deixar este pedido pendente para sempre
        await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1000))]);
        if (ctx.state !== "running") throw new Error("áudio bloqueado até tocar na tela");
      }
      if (playbackGain) {
        playbackGain.gain.setValueAtTime(kikiVolume, ctx.currentTime);
      }

      // Decodifica MP3 direto em memória -> volume 100% firme desde a 1ª sílaba (zero fade-in/engasgo!)
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const audioBuffer = await ctx.decodeAudioData(bytes.buffer);
      if (currentState !== "speaking") return;

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(playbackGain);
      currentBufferSource = source;

      source.onended = () => {
        if (currentBufferSource !== source) return;
        currentBufferSource = null;
        stopLipSync();
        stopPassiveWakeWord();
        sendWs({ type: "playback_end" });
      };

      source.start(0);
      startLipSyncLoop();
      startSpeakingInterruptListener();
      return;
    } catch {
      // Fallback via HTMLAudioElement caso o codec/contexto falhe
    }
    if (currentState !== "speaking") return;

    const audio = new Audio(`data:${mimeType};base64,${base64}`);
    audio.volume = kikiVolume;
    currentAudio = audio;

    audio.onplaying = () => {
      startSpeakingInterruptListener();
      const sim = () => {
        if (!currentAudio || currentAudio.paused) return face.setVoiceLevel(0);
        const t = performance.now() / 1000;
        face.setVoiceLevel(0.25 + Math.abs(Math.sin(t * 13)) * 0.6);
        lipSyncRaf = requestAnimationFrame(sim);
      };
      lipSyncRaf = requestAnimationFrame(sim);
    };

    audio.onended = () => {
      stopLipSync();
      currentAudio = null;
      stopPassiveWakeWord();
      sendWs({ type: "playback_end" });
    };

    // onerror e play() costumam falhar juntos: só o primeiro aciona a voz do navegador
    const useBrowserVoice = () => {
      if (currentAudio !== audio) return;
      stopLipSync();
      currentAudio = null;
      speakBrowserFallback(lastAssistantText);
    };
    audio.onerror = useBrowserVoice;
    audio.play().catch(useBrowserVoice);
  }

  function speakBrowserFallback(text) {
    if (currentState !== "speaking") return;
    if (!text || !("speechSynthesis" in window)) {
      sendWs({ type: "playback_end" });
      return;
    }
    stopAudioPlayback();
    stopRecording(true);
    stopPassiveWakeWord();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "pt-BR";
    utter.volume = kikiVolume;
    const finish = () => {
      if (currentUtterance !== utter) return;
      currentUtterance = null;
      if (currentState === "speaking") sendWs({ type: "playback_end" });
    };
    currentUtterance = utter;
    utter.onend = finish;
    utter.onerror = finish;
    window.speechSynthesis.speak(utter);
  }

  /** Abre o microfone uma única vez, mesmo que várias partes peçam ao mesmo tempo. */
  function ensureMicrophone() {
    if (mediaStream) return Promise.resolve(true);
    if (micRequest?.generation === micGeneration) return micRequest.promise;
    const request = { generation: micGeneration, promise: null };
    request.promise = openMicrophone(micGeneration).finally(() => {
      if (micRequest === request) micRequest = null;
    });
    micRequest = request;
    return request.promise;
  }

  async function openMicrophone(generation) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (generation !== micGeneration) {
        // Foi liberado enquanto a permissão abria: não deixa o microfone ligado à toa
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      mediaStream = stream;
      micAudioCtx = new AudioContext();
      const source = micAudioCtx.createMediaStreamSource(mediaStream);
      micAnalyser = micAudioCtx.createAnalyser();
      micAnalyser.fftSize = 512;
      source.connect(micAnalyser);
      return true;
    } catch {
      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
        mediaStream = null;
      }
      return false;
    }
  }

  function releaseMediaStreamOnly() {
    stopRecording(true);
    micGeneration += 1;
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    if (micAudioCtx) {
      micAudioCtx.close().catch(() => {});
      micAudioCtx = null;
      micAnalyser = null;
    }
  }

  // Sem esperar `voiceIdReady`: a primeira fala depois de abrir também precisa ser conferida
  const usesVoiceId = () => voiceId.enrolled && (voiceMode ?? "off") !== "off";

  /** Manda a fala e, se o uso da voz estiver ligado, confere quem falou enquanto a nuvem transcreve. */
  function sendUserAudio(bytes, mimeType) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const checkVoice = usesVoiceId();
    const voiceCheck = ++voiceCheckId;
    sendWs({ type: "user_audio", audioBase64: btoa(binary), mimeType, ...(checkVoice ? { voiceCheck } : {}) });
    if (!checkVoice) return;
    voiceId.identify(bytes.buffer).then((result) => {
      sendWs({ type: "speaker", voiceCheck, who: result.who });
      showVoiceResult(result);
    });
  }

  function getMicRms() {
    if (!micAnalyser) return 0;
    const buf = new Uint8Array(micAnalyser.fftSize);
    micAnalyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / buf.length);
  }

  function pickRecorderMimeType() {
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
    return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";
  }

  async function startRecording(isFollowUp) {
    if (isRecording) return;
    const generation = micGeneration;
    const ok = await ensureMicrophone();
    // A conversa pode ter mudado enquanto o microfone abria
    if (currentState !== "listening" || generation !== micGeneration || isRecording) {
      if (currentState !== "listening") releaseMediaStreamOnly();
      return;
    }
    if (!ok) {
      showNotice("Microfone indisponível — verifique a permissão", 4000);
      sendWs({ type: "listen_stop", reason: "mic_unavailable" });
      return;
    }

    stopPassiveWakeWord();
    hideMochiGif();

    recordedChunks = [];
    cancelRecordingOnStop = false;
    speechDetectedInTurn = false;
    recordingStartedAt = Date.now();
    lastLoudAt = Date.now();

    const mimeType = pickRecorderMimeType();
    mediaRecorder = mimeType
      ? new MediaRecorder(mediaStream, { mimeType })
      : new MediaRecorder(mediaStream);

    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
    };

    mediaRecorder.onstop = async () => {
      clearInterval(vadInterval);
      vadInterval = null;
      isRecording = false;

      const shouldCancel = cancelRecordingOnStop || (!speechDetectedInTurn && isFollowUp);
      if (shouldCancel || recordedChunks.length === 0) {
        if (currentState === "standby") {
          setTimeout(() => startPassiveWakeWord(), 180);
        }
        return;
      }

      const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || "audio/webm" });
      sendUserAudio(new Uint8Array(await blob.arrayBuffer()), blob.type || "audio/webm");
    };

    isRecording = true;
    mediaRecorder.start(200);

    const MIN_SPEECH_THRESHOLD = 0.016;
    const SILENCE_AFTER_SPEECH_MS = 1800;
    const MIN_SPEECH_MS = 500;
    const NO_SPEECH_TIMEOUT_MS = 12000;
    const MAX_RECORDING_MS = 30000;
    const CALIBRATION_MS = 280;
    let firstLoudAt = 0;
    let noiseFloor = 0.008;
    let noiseSamples = 0;
    let consecutiveLoudTicks = 0;

    // VAD com piso de ruído adaptativo + paciência maior antes e durante a fala:
    // - Exige 2 ticks consecutivos (~200ms) para não disparar com o final da palavra "Kiki" ou clique
    // - Aguarda até 12s em silêncio após dizer "Kiki" antes de voltar para standby
    // - Tolera pausas de até 1.8s no meio da frase sem cortar o pensamento
    vadInterval = setInterval(() => {
      if (!isRecording) return;
      const now = Date.now();
      const elapsed = now - recordingStartedAt;
      const rms = getMicRms();

      if (!speechDetectedInTurn && elapsed < CALIBRATION_MS) {
        noiseFloor =
          noiseSamples === 0 ? rms : noiseFloor * 0.65 + rms * 0.35;
        noiseSamples += 1;
        return;
      }

      const startThreshold = Math.max(MIN_SPEECH_THRESHOLD, noiseFloor * 2.15);
      const continueThreshold = Math.max(MIN_SPEECH_THRESHOLD * 0.85, noiseFloor * 1.45);

      if (!speechDetectedInTurn) {
        if (rms > startThreshold) {
          consecutiveLoudTicks += 1;
          if (consecutiveLoudTicks >= 2) {
            firstLoudAt = now;
            lastLoudAt = now;
            speechDetectedInTurn = true;
            stopFollowUpTracking();
            sendWs({ type: "speech_start" });
          }
        } else {
          consecutiveLoudTicks = 0;
          // Atualiza suavemente o piso de ruído ambiente (ex.: música de fundo constante)
          noiseFloor = noiseFloor * 0.88 + rms * 0.12;
        }
      } else if (rms > continueThreshold) {
        lastLoudAt = now;
      }

      if (
        speechDetectedInTurn &&
        now - firstLoudAt >= MIN_SPEECH_MS &&
        now - lastLoudAt >= SILENCE_AFTER_SPEECH_MS
      ) {
        stopRecording(false);
      } else if (!speechDetectedInTurn && !isFollowUp && elapsed >= NO_SPEECH_TIMEOUT_MS) {
        stopRecording(true);
        sendWs({ type: "listen_stop", reason: "no_speech_timeout" });
      } else if (elapsed >= MAX_RECORDING_MS) {
        if (speechDetectedInTurn) {
          stopRecording(false);
        } else {
          stopRecording(true);
          sendWs({ type: "listen_stop", reason: "max_recording_timeout" });
        }
      }
    }, 100);
  }

  function stopRecording(cancel = false) {
    cancelRecordingOnStop = cancel;
    if (vadInterval) {
      clearInterval(vadInterval);
      vadInterval = null;
    }
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.stop();
    } else {
      isRecording = false;
    }
  }

  function handleRecognitionError(event) {
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      recognitionBlocked = true; // volta a tentar quando o usuário acordar a Kiki ou tocar em Falar
      passiveActive = false;
      lblPassive.textContent = "sem permissão do microfone";
    } else if (event.error === "network" || event.error === "audio-capture") {
      recognitionDelayMs = Math.min(recognitionDelayMs * 2, RECOGNITION_MAX_DELAY_MS);
    }
  }

  /** Quem escuta "Kiki" solta o microfone durante a conversa e enquanto ele ensina a voz. */
  function followWakeMode(state) {
    wakeEngine?.setWakeMode(voiceLesson ? "thinking" : state === "sleeping" ? "standby" : state);
  }

  function startPassiveWakeWord() {
    if (wakeEngine) {
      // Chamada com atraso: se a conversa já recomeçou, o microfone é da página
      if (currentState !== "standby" && currentState !== "sleeping") return;
      followWakeMode("standby");
      lblPassive.textContent = 'offline ("Kiki")';
      return;
    }
    if (recognitionBlocked) {
      lblPassive.textContent = "sem permissão do microfone";
      return;
    }
    if (!SpeechRecognitionAPI || voiceLesson || passiveActive || currentState !== "standby" || isRecording) {
      return;
    }
    releaseMediaStreamOnly();
    passiveActive = true;
    lblPassive.textContent = 'ouvindo "Kiki"';

    const rec = new SpeechRecognitionAPI();
    rec.lang = "pt-BR";
    rec.continuous = true;
    rec.interimResults = true;

    rec.onresult = (event) => {
      recognitionDelayMs = RECOGNITION_BASE_DELAY_MS;
      if (currentState !== "standby" || Date.now() < passiveWakeCooldownUntil) return;
      let combined = "";
      let isFinal = false;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        combined += event.results[i][0].transcript + " ";
        if (event.results[i].isFinal) isFinal = true;
      }
      const clean = combined.trim();
      const match = clean.match(WAKE_WORD_REGEX);
      if (!match) return;

      const afterWake = clean.slice((match.index || 0) + match[0].length).trim();
      hideMochiGif();

      if (afterWake.length >= 4 && isFinal) {
        clearTimeout(wakeWordDebounceTimer);
        wakeWordDebounceTimer = null;
        passiveWakeCooldownUntil = Date.now() + 1500;
        stopPassiveWakeWord();
        const normalized = `Kiki, ${afterWake}`;
        appendChat("didi", normalized);
        // Aqui o navegador só entrega o texto: sem o som, não dá para saber quem falou
        const speaker = (voiceMode ?? "off") === "off" ? {} : { speaker: "unsure" };
        sendWs({ type: "user_text", text: normalized, ...speaker });
        return;
      }

      if (afterWake.length >= 4 && !isFinal) {
        // Usuário continuou falando logo após "Kiki" — cancela o disparo imediato para capturar a frase inteira!
        clearTimeout(wakeWordDebounceTimer);
        wakeWordDebounceTimer = null;
        return;
      }

      if (afterWake.length < 4) {
        const triggerListen = () => {
          wakeWordDebounceTimer = null;
          if (currentState !== "standby") return;
          passiveWakeCooldownUntil = Date.now() + 1500;
          stopPassiveWakeWord();
          sendWs({ type: "wake_word", keyword: "kiki" });
        };

        if (isFinal) {
          clearTimeout(wakeWordDebounceTimer);
          triggerListen();
        } else if (!wakeWordDebounceTimer) {
          // Aguarda 450ms para ver se o usuário emendou o comando na mesma frase
          wakeWordDebounceTimer = setTimeout(triggerListen, 450);
        }
      }
    };

    rec.onerror = handleRecognitionError;
    rec.onend = () => {
      passiveRecognition = null;
      if (passiveActive && currentState === "standby" && !isRecording) {
        passiveActive = false;
        setTimeout(() => startPassiveWakeWord(), recognitionDelayMs);
      } else {
        passiveActive = false;
      }
    };

    passiveRecognition = rec;
    try { rec.start(); } catch { passiveActive = false; }
  }

  function startSpeakingInterruptListener() {
    if (wakeEngine) {
      if (currentState !== "speaking") return;
      wakeEngine.setWakeMode("speaking");
      return;
    }
    if (!SpeechRecognitionAPI || recognitionBlocked || currentState !== "speaking") return;
    stopPassiveWakeWord();
    passiveActive = true;

    const rec = new SpeechRecognitionAPI();
    rec.lang = "pt-BR";
    rec.continuous = true;
    rec.interimResults = true;

    rec.onresult = (event) => {
      if (currentState !== "speaking") return;
      let combined = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        combined += event.results[i][0].transcript + " ";
      }
      const match = combined.trim().match(INTERRUPT_WORD_REGEX);
      if (!match) return;
      if (lastAssistantText.toLowerCase().includes(match[0].toLowerCase())) return;
      stopPassiveWakeWord();
      stopAudioPlayback();
      sendWs({ type: "interrupt" });
    };

    rec.onerror = handleRecognitionError;
    rec.onend = () => {
      passiveRecognition = null;
      if (passiveActive && currentState === "speaking") {
        passiveActive = false;
        setTimeout(() => startSpeakingInterruptListener(), recognitionDelayMs);
      } else {
        passiveActive = false;
      }
    };

    passiveRecognition = rec;
    try { rec.start(); } catch { passiveActive = false; }
  }

  function stopPassiveWakeWord() {
    clearTimeout(wakeWordDebounceTimer);
    wakeWordDebounceTimer = null;
    passiveActive = false;
    if (wakeEngine && currentState !== "standby" && currentState !== "speaking") {
      followWakeMode(currentState);
    }
    if (passiveRecognition) {
      try {
        passiveRecognition.onend = null;
        passiveRecognition.stop();
      } catch {}
      passiveRecognition = null;
    }
    lblPassive.textContent = currentState;
  }

  function startFollowUpTracking(ms) {
    stopFollowUpTracking();
    followUpEndAt = performance.now() + ms;
    const tick = (now) => {
      const rem = Math.max(0, followUpEndAt - now);
      face.setFollowUpRemaining(rem);
      if (rem > 0 && currentState === "listening") {
        followUpRaf = requestAnimationFrame(tick);
      }
    };
    followUpRaf = requestAnimationFrame(tick);
  }

  function stopFollowUpTracking() {
    if (followUpRaf) {
      cancelAnimationFrame(followUpRaf);
      followUpRaf = null;
    }
    face.setFollowUpRemaining(0);
  }

  // =========================================================================
  // Spotify Web Playback SDK ("Kiki (Mesa)") + Ducking + Modo Dançando
  // =========================================================================

  async function updateSpotifyDucking(state, reason = "") {
    if (!spotifyPlayer || !spotifyPlayerReady) return;

    // 1. Ao entrar em conversa (listening / thinking / speaking), PAUSA a música na Kiki
    //    para o microfone ouvir 100% nítido e o usuário não perder o trecho da música!
    const inConversation =
      state === "listening" || state === "thinking" || state === "speaking";

    if (inConversation && spotifyPlayerIsPlaying && !spotifyPausedForConversation) {
      spotifyPausedForConversation = true;
      try {
        await spotifyPlayer.pause();
      } catch {}
      return;
    }

    // Se o próprio turno controlou a música (ex.: "pausa", "troca de música", "toca outra"),
    // não retoma a faixa anterior automaticamente.
    if (reason === "music_started") {
      spotifyPausedForConversation = false;
    }

    // 2. Ao voltar para standby após uma conversa normal, retoma a música de onde parou!
    if (state === "standby" && spotifyPausedForConversation) {
      spotifyPausedForConversation = false;
      try {
        await spotifyPlayer.resume();
      } catch {}
      return;
    }

    if (state === "sleeping") {
      spotifyPausedForConversation = false;
    }

    // Fallback de ducking caso a música continue tocando durante a fala (ex.: usuário deu play manual)
    const shouldDuck =
      spotifyPlayerIsPlaying && (state === "speaking" || state === "listening");

    if (shouldDuck) {
      const targetVol = state === "listening" ? 0.04 : 0.12;
      if (!spotifyIsDucked) {
        spotifyIsDucked = true;
        try {
          const vol = await spotifyPlayer.getVolume();
          if (typeof vol === "number" && vol > 0.18) spotifyPreDuckVolume = vol;
        } catch {}
      }
      if (spotifyDuckTargetVol !== targetVol || spotifyIsDucked) {
        spotifyDuckTargetVol = targetVol;
        try {
          await spotifyPlayer.setVolume(targetVol);
        } catch {}
      }
    } else if (!shouldDuck && spotifyIsDucked && (state === "standby" || state === "sleeping")) {
      spotifyIsDucked = false;
      try {
        const vol = await spotifyPlayer.getVolume();
        if (typeof vol === "number" && Math.abs(vol - spotifyDuckTargetVol) <= 0.06) {
          await spotifyPlayer.setVolume(spotifyPreDuckVolume);
        }
      } catch {}
    }
  }

  function setupSpotifyPlayerInstance() {
    if (spotifyPlayer || !window.Spotify || !window.Spotify.Player) return;
    const player = new window.Spotify.Player({
      name: "Kiki (Mesa)",
      volume: 0.75,
      getOAuthToken: async (cb) => {
        try {
          const res = await fetch("/auth/spotify/player-token");
          if (!res.ok) return;
          const data = await res.json();
          if (data.accessToken) cb(data.accessToken);
        } catch {}
      },
    });

    player.addListener("ready", () => {
      spotifyPlayerReady = true;
      lblSpotifyMini.textContent = 'Spotify: "Kiki (Mesa)" online';
    });

    player.addListener("not_ready", () => {
      spotifyPlayerReady = false;
      spotifyPlayerIsPlaying = false;
      applyMusicFaceState();
      lblSpotifyMini.textContent = 'Spotify: "Kiki (Mesa)" offline';
    });
    const showSpotifyProblem = (text) => () => {
      spotifyPlayerReady = false;
      setConnBadge(badgeSpotify, "warn", "Atenção");
      lblSpotifyMini.textContent = text;
    };
    // Sem suporte a DRM (caso do app desktop) a música toca nos outros aparelhos; não é um erro
    player.addListener("initialization_error", () => {
      lblSpotifyMini.textContent = "Conectado • toca nos seus outros aparelhos";
    });
    player.addListener("authentication_error", showSpotifyProblem("Login expirado. Toque em Reconectar"));
    player.addListener("account_error", showSpotifyProblem("Tocar na Kiki exige Spotify Premium"));
    player.addListener("playback_error", () => {
      lblSpotifyMini.textContent = "Spotify: não consegui tocar esta faixa";
    });

    player.addListener("player_state_changed", (state) => {
      if (!state || !state.track_window?.current_track) {
        spotifyPlayerIsPlaying = false;
        applyMusicFaceState();
        return;
      }
      spotifyPlayerIsPlaying = !state.paused;
      applyMusicFaceState();
      const track = state.track_window.current_track;
      lblSpotifyMini.textContent = spotifyPlayerIsPlaying
        ? `Spotify: tocando ${track.name}`
        : `Spotify: pausado (${track.name})`;
      updateSpotifyDucking(currentState);
    });

    spotifyPlayer = player;
    player.connect();
  }

  /**
   * Consulta se o Spotify está tocando em QUALQUER aparelho (PC, celular ou Kiki Mesa)
   * para ativar a onda sonora (dancing) mesmo quando a música toca fora do navegador!
   */
  async function syncExternalSpotifyPlayback() {
    if (currentState !== "standby" || document.hidden) return;
    try {
      const res = await fetch("/api/spotify/playback");
      if (!res.ok) return;
      const data = await res.json();
      if (data.connected === false) stopSpotifyPolling(); // ao conectar, a página recarrega
      externalSpotifyIsPlaying = Boolean(data.isPlaying);
      applyMusicFaceState();
      if (data.isPlaying && data.trackName) {
        const dev = data.deviceName ? ` (${data.deviceName})` : "";
        lblSpotifyMini.textContent = `Spotify: tocando ${data.trackName}${dev}`;
      }
    } catch {}
  }

  function startSpotifyPolling() {
    stopSpotifyPolling();
    syncExternalSpotifyPlayback();
    spotifyPollTimer = setInterval(syncExternalSpotifyPlayback, 6000);
  }

  function stopSpotifyPolling() {
    if (spotifyPollTimer) {
      clearInterval(spotifyPollTimer);
      spotifyPollTimer = null;
    }
  }

  async function initIntegrationsStatus() {
    try {
      const spRes = await fetch("/auth/spotify/status");
      const sp = await spRes.json();
      if (sp.connected && sp.hasStreamingScope) {
        setConnBadge(badgeSpotify, "ok", "Conectado");
        lblSpotifyMini.textContent = sp.displayName
          ? `${sp.displayName} • "Kiki (Mesa)"`
          : 'Conectado • "Kiki (Mesa)"';
        if (btnSpotifyLink) {
          btnSpotifyLink.textContent = "Reconectar";
          btnSpotifyLink.classList.remove("active");
          btnSpotifyLink.classList.add("connected");
        }
        if (androidApp) {
          // O app não tem o DRM que o player do Spotify exige: a música sai nos outros aparelhos
          lblSpotifyMini.textContent = "Conectado • toca nos seus aparelhos";
        } else if (!spotifySdkLoaded) {
          spotifySdkLoaded = true;
          window.onSpotifyWebPlaybackSDKReady = setupSpotifyPlayerInstance;
          const s = document.createElement("script");
          s.src = "https://sdk.scdn.co/spotify-player.js";
          s.async = true;
          document.body.appendChild(s);
        }
      } else if (sp.connected) {
        setConnBadge(badgeSpotify, "warn", "Reconectar");
        lblSpotifyMini.textContent = "Falta permissão do player na Kiki";
        if (btnSpotifyLink) {
          btnSpotifyLink.textContent = "Reconectar";
          btnSpotifyLink.classList.add("active");
          btnSpotifyLink.classList.remove("connected");
        }
      } else {
        setConnBadge(badgeSpotify, "", "Off");
        lblSpotifyMini.textContent = "Desconectado";
        if (btnSpotifyLink) {
          btnSpotifyLink.textContent = "Conectar";
          btnSpotifyLink.classList.add("active");
          btnSpotifyLink.classList.remove("connected");
        }
      }
    } catch {
      setConnBadge(badgeSpotify, "warn", "Erro");
    }

    try {
      const gRes = await fetch("/auth/google/status");
      const g = await gRes.json();
      const accs = g.accounts || [];
      const pessoal = accs.find((a) => a.account === "pessoal");
      const faculdade = accs.find((a) => a.account === "faculdade");

      if (pessoal) {
        setConnBadge(badgeGooglePessoal, "ok", "Conectado");
        if (lblGooglePessoal) lblGooglePessoal.textContent = pessoal.email || "Conta pessoal ativa";
        if (btnGooglePessoalLink) {
          btnGooglePessoalLink.textContent = "Reconectar";
          btnGooglePessoalLink.classList.remove("active");
          btnGooglePessoalLink.classList.add("connected");
        }
      } else {
        setConnBadge(badgeGooglePessoal, "", "Off");
        if (lblGooglePessoal) lblGooglePessoal.textContent = "Não conectada";
        if (btnGooglePessoalLink) {
          btnGooglePessoalLink.textContent = "Conectar";
          btnGooglePessoalLink.classList.add("active");
          btnGooglePessoalLink.classList.remove("connected");
        }
      }

      if (faculdade) {
        setConnBadge(badgeGoogleFaculdade, "ok", "Conectado");
        if (lblGoogleFaculdade) lblGoogleFaculdade.textContent = faculdade.email || "Conta faculdade ativa";
        if (btnGoogleFaculdadeLink) {
          btnGoogleFaculdadeLink.textContent = "Reconectar";
          btnGoogleFaculdadeLink.classList.remove("active");
          btnGoogleFaculdadeLink.classList.add("connected");
        }
      } else {
        setConnBadge(badgeGoogleFaculdade, "", "Off");
        if (lblGoogleFaculdade) lblGoogleFaculdade.textContent = "Não conectada";
        if (btnGoogleFaculdadeLink) {
          btnGoogleFaculdadeLink.textContent = "Conectar";
          btnGoogleFaculdadeLink.classList.add("active");
          btnGoogleFaculdadeLink.classList.remove("connected");
        }
      }
    } catch {
      setConnBadge(badgeGooglePessoal, "warn", "Erro");
      setConnBadge(badgeGoogleFaculdade, "warn", "Erro");
    }

    try {
      const shRes = await fetch("/api/smart-home/state");
      const sh = await shRes.json();
      const count = sh.smartHome?.devices?.length || 0;
      const scenes = sh.smartHome?.scenes || [];
      sceneBtns.forEach((btn) => {
        btn.hidden = !scenes.includes(btn.dataset.scene);
      });
      const isRealHa = sh.smartHome?.provider === "home-assistant" && sh.smartHome?.connected;
      if (isRealHa) {
        setConnBadge(badgeHome, "ok", "Online");
        lblHomeMini.textContent = `Home Assistant • ${count} dispositivos`;
      } else if (sh.smartHome?.provider === "phone-light") {
        const online = sh.smartHome.connected;
        setConnBadge(badgeHome, online ? "ok" : "", online ? "Online" : "Off");
        lblHomeMini.textContent = online
          ? "Luz do quarto pelo celular"
          : "Abra a Kiki no celular para usar a luz";
      } else {
        setConnBadge(badgeHome, "info", "Simulador");
        lblHomeMini.textContent = `${count} dispositivos virtuais`;
      }
    } catch {
      setConnBadge(badgeHome, "warn", "Erro");
    }
  }

  // =========================================================================
  // WebSocket com o Cérebro
  // =========================================================================

  function updateControlsState() {
    const isSleeping = currentState === "sleeping";
    btnWake.disabled = false;
    btnWake.classList.toggle("primary", isSleeping);
    if (lblPowerBtn) lblPowerBtn.textContent = isSleeping ? "Acordar" : "Dormir";
    btnSleep.disabled = isSleeping;
    btnListen.disabled =
      isSleeping || currentState === "thinking" || currentState === "speaking";
    btnInterrupt.disabled = currentState !== "speaking" && currentState !== "thinking";
    const talkMode =
      currentState === "listening" ? "listening" : btnInterrupt.disabled ? "idle" : "busy";
    btnTalk.dataset.mode = talkMode;
    btnTalk.setAttribute(
      "aria-label",
      { idle: "Falar com a Kiki", listening: "Terminei de falar", busy: "Interromper a Kiki" }[talkMode],
    );
  }

  /** Espera 1s, 2s, 4s... até 30s entre tentativas, com variação para não sincronizar aparelhos. */
  function scheduleReconnect() {
    clearTimeout(wsReconnectTimer);
    const delay = Math.min(30_000, 1000 * 2 ** wsFailures) * (0.8 + Math.random() * 0.4);
    wsFailures += 1;
    wsReconnectTimer = setTimeout(connectWs, delay);
  }

  /** O WebSocket não informa o motivo da recusa; pergunta por HTTP se o PIN deixou de valer. */
  async function reloadIfPinExpired() {
    try {
      const res = await fetch("/api/voices", { cache: "no-store" });
      if (res.status === 401 || res.status === 429) location.reload();
    } catch {}
  }

  // Uma versão nova publicada só valia ao fechar e abrir a Kiki; agora a página troca sozinha
  const PAGE_FILES = ["/", "/kiki-app.js", "/kiki-face.js", "/kiki-voice-id.js"];
  const UPDATE_CHECK_MS = 30 * 60_000;
  let updateCheckTimer = null;
  let updateCheckedAt = Date.now();
  let outdated = false;
  let serverVersion = null;

  /** Identifica a versão dos arquivos: a que está em uso ("force-cache") ou a do servidor. */
  async function pageVersion(cache) {
    const tags = await Promise.all(
      PAGE_FILES.map(async (file) => {
        const res = await fetch(file, { cache });
        return res.ok ? res.headers.get("etag")?.replace(/^W\//, "") : null;
      }),
    );
    return tags.every(Boolean) ? tags.join() : null;
  }
  const loadedVersion = pageVersion("force-cache").catch(() => null);

  async function checkForUpdate() {
    clearTimeout(updateCheckTimer);
    updateCheckTimer = setTimeout(checkForUpdate, UPDATE_CHECK_MS);
    updateCheckedAt = Date.now();
    const [loaded, current] = await Promise.all([
      loadedVersion,
      pageVersion("no-store").catch(() => null),
    ]);
    // Guarda a versão que motivou a troca, para nunca recarregar duas vezes pela mesma
    outdated = Boolean(loaded && current && loaded !== current && readPrefs().reloadedFor !== current);
    if (outdated) serverVersion = current;
    reloadIfOutdated();
  }

  /** Só em repouso, com o painel fechado e sem música tocando pela própria página. */
  function reloadIfOutdated() {
    const idle = currentState === "standby" || currentState === "sleeping";
    if (!outdated || !idle || drawer.classList.contains("open") || spotifyPlayerIsPlaying) return;
    savePref("reloadedFor", serverVersion);
    location.reload();
  }

  function reconnectNow() {
    if (ws && ws.readyState <= WebSocket.OPEN) return;
    wsFailures = 0;
    clearTimeout(wsReconnectTimer);
    connectWs();
  }
  window.addEventListener("online", reconnectNow);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    reconnectNow();
    // Com a tela apagada o celular congela os temporizadores, inclusive o desta checagem
    if (Date.now() - updateCheckedAt > UPDATE_CHECK_MS) checkForUpdate();
    // No celular o login das contas acontece no navegador: ao voltar, mostra como ficou
    if (androidApp && drawer.classList.contains("open")) initIntegrationsStatus();
  });

  /** O servidor esquece a localização quando a conexão cai: a página manda de novo ao voltar. */
  let sharedLocation = null;

  function flushPendingTexts() {
    if (pendingTexts.length === 0) return;
    const text = pendingTexts.join("\n");
    pendingTexts = [];
    if (currentState === "sleeping") sendWs({ type: "wake" });
    sendWs({ type: "user_text", text });
  }

  /** A conexão caiu: o servidor já esqueceu a conversa, então solta o microfone e volta ao repouso. */
  function endLostConversation() {
    releaseMediaStreamOnly();
    if (currentState === "standby" || currentState === "sleeping") return;
    showNotice("A conexão caiu. Me chama de novo?", 5000);
    stopFollowUpTracking();
    stopAudioPlayback();
    currentState = "standby";
    face.setState("standby", "neutral");
    updateControlsState();
    updateSpotifyDucking("standby");
    followWakeMode("standby");
  }

  function connectWs() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    let opened = false;
    const socket = new WebSocket(`${proto}//${location.host}/ws`);
    ws = socket;

    ws.onopen = () => {
      opened = true;
      wsLastMessageAt = Date.now();
      setCloudConnectedUi(true);
      lblStatus.textContent = "Conectada";
      clearInterval(wsPingTimer);
      // Keepalive a cada 30s para evitar quedas silenciosas de WebSocket na nuvem/Wi-Fi
      wsPingTimer = setInterval(() => {
        if (Date.now() - wsLastMessageAt > 75_000) {
          dropConnection(); // o Wi-Fi caiu sem avisar: duas respostas de ping perdidas
          return;
        }
        sendWs({ type: "ping", ts: Date.now() });
      }, 30_000);
      sendWs({
        type: "hello",
        deviceId: desktopApi
          ? "kiki-windows-desktop"
          : androidApp
            ? "kiki-android"
            : "kiki-virtual-body",
        clientType: "simulator",
        protocolVersion: 1,
        capabilities: {
          audio: true,
          ...(desktopApi ? { pcControl: true } : {}),
          ...(wakeEngine ? { alwaysStandby: true } : {}),
          ...(phoneLight ? { lightControl: true } : {}),
        },
      });
    };

    ws.onmessage = (event) => {
      if (ws !== socket) return;
      wsLastMessageAt = Date.now();
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      switch (msg.type) {
        case "welcome":
          wsFailures = 0;
          followUpWindowMs = msg.config?.followUpWindowMs || 8000;
          standbyTimeoutMs = msg.config?.standbyTimeoutMs || 300_000;
          currentState = msg.state;
          face.setState(msg.state, msg.mood);
          updateControlsState();
          setVoiceMode(msg.voiceMode ?? null);
          sendVoiceIdStatus();
          if (!voiceIdReady) initVoiceId();
          updateStatusBadge(msg.state);
          if (wakeEngine) {
            shouldStayAwake = true;
            cancelSleepBlackout();
            followWakeMode(msg.state);
            if (msg.state === "standby") {
              scheduleSleepCountdown();
              scheduleIdleRandomGif();
              startSpotifyPolling();
            } else if (msg.state === "sleeping") {
              sendWs({ type: "wake" });
            }
          } else if (shouldStayAwake && msg.state === "sleeping") {
            // Se reconectou após queda rápida de rede enquanto estava acordada, re-acorda automaticamente
            sendWs({ type: "wake" });
          } else if (msg.state === "sleeping") {
            startSleepBlackoutTimer();
          } else {
            cancelSleepBlackout();
          }
          if (sharedLocation) sendWs({ type: "set_location", ...sharedLocation });
          flushPendingTexts();
          if (Date.now() < wakePendingUntil) callKiki();
          // Publicar derruba as conexões: logo depois de voltar é a hora mais provável de haver novidade
          clearTimeout(updateCheckTimer);
          updateCheckTimer = setTimeout(checkForUpdate, 60_000);
          break;

        case "state": {
          currentState = msg.state;
          if (msg.state === "listening" || msg.reason === "answered_elsewhere") {
            wakePendingUntil = 0;
            clearTimeout(wakeCheckTimer);
          }
          if (msg.reason === "answered_elsewhere") wakeCommand = null;
          // Lembrete com a tela apagada: acende para dar para ver
          if (msg.reason === "timer_alert") androidWake?.showScreen?.();
          // Nos apps, mesmo em soneca visual ("pode descansar"), continua ouvindo "Kiki"!
          if (msg.state !== "standby" && msg.state !== "sleeping") voiceLesson?.abort();
          followWakeMode(msg.state);
          updateStatusBadge(msg.state);
          face.setState(msg.state, msg.mood, msg.activity || null);
          updateControlsState();
          updateSpotifyDucking(msg.state, msg.reason || "");

          if (msg.reason === "timer_alert") {
            hideMochiGif();
            face.triggerTimerAlertSequence();
          }

          if (msg.state === "sleeping") {
            shouldStayAwake = false;
            stopSpotifyPolling();
            externalSpotifyIsPlaying = false;
            face.setMusicPlaying(false);
            reloadIfOutdated();
            clearSleepCountdownTimers();
            clearIdleGifTimer();
            stopFollowUpTracking();
            stopAudioPlayback();
            stopPassiveWakeWord();
            releaseMediaStreamOnly();
            // Dormiu sozinha: deixa o GIF que está passando terminar
            if (msg.reason !== "idle_timeout" || !isMochiGifPlaying()) hideMochiGif();
            releaseWakeLock();
            startSleepBlackoutTimer();
          } else if (msg.state === "standby") {
            cancelSleepBlackout();
            stopFollowUpTracking();
            releaseMediaStreamOnly();
            requestWakeLock();
            scheduleSleepCountdown();
            scheduleIdleRandomGif();
            startSpotifyPolling();
            if (msg.reason === "music_started") {
              // Nova checagem rápida 1.2s depois caso o Spotify PC/celular leve 1s para atualizar o status
              setTimeout(syncExternalSpotifyPlayback, 1200);
            }
            setTimeout(() => startPassiveWakeWord(), 200);
            reloadIfOutdated();
          } else if (msg.state === "listening") {
            stopSpotifyPolling();
            cancelSleepBlackout();
            clearSleepCountdownTimers();
            clearIdleGifTimer();
            hideMochiGif();
            if (msg.followUp) startFollowUpTracking(followUpWindowMs);
            if (!sendWakeCommand()) startRecording(Boolean(msg.followUp));
          } else if (msg.state === "thinking" || msg.state === "speaking") {
            stopSpotifyPolling();
            cancelSleepBlackout();
            clearSleepCountdownTimers();
            clearIdleGifTimer();
            stopFollowUpTracking();
            stopPassiveWakeWord();
            // Solta o microfone do MediaRecorder assim que entra em thinking/speaking -> evita Windows abafar o começo da fala!
            releaseMediaStreamOnly();
            hideMochiGif();
          }
          break;
        }

        case "transcript":
          appendChat("didi", msg.text);
          showSubtitle(`Você: ${msg.text}`, 3500);
          break;

        case "assistant_text":
          lastAssistantText = msg.text;
          wakeEngine?.setLastAssistantText(msg.text);
          appendChat("kiki", msg.text);
          showSubtitle(msg.text, readingTimeMs(msg.text));
          if (msg.mood) {
            face.setState("speaking", msg.mood, msg.activity || null);
          }
          break;

        case "assistant_audio":
          playBase64Audio(msg.audioBase64, msg.mimeType);
          break;

        case "set_volume":
          kikiVolume = Math.max(0, Math.min(1, msg.volumePercent / 100));
          if (playbackGain && playbackAudioCtx) {
            playbackGain.gain.setValueAtTime(kikiVolume, playbackAudioCtx.currentTime);
          }
          if (currentAudio) currentAudio.volume = kikiVolume;
          break;

        case "ui_config":
          if (msg.frameMode) setRoundFrame(msg.frameMode === "round");
          if (msg.visualMode) setVisualMode(msg.visualMode);
          if (typeof msg.subtitles === "boolean") setSubtitles(msg.subtitles);
          if (typeof msg.talkButton === "boolean" && androidWake) setTalkButton(msg.talkButton);
          break;

        case "voice_mode":
          setVoiceMode(msg.mode, msg.error);
          break;

        case "pc_command":
          if (desktopApi && typeof desktopApi.executePcCommand === "function") {
            desktopApi
              .executePcCommand(msg.command, msg.args || {})
              .then((res) => {
                sendWs({
                  type: "pc_command_result",
                  requestId: msg.requestId,
                  ok: Boolean(res?.ok),
                  ...(res?.data ? { data: res.data } : {}),
                  ...(res?.error ? { error: res.error } : {}),
                });
              })
              .catch((err) => {
                sendWs({
                  type: "pc_command_result",
                  requestId: msg.requestId,
                  ok: false,
                  error: err?.message || "Erro ao executar comando no PC.",
                });
              });
          } else {
            sendWs({
              type: "pc_command_result",
              requestId: msg.requestId,
              ok: false,
              error: "Ponte de controle PC não ativa neste cliente.",
            });
          }
          break;

        case "light_command":
          if (phoneLight) phoneLight.setLight(msg.requestId, msg.on);
          else sendLightResult(msg.requestId, "Este aparelho não alcança a luz do quarto.");
          break;

        case "error":
          // Estas duas ela mesma explica, falando
          if (msg.code !== "STT_ERROR" && msg.code !== "LLM_ERROR") {
            showNotice(`Aviso: ${msg.message}`, 4000);
          }
          if (msg.code === "TTS_ERROR" && lastAssistantText) {
            speakBrowserFallback(lastAssistantText);
          }
          break;
      }
    };

    ws.onclose = () => {
      if (ws !== socket) return; // já existe uma conexão mais nova
      if (!opened) reloadIfPinExpired();
      connectionLost();
    };
  }

  /** Abandona uma conexão morta. O navegador levaria muito tempo para avisar que ela fechou. */
  function dropConnection() {
    const dead = ws;
    ws = null;
    dead?.close();
    connectionLost();
  }

  function connectionLost() {
    clearInterval(wsPingTimer);
    wsPingTimer = null;
    clearTimeout(replyTimer);
    setCloudConnectedUi(false);
    lblStatus.textContent = "Reconectando...";
    stopPassiveWakeWord();
    endLostConversation();
    scheduleReconnect();
  }

  // =========================================================================
  // Eventos do Painel Lateral
  // =========================================================================

  async function wakeKikiAction() {
    shouldStayAwake = true;
    recognitionBlocked = false;
    await ensureMicrophone();
    releaseMediaStreamOnly();
    try {
      const ctx = ensurePlaybackAudioCtx();
      if (ctx.state === "suspended") await ctx.resume();
    } catch {}
    await requestWakeLock();
    if (spotifyPlayer && typeof spotifyPlayer.activateElement === "function") {
      spotifyPlayer.activateElement().catch(() => {});
    }
    sendWs({ type: "wake" });
  }

  /** Um só comando para conversar: chama a Kiki, encerra a sua fala ou interrompe a dela. */
  async function talkOrInterrupt(keyword) {
    if (currentState === "sleeping") {
      cancelSleepBlackout();
      await wakeKikiAction();
      // Espera ela acordar: pela internet do celular a resposta pode demorar
      const deadline = Date.now() + 5000;
      while (currentState === "sleeping" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      if (currentState === "standby") sendWs({ type: "wake_word", keyword });
      return;
    }
    if (currentState === "standby") {
      callUntilAnswered(keyword);
      return;
    }
    if (currentState === "speaking" || currentState === "thinking") {
      stopAudioPlayback();
      sendWs({ type: "interrupt" });
      return;
    }
    if (currentState === "listening") {
      if (speechDetectedInTurn) stopRecording(false);
      else {
        stopRecording(true);
        sendWs({ type: "listen_stop", reason: "tap_cancel" });
      }
    }
  }

  /** Pede ao servidor para começar a escutar. */
  function callKiki() {
    if (currentState !== "standby" && currentState !== "sleeping") return;
    hideMochiGif();
    cancelSleepBlackout();
    face.setState("listening", "curious");
    sendWs({ type: "wake_word", keyword: wakeKeyword });
  }

  /** Pediram para ela parar de falar. */
  function interruptKiki() {
    if (currentState !== "speaking") return;
    stopAudioPlayback();
    sendWs({ type: "interrupt" });
  }

  const WAKE_PATIENCE_MS = 15_000;
  let wakePendingUntil = 0;
  let wakeKeyword = "kiki";
  let wakeCheckTimer = null;
  /** "Kiki, acende a luz" dito de uma vez: o app já gravou o pedido (WAV em base64). */
  let wakeCommand = null;
  /** Manda o pedido já gravado. Devolve falso se não havia nenhum recente. */
  function sendWakeCommand() {
    const command = wakeCommand;
    wakeCommand = null;
    if (!command || Date.now() > command.validUntil) return false;
    sendUserAudio(Uint8Array.from(atob(command.audio), (char) => char.charCodeAt(0)), "audio/wav");
    return true;
  }

  /** Chama a Kiki e insiste: a conexão pode ter morrido parada, sem o aparelho perceber. */
  function callUntilAnswered(keyword = "kiki") {
    wakeKeyword = keyword;
    wakePendingUntil = Date.now() + WAKE_PATIENCE_MS; // sem conexão, o "welcome" atende o chamado
    callKiki();
    clearTimeout(wakeCheckTimer);
    wakeCheckTimer = setTimeout(() => {
      if (currentState !== "standby" && currentState !== "sleeping") return;
      clearTimeout(wsReconnectTimer);
      ws?.close();
      connectWs();
      wakeCheckTimer = setTimeout(giveUpCalling, wakePendingUntil - Date.now());
    }, 2500);
  }

  /** Ninguém respondeu: desfaz o rosto de quem está ouvindo e volta a escutar "Kiki". */
  function giveUpCalling() {
    if (currentState !== "standby" && currentState !== "sleeping") return;
    wakePendingUntil = 0;
    wakeCommand = null;
    face.setState(currentState, "neutral");
    followWakeMode(currentState);
    showNotice("Sem conexão agora. Me chama de novo daqui a pouco.", 5000);
  }

  if (androidWake) {
    window.kikiInterruptWord = interruptKiki;
    window.kikiWakeWord = () => {
      const audio = androidWake.takeCommand?.();
      wakeCommand = audio ? { audio, validUntil: Date.now() + WAKE_PATIENCE_MS } : null;
      callUntilAnswered();
      return true;
    };
  }

  function setDrawerOpen(open) {
    const hadFocus = drawer.contains(document.activeElement);
    drawer.classList.toggle("open", open);
    if (!open) voiceLesson?.abort();
    btnMenu.classList.toggle("open", open);
    btnMenu.setAttribute("aria-expanded", String(open));
    drawer.toggleAttribute("inert", !open); // fechado, sai da navegação por teclado
    if (open) btnCloseDrawer.focus({ preventScroll: true });
    if (open && androidApp) initIntegrationsStatus();
    else if (hadFocus) btnMenu.focus({ preventScroll: true });
    if (desktopApi) {
      document.body.classList.toggle("desktop-expanded", open);
      desktopApi.setExpanded?.(open);
    }
    if (!open) reloadIfOutdated(); // a troca de versão espera o painel fechar
  }

  // Preferências visuais: valem para o botão, para o pedido por voz e ficam salvas no aparelho
  const PREFS_KEY = "kiki-prefs";
  function readPrefs() {
    try {
      return JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
    } catch {
      return {};
    }
  }
  function savePref(name, value) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), [name]: value }));
    } catch {}
  }

  function setRoundFrame(isRound) {
    faceShell.classList.toggle("round-frame", isRound);
    btnFrameToggle.classList.toggle("active", isRound);
    btnFrameToggle.setAttribute("aria-checked", String(isRound));
    savePref("roundFrame", isRound);
  }

  function setSubtitles(enabled) {
    subtitlesEnabled = enabled;
    btnToggleSubtitles.classList.toggle("active", enabled);
    btnToggleSubtitles.setAttribute("aria-checked", String(enabled));
    if (!enabled) subtitleBar.classList.remove("visible");
    savePref("subtitles", enabled);
  }

  function setSwitch(button, on) {
    button.classList.toggle("active", on);
    button.setAttribute("aria-checked", String(on));
  }

  /** Botão de falar do celular. Sem ele, a conversa é só por voz (ou pelo painel). */
  function setTalkButton(shown) {
    if (!needsTalkButton) return;
    btnTalk.hidden = !shown;
    document.body.classList.toggle("has-talk-button", shown);
    setSwitch(btnToggleTalk, shown);
    savePref("talkButton", shown);
  }

  function setKeepScreenOn(on) {
    if (!canKeepScreenOn) return;
    window.KikiAndroid.setKeepScreenOn(on);
    setSwitch(btnToggleScreen, on);
    savePref("keepScreenOn", on);
  }

  function setVisualMode(mode) {
    if (!["hybrid", "vector", "mochi"].includes(mode)) return;
    visualMode = mode;
    vmodeBtns.forEach((b) => {
      const active = b.dataset.vmode === mode;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    savePref("visualMode", mode);
    if (mode === "vector") {
      hideMochiGif();
      clearIdleGifTimer();
    } else if (currentState === "standby") {
      if (mode === "mochi" && !isAsleep()) {
        triggerNextScaleReaction();
      } else {
        hideMochiGif();
        scheduleIdleRandomGif();
      }
    }
  }

  // Reconhecer a voz do dono
  function updateVoiceIdUi() {
    const { enrolled } = voiceId;
    const safe = voiceMode === "owner_only";
    const teaching = Boolean(voiceLesson);
    // Com um uso ligado, sempre dá para desligar, mesmo que a marca da voz tenha sumido
    const inUse = (voiceMode ?? "off") !== "off";
    $("group-voice-id").hidden = !(voiceIdReady && voiceMode) && !inUse;
    document.body.classList.toggle("safe-mode", safe);
    $("lbl-voice-id").textContent = enrolled
      ? "Ela já conhece sua voz neste aparelho"
      : "Ensine uma vez em cada aparelho. Sua voz não sai daqui";
    btnVoiceTeach.textContent = teaching ? "Cancelar" : enrolled ? "Ensinar de novo" : "Ensinar";
    btnVoiceTeach.hidden = safe; // senão qualquer um ensinaria a própria voz
    $("voice-lesson").hidden = !teaching;
    $("row-safe-mode").hidden = teaching || !(enrolled || safe);
    $("lbl-safe-mode").textContent = safe
      ? "Ligado. Para desligar, peça com a sua voz ou use o PIN"
      : "Só responde à sua voz";
    setSwitch($("btn-safe-mode"), safe);
    $("row-voice-recognize").hidden = teaching || safe || !(enrolled || inUse);
    setSwitch($("btn-voice-recognize"), voiceMode === "recognize");
    $("row-voice-forget").hidden = teaching || !enrolled || !inUse;
    $("btn-voice-forget").hidden = safe;
  }

  /** O servidor é quem decide o modo; a página só mostra e prepara o que ele precisa. */
  function setVoiceMode(mode, error = "") {
    const changed = mode !== voiceMode;
    voiceMode = mode;
    if (changed || error) {
      clearTimeout(pinReplyTimer);
      $("lbl-safe-pin").textContent = error;
      $("txt-safe-pin").value = "";
    }
    if (mode !== "owner_only") $("form-safe-pin").hidden = true;
    else if (error) $("txt-safe-pin").focus();
    if (error && $("form-safe-pin").hidden) showNotice(error, 4000);
    if (changed && usesVoiceId()) voiceId.warmUp();
    updateVoiceIdUi();
  }

  function sendVoiceIdStatus() {
    if (voiceMode) sendWs({ type: "voice_id_status", taught: voiceId.enrolled });
  }

  function showVoiceResult({ who, score, minimum }) {
    const label = { owner: "Era você", other: "Era outra pessoa", unsure: "Fiquei na dúvida" }[who];
    const percent = (value) => Math.max(0, Math.round(value * 100));
    $("lbl-voice-last").textContent =
      score === undefined ? label : `${label}: ${percent(score)}% parecida (mínimo ${percent(minimum)}%)`;
  }

  function showVoiceStep({ stage, index, total, phrase, far, retry }) {
    const step = $("lbl-voice-step");
    if (stage === "loading") {
      step.textContent = "Preparando. Na primeira vez demora um pouco...";
      $("lbl-voice-phrase").textContent = "";
      return;
    }
    const hint =
      stage === "checking"
        ? "Entendi, só um instante..."
        : retry
          ? "Não ouvi bem. Leia de novo:"
          : far
            ? "Agora de mais longe, uns dois passos:"
            : "Leia em voz alta, do seu jeito:";
    step.textContent = `Frase ${index + 1} de ${total}. ${hint}`;
    $("lbl-voice-phrase").textContent = phrase;
  }

  async function teachVoice() {
    if (currentState !== "standby" && currentState !== "sleeping") {
      showNotice("Espere a conversa terminar para ensinar sua voz.", 4000);
      return;
    }
    const lesson = new AbortController();
    voiceLesson = lesson;
    stopPassiveWakeWord();
    followWakeMode(currentState);
    updateVoiceIdUi();
    try {
      await voiceId.enroll({ onStep: showVoiceStep, signal: lesson.signal });
      sendVoiceIdStatus();
      showNotice("Pronto, agora eu conheço sua voz! Escolha no menu como usar.", 6000);
    } catch (error) {
      if (!lesson.signal.aborted) {
        const denied = error?.name === "NotAllowedError";
        showNotice(denied ? "Microfone indisponível — verifique a permissão" : error.message, 6000);
      }
    } finally {
      voiceLesson = null;
      updateVoiceIdUi();
      startPassiveWakeWord();
    }
  }

  let pinReplyTimer = null;
  let voiceIdSearch = null;
  /** Procura o modelo neste servidor. Sem internet na hora, tenta de novo ao reconectar. */
  function initVoiceId() {
    voiceIdSearch ??= voiceId.isAvailable().then((available) => {
      voiceIdSearch = null;
      voiceIdReady = available;
      if (available) updateVoiceIdUi();
    });
  }

  btnVoiceTeach.addEventListener("click", () => (voiceLesson ? voiceLesson.abort() : teachVoice()));
  $("btn-safe-mode").addEventListener("click", () => {
    if (voiceMode !== "owner_only") {
      sendWs({ type: "set_voice_mode", mode: "owner_only" });
      return;
    }
    const form = $("form-safe-pin");
    form.hidden = !form.hidden;
    $("lbl-safe-pin").textContent = "";
    $("txt-safe-pin").value = "";
    if (!form.hidden) $("txt-safe-pin").focus();
  });
  $("form-safe-pin").addEventListener("submit", (e) => {
    e.preventDefault();
    if (ws?.readyState !== WebSocket.OPEN) {
      $("lbl-safe-pin").textContent = "Sem conexão. Tente de novo em instantes.";
      return;
    }
    sendWs({ type: "set_voice_mode", mode: "off", pin: $("txt-safe-pin").value });
    $("lbl-safe-pin").textContent = "Conferindo...";
    clearTimeout(pinReplyTimer);
    pinReplyTimer = setTimeout(() => {
      $("lbl-safe-pin").textContent = "A conexão caiu. Tente de novo em instantes.";
      ws?.close();
    }, 6000);
  });
  $("btn-voice-recognize").addEventListener("click", () =>
    sendWs({ type: "set_voice_mode", mode: voiceMode === "recognize" ? "off" : "recognize" }),
  );
  $("btn-voice-forget").addEventListener("click", () => {
    if (ws?.readyState !== WebSocket.OPEN) {
      showNotice("Sem conexão. Tente de novo em instantes.", 4000);
      return;
    }
    voiceId.forget();
    $("lbl-voice-last").textContent = "Nenhuma ainda";
    sendWs({ type: "set_voice_mode", mode: "off" });
    sendVoiceIdStatus();
    updateVoiceIdUi();
  });

  function applySavedPrefs() {
    const prefs = readPrefs();
    if (typeof prefs.roundFrame === "boolean" && !desktopApi) setRoundFrame(prefs.roundFrame);
    if (typeof prefs.subtitles === "boolean") setSubtitles(prefs.subtitles);
    // Sem quem ouça "Kiki" (navegador do celular), o botão é o único jeito de falar
    setTalkButton(androidWake ? prefs.talkButton !== false : true);
    setKeepScreenOn(prefs.keepScreenOn === true);
    setVisualMode(prefs.visualMode || "hybrid");
  }

  // Integração exclusiva do App Desktop Windows (Electron)
  if (desktopApi) {
    // Arrasto suave 60 FPS pela alça do topo (ou segurando Alt / botão do meio em qualquer ponto da bolinha!)
    const dragBar = $("desktop-drag-bar");
    let winDrag = null;

    async function beginWindowDrag(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      // Registra o arrasto e captura o ponteiro antes de esperar a posição da janela
      const drag = {
        startScreenX: ev.screenX,
        startScreenY: ev.screenY,
        winX: null,
        winY: null,
        pointerId: ev.pointerId,
        target: ev.currentTarget,
      };
      winDrag = drag;
      try {
        drag.target.setPointerCapture(drag.pointerId);
      } catch {}
      const pos = await desktopApi.getWindowPosition();
      drag.winX = pos.x;
      drag.winY = pos.y;
    }

    function moveWindowDrag(ev) {
      if (!winDrag || winDrag.winX === null) return;
      const nx = winDrag.winX + (ev.screenX - winDrag.startScreenX);
      const ny = winDrag.winY + (ev.screenY - winDrag.startScreenY);
      desktopApi.setWindowPosition(nx, ny);
    }

    function endWindowDrag() {
      if (!winDrag) return;
      try {
        winDrag.target.releasePointerCapture(winDrag.pointerId);
      } catch {}
      winDrag = null;
    }

    if (dragBar) {
      dragBar.addEventListener("pointerdown", beginWindowDrag);
    }

    faceShell.addEventListener(
      "pointerdown",
      (ev) => {
        if (ev.altKey || ev.button === 1) {
          void beginWindowDrag(ev);
        }
      },
      true,
    );
    window.addEventListener("pointermove", moveWindowDrag);
    window.addEventListener("pointerup", endWindowDrag);
    window.addEventListener("pointercancel", endWindowDrag);

    faceShell.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      desktopApi.openContextMenu?.();
    });

    desktopApi.onWakeWord?.(() => callUntilAnswered());
    desktopApi.onInterruptWord?.(interruptKiki);

    desktopApi.onHotkey?.(() => talkOrInterrupt("hotkey"));

    desktopApi.onToggleDrawer?.((open) => {
      setDrawerOpen(Boolean(open));
    });

    desktopApi.onWakeStatus?.((payload) => {
      if (!payload) return;
      if (payload.status === "ready") {
        lblPassive.textContent = 'offline ("Kiki")';
      } else if (payload.status === "loading") {
        lblPassive.textContent = "carregando voz offline...";
      } else if (payload.status === "missing_model") {
        lblPassive.textContent = "use Alt+K (modelo pendente)";
      } else if (payload.status === "error") {
        lblPassive.textContent = "sem microfone (use Alt+K)";
      }
    });
  }

  btnMenu.addEventListener("click", (e) => {
    e.stopPropagation();
    setDrawerOpen(!drawer.classList.contains("open"));
  });
  btnCloseDrawer.addEventListener("click", () => setDrawerOpen(false));
  if (typeof window.KikiAndroid?.quit === "function") {
    $("btn-quit").hidden = false;
    $("btn-quit").addEventListener("click", () => window.KikiAndroid.quit());
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && drawer.classList.contains("open")) setDrawerOpen(false);
  });
  faceShell.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    faceShell.click();
  });

  btnWake.addEventListener("click", () => {
    if (currentState === "sleeping") {
      wakeKikiAction();
    } else {
      stopAudioPlayback();
      sendWs({ type: "sleep", reason: "manual" });
    }
  });
  btnSleep.addEventListener("click", () => {
    stopAudioPlayback();
    sendWs({ type: "sleep", reason: "manual" });
  });
  if (needsTalkButton && !androidWake) {
    lblPassive.textContent = "toque no microfone";
    $("chat-empty").textContent = "Toque no microfone ou escreva aqui embaixo.";
  }
  $("row-talk-button").hidden = !(needsTalkButton && androidWake);
  $("row-keep-screen").hidden = !canKeepScreenOn;
  $("row-fullscreen").hidden = androidApp; // o app já ocupa a tela toda
  btnToggleTalk.addEventListener("click", () => setTalkButton(btnTalk.hidden));
  btnToggleScreen.addEventListener("click", () =>
    setKeepScreenOn(!btnToggleScreen.classList.contains("active")),
  );
  btnTalk.addEventListener("click", () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      showNotice("Sem conexão. Tentando voltar...", 4000);
      return;
    }
    void talkOrInterrupt("talk_button");
  });
  btnListen.addEventListener("click", () => {
    recognitionBlocked = false;
    hideMochiGif();
    if (currentState === "standby") callUntilAnswered("panel_button");
    else sendWs({ type: "wake_word", keyword: "panel_button" });
  });
  btnInterrupt.addEventListener("click", () => {
    stopAudioPlayback();
    sendWs({ type: "interrupt" });
  });

  // Abas do painel moderno (Conversa / Aparência / Conexões)
  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      tabBtns.forEach((b) => {
        b.classList.toggle("active", b === btn);
        b.setAttribute("aria-selected", String(b === btn));
        b.tabIndex = b === btn ? 0 : -1;
      });
      document.querySelectorAll(".tab-panel").forEach((p) => {
        p.classList.toggle("active", p.id === `tab-${target}`);
      });
    });
  });

  document.querySelector(".tab-bar").addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const list = [...tabBtns];
    const next = list[(list.indexOf(document.activeElement) + step + list.length) % list.length];
    next.focus();
    next.click();
  });

  // Cenas rápidas da Casa Inteligente direto no painel
  sceneBtns.forEach((btn) => {
    btn.addEventListener("click", async () => {
      const scene = btn.dataset.scene;
      btn.disabled = true;
      try {
        const res = await fetch("/api/smart-home/scene", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scene }),
        });
        const data = await res.json().catch(() => ({}));
        showNotice(
          res.ok ? `Cena "${scene}" ativada!` : data.error || "Não consegui ativar a cena.",
          res.ok ? 2500 : 5000,
        );
      } catch {
        showNotice("Sem conexão com a casa agora.", 4000);
      } finally {
        btn.disabled = false;
      }
    });
  });

  btnFullscreen.addEventListener("click", () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });
  // Cobre também a saída pela tecla Esc
  document.addEventListener("fullscreenchange", () => {
    btnFullscreen.textContent = document.fullscreenElement ? "Sair" : "Expandir";
  });

  btnFrameToggle.addEventListener("click", () => {
    setRoundFrame(!faceShell.classList.contains("round-frame"));
  });
  vmodeBtns.forEach((btn) => {
    btn.addEventListener("click", () => setVisualMode(btn.dataset.vmode));
  });

  btnNextScaleGif.addEventListener("click", () => {
    triggerNextScaleReaction();
  });

  btnToggleSubtitles.addEventListener("click", () => setSubtitles(!subtitlesEnabled));

  $("row-gps").hidden = androidApp; // o app do celular não pede a permissão de localização
  btnLocation.addEventListener("click", () => {
    if (!("geolocation" in navigator)) return;
    btnLocation.textContent = "Buscando...";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        sharedLocation = {
          latitude: Number(pos.coords.latitude.toFixed(4)),
          longitude: Number(pos.coords.longitude.toFixed(4)),
        };
        sendWs({ type: "set_location", ...sharedLocation });
        btnLocation.textContent = "Ativo";
        btnLocation.classList.remove("active");
        btnLocation.classList.add("connected");
        setConnBadge(badgeGps, "ok", "Ativo");
        if (lblGpsSub) lblGpsSub.textContent = "Localização precisa ativa";
      },
      (err) => {
        const denied = err.code === err.PERMISSION_DENIED;
        btnLocation.textContent = "Tentar de novo";
        setConnBadge(badgeGps, "warn", denied ? "Negado" : "Indisponível");
        if (lblGpsSub) lblGpsSub.textContent = "Usando a cidade do seu perfil";
      },
      { timeout: 8000 },
    );
  });

  function sendTextMsg() {
    const text = txtMsg.value.trim();
    if (!text) return;
    txtMsg.value = "";
    stopAudioPlayback();
    stopRecording(true);
    stopPassiveWakeWord();
    hideMochiGif();
    appendChat("didi", text);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      pendingTexts.push(text);
      showNotice("Sem conexão. Envio assim que voltar.", 4000);
      return;
    }
    // Texto não passa por "listening": digitar nunca liga o microfone
    if (currentState === "sleeping") sendWs({ type: "wake" });
    sendWs({ type: "user_text", text });
  }

  btnSend.addEventListener("click", sendTextMsg);
  txtMsg.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendTextMsg();
  });

  // Popula grade recolhível de expressões com nomes em português
  for (const expr of window.KIKI_EXPRESSIONS || []) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "expr-chip";
    chip.textContent = EXPR_LABELS_PT[expr] || expr;
    chip.addEventListener("click", () => {
      cancelSleepBlackout();
      reactToGesture(expr, 3500);
      lblScaleInfo.textContent = `Expressão: ${EXPR_LABELS_PT[expr] || expr}`;
    });
    exprGrid.appendChild(chip);
  }

  window.addEventListener("beforeunload", () => {
    if (spotifyPlayer && typeof spotifyPlayer.disconnect === "function") {
      spotifyPlayer.disconnect();
    }
  });

  // Feedback discreto quando volta de uma conexão OAuth (Google / Spotify)
  (function handleOAuthReturnNotice() {
    const params = new URLSearchParams(location.search);
    const connected = params.get("connected");
    if (!connected) return;
    const account = params.get("account");
    const label =
      connected === "spotify"
        ? "✓ Spotify conectado!"
        : connected === "google"
          ? `✓ Google (${account === "faculdade" ? "Faculdade" : "Pessoal"}) conectado!`
          : "✓ Conectado!";
    showNotice(label, 4200);
    history.replaceState(null, "", "/");
  })();

  applySavedPrefs();
  loadMochiCatalog();
  initIntegrationsStatus();
  connectWs();
})();
