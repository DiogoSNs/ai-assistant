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
    /\b(?:pode\s+parar|kiki\s+para|para\s+kiki|sil[eê]ncio|chega|t[aá]\s+bom|beleza\s+entendi|ok\s+entendi|j[aá]\s+entendi|entendi)\b/i;

  const $ = (id) => document.getElementById(id);
  const faceShell = $("face-shell");
  const canvas = $("kiki-canvas");
  const mochiOverlay = $("mochi-overlay");
  const mochiImg = $("mochi-gif");
  const sleepBlackout = $("sleep-blackout");
  const subtitleBar = $("subtitle-bar");
  const btnMenu = $("btn-menu");
  const btnCloseDrawer = $("btn-close-drawer");
  const drawer = $("drawer");

  const lblStatus = $("lbl-status");
  const lblPassive = $("lbl-passive");
  const lblMochiCount = $("lbl-mochi-count");
  const lblScaleInfo = $("lbl-scale-info");
  const lblSpotifyMini = $("lbl-spotify-mini");
  const lblHomeMini = $("lbl-home-mini");

  const btnWake = $("btn-wake");
  const btnListen = $("btn-listen");
  const btnInterrupt = $("btn-interrupt");
  const btnSleep = $("btn-sleep");
  const btnFullscreen = $("btn-fullscreen");
  const btnFrameToggle = $("btn-frame-toggle");
  const btnNextScaleGif = $("btn-next-scale-gif");
  const btnToggleSubtitles = $("btn-toggle-subtitles");
  const btnLocation = $("btn-location");
  const chatBox = $("chat-box");
  const txtMsg = $("txt-msg");
  const btnSend = $("btn-send");
  const exprGrid = $("expr-grid");
  const vmodeBtns = document.querySelectorAll(".vmode-btn");

  // Motor Vetorial 60 FPS
  const face = new window.KikiFaceEngine(canvas);
  face.start();

  // Estado da aplicação
  let ws = null;
  let currentState = "sleeping";
  let followUpWindowMs = 5000;
  let standbyTimeoutMs = 5 * 60_000;
  let followUpEndAt = 0;
  let followUpRaf = null;
  let lastAssistantText = "";
  let visualMode = "hybrid"; // "hybrid" | "vector" | "mochi"
  let subtitlesEnabled = true;
  let subtitleTimer = null;
  let kikiVolume = 1.0;

  // Áudio TTS + Web Audio API (volume firme desde o 1º ms + AnalyserNode pro lip-sync)
  let currentAudio = null;
  let currentBufferSource = null;
  let playbackAudioCtx = null;
  let playbackGain = null;
  let playbackAnalyser = null;
  let lipSyncRaf = null;

  // Microfone / VAD / Escuta passiva
  let mediaStream = null;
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

  const SpeechRecognitionAPI =
    window.SpeechRecognition || window.webkitSpeechRecognition;
  let passiveRecognition = null;
  let passiveActive = false;
  let passiveWakeCooldownUntil = 0;

  // Catálogo e escalas de GIFs do Mochi (standby)
  let mochiCatalog = { available: false, total: 0, scales: [], idlePool: [] };
  let currentScaleIdx = 0;
  let currentStepIdx = 0;
  let lastScaleTapAt = 0;
  let mochiHideTimer = null;
  let mochiIdleTimer = null;
  let mochiVisible = false;

  // Contagem regressiva de sono (-10s tired -> -5s yawn -> 0s sleeping -> +30s tela preta OLED)
  const SLEEP_BLACKOUT_DELAY_MS = 30_000;
  let sleepWarnTiredTimer = null;
  let sleepWarnYawnTimer = null;
  let sleepBlackoutTimer = null;

  // Reações físicas universais (tonta, cafuné, spam de cliques)
  let lastPointerX = 0;
  let lastPointerDir = 0;
  let shakeFlips = [];
  let petActive = false;
  let petPrevX = 0;
  let petDistance = 0;
  let petStartedAt = 0;
  let petStage = 0; // 0 = nenhum, 1 = só olhos (kissy), 2 = apaixonada (loving)
  let petTriggeredThisDrag = false;
  let petLastAt = 0;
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

  function sendWs(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function showSubtitle(text, durationMs = 6000) {
    if (!subtitlesEnabled || !text) return;
    clearTimeout(subtitleTimer);
    subtitleBar.textContent = text;
    subtitleBar.classList.add("visible");
    subtitleTimer = setTimeout(() => {
      subtitleBar.classList.remove("visible");
    }, durationMs);
  }

  function appendChat(who, text) {
    const div = document.createElement("div");
    div.className = `chat-msg ${who}`;
    div.textContent = text;
    chatBox.appendChild(div);
    chatBox.scrollTop = chatBox.scrollHeight;
  }

  async function requestWakeLock() {
    if (!("wakeLock" in navigator) || wakeLockSentinel) return;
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
  });

  // =========================================================================
  // Escalas de GIFs do Mochi (Standby: Contato em Escala + Ocioso Aleatório)
  // =========================================================================

  async function loadMochiCatalog() {
    try {
      const res = await fetch("/api/mochi-gifs");
      if (!res.ok) return;
      mochiCatalog = await res.json();
      lblMochiCount.textContent = `${mochiCatalog.total || 0} GIFs`;
    } catch {}
  }

  function showMochiGif(filename, durationMs = 4600, infoLabel = "") {
    if (!filename) return;
    clearTimeout(mochiHideTimer);
    mochiVisible = true;
    // Cache-bust leve apenas quando repete o mesmo GIF para reiniciar do frame 0
    mochiImg.src = `/api/mochi-gifs/${encodeURIComponent(filename)}?t=${Date.now()}`;
    mochiOverlay.classList.add("visible");
    if (infoLabel) {
      lblScaleInfo.textContent = infoLabel;
    }
    if (durationMs > 0) {
      mochiHideTimer = setTimeout(() => {
        hideMochiGif();
      }, durationMs);
    }
  }

  function hideMochiGif() {
    clearTimeout(mochiHideTimer);
    mochiHideTimer = null;
    mochiVisible = false;
    mochiOverlay.classList.remove("visible");
  }

  function clearIdleGifTimer() {
    clearTimeout(mochiIdleTimer);
    mochiIdleTimer = null;
  }

  function scheduleIdleRandomGif() {
    clearIdleGifTimer();
    if (
      currentState !== "standby" ||
      visualMode === "vector" ||
      !mochiCatalog.available ||
      isAnyMusicPlaying()
    ) {
      return;
    }
    // Entre 22s e 34s sem ninguém mexer em standby -> solta 1 GIF aleatório espontâneo!
    const delay = 22_000 + Math.random() * 12_000;
    mochiIdleTimer = setTimeout(() => {
      if (currentState !== "standby" || mochiVisible || isAnyMusicPlaying()) {
        scheduleIdleRandomGif();
        return;
      }
      const pool = mochiCatalog.idlePool || [];
      if (pool.length > 0) {
        const pick = pool[Math.floor(Math.random() * pool.length)];
        showMochiGif(pick, 4200, `Ociosa em standby: ${pick.replace(".gif", "")}`);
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
      const scale = mochiCatalog.scales[currentScaleIdx];
      const file = scale.files[currentStepIdx];
      const stepNum = currentStepIdx + 1;
      const totalInScale = scale.files.length;

      showMochiGif(
        file,
        visualMode === "mochi" ? 0 : 4800,
        `Escala "${scale.label}" (${stepNum}/${totalInScale}): ${file.replace(".gif", "")}`,
      );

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
      ["winking", "yawn", "dancing"],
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
    if (sleepBlackout) sleepBlackout.classList.remove("active");
  }

  function startSleepBlackoutTimer() {
    cancelSleepBlackout();
    if (currentState !== "sleeping") return;
    sleepBlackoutTimer = setTimeout(() => {
      if (currentState === "sleeping" && sleepBlackout) {
        sleepBlackout.classList.add("active");
      }
    }, SLEEP_BLACKOUT_DELAY_MS);
  }

  function clearSleepCountdownTimers() {
    clearTimeout(sleepWarnTiredTimer);
    clearTimeout(sleepWarnYawnTimer);
    sleepWarnTiredTimer = null;
    sleepWarnYawnTimer = null;
  }

  function scheduleSleepCountdown() {
    clearSleepCountdownTimers();
    if (currentState !== "standby" || standbyTimeoutMs < 15_000) return;

    sleepWarnTiredTimer = setTimeout(() => {
      if (currentState === "standby") {
        hideMochiGif();
        face.setTemporaryExpression("tired", 5_200);
      }
    }, Math.max(1000, standbyTimeoutMs - 10_000));

    sleepWarnYawnTimer = setTimeout(() => {
      if (currentState === "standby") {
        hideMochiGif();
        face.setTemporaryExpression("yawn", 5_200);
      }
    }, Math.max(2000, standbyTimeoutMs - 5_000));
  }

  // =========================================================================
  // Reações Físicas Universais (Tonta @ @, Cafuné e Spam de Cutucadas)
  // =========================================================================

  function triggerDizzyUniversal() {
    hideMochiGif();
    face.setTemporaryExpression("dizzy", 2800);
    lblScaleInfo.textContent = "Tonta! (@ @)";
  }

  function handlePointerMove(e) {
    const rect = faceShell.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    face.setPointer((relX - 0.5) * 2.2, (relY - 0.5) * 2.2, true);

    // 1. Detecção universal de "sacudir muito rápido o mouse" -> Tonta!
    const dx = e.clientX - lastPointerX;
    if (Math.abs(dx) > 22) {
      const dir = dx > 0 ? 1 : -1;
      if (lastPointerDir !== 0 && dir !== lastPointerDir) {
        const now = Date.now();
        shakeFlips.push(now);
        shakeFlips = shakeFlips.filter((ts) => now - ts < 750);
        if (shakeFlips.length >= 5) {
          shakeFlips = [];
          triggerDizzyUniversal();
        }
      }
      lastPointerDir = dir;
      lastPointerX = e.clientX;
    }

    // 2. Detecção universal de "Cafuné" (arrastar devagar na parte superior da carinha):
    //    Começa só com os olhinhos felizes (kissy) -> se continuar fazendo carinho por ~1.5s, fica apaixonada (loving)!
    if (petActive) {
      const stepDist = Math.abs(e.clientX - petPrevX);
      petPrevX = e.clientX;

      if (relY < 0.48 && stepDist > 0 && stepDist < 36) {
        petDistance += stepDist;
        const now = Date.now();
        if (petStartedAt === 0 && petDistance >= 20) {
          petStartedAt = now;
        }

        const pettingDuration = petStartedAt > 0 ? now - petStartedAt : 0;

        // Estágio 1: começou o carinho (~65px) -> mostra só os olhinhos felizes curtindo (kissy)
        if (petStage === 0 && petDistance >= 65) {
          petStage = 1;
          pokeStage = 0;
          pokeStageClicks = 0;
          rapidClicks = [];
          petTriggeredThisDrag = true;
          petLastAt = now;
          hideMochiGif();
          face.setTemporaryExpression("kissy", 2800);
          lblScaleInfo.textContent = "Cafuné: curtindo...";
        } else if (petStage === 1) {
          // Enquanto continua fazendo carinho, mantém os olhinhos e observa se passou o tempinho pra apaixonar
          if (pettingDuration >= 1500 && petDistance >= 220) {
            petStage = 2;
            petLastAt = now;
            hideMochiGif();
            face.setTemporaryExpression("loving", 3400);
            lblScaleInfo.textContent = "Cafuné: apaixonada!";
          } else {
            face.setTemporaryExpression("kissy", 2400);
          }
        } else if (petStage === 2) {
          // Continua apaixonada enquanto o carinho segue
          petLastAt = now;
          face.setTemporaryExpression("loving", 3200);
        }
      }
    }
  }

  faceShell.addEventListener("pointerdown", (e) => {
    petActive = true;
    petPrevX = e.clientX;
    petDistance = 0;
    petStartedAt = 0;
    // Se já estava recebendo carinho há menos de 3.5s, permite continuar evoluindo direto
    petStage = Date.now() - petLastAt < 3500 ? Math.min(petStage, 1) : 0;
    petTriggeredThisDrag = false;
    lastPointerX = e.clientX;
  });

  faceShell.addEventListener("pointermove", handlePointerMove);

  window.addEventListener("pointerup", () => {
    petActive = false;
  });

  faceShell.addEventListener("pointerleave", () => {
    face.setPointer(0, 0, false);
    petActive = false;
  });

  // Acelerômetro no Android antigo -> chacoalhou o celular = tonta (@ @)!
  let lastShakeAt = 0;
  window.addEventListener("devicemotion", (ev) => {
    const acc = ev.accelerationIncludingGravity;
    if (!acc) return;
    const mag = Math.sqrt(
      (acc.x || 0) ** 2 + (acc.y || 0) ** 2 + (acc.z || 0) ** 2,
    );
    if (mag > 22 && Date.now() - lastShakeAt > 2500) {
      lastShakeAt = Date.now();
      triggerDizzyUniversal();
    }
  });

  // Clique principal na carinha da Kiki
  faceShell.addEventListener("click", async () => {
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

    if (currentState === "standby") {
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

    const step = () => {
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
      const coef = gated > smoothedVoiceEnv ? 0.34 : 0.16;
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
        await ctx.resume();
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

    audio.onerror = () => {
      stopLipSync();
      currentAudio = null;
      speakBrowserFallback(lastAssistantText);
    };

    audio.play().catch(() => {
      speakBrowserFallback(lastAssistantText);
    });
  }

  function speakBrowserFallback(text) {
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
      if (currentState === "speaking") sendWs({ type: "playback_end" });
      else if (currentState === "listening") startRecording(true);
    };
    utter.onend = finish;
    utter.onerror = finish;
    window.speechSynthesis.speak(utter);
  }

  async function ensureMicrophone() {
    if (mediaStream) return true;
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micAudioCtx = new AudioContext();
      const source = micAudioCtx.createMediaStreamSource(mediaStream);
      micAnalyser = micAudioCtx.createAnalyser();
      micAnalyser.fftSize = 512;
      source.connect(micAnalyser);
      return true;
    } catch {
      return false;
    }
  }

  function releaseMediaStreamOnly() {
    stopRecording(true);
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
    const ok = await ensureMicrophone();
    if (!ok) return;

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
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      sendWs({
        type: "user_audio",
        audioBase64: btoa(binary),
        mimeType: blob.type || "audio/webm",
      });
    };

    isRecording = true;
    mediaRecorder.start(200);

    const MIN_SPEECH_THRESHOLD = 0.016;
    const SILENCE_AFTER_SPEECH_MS = 950;
    const MIN_SPEECH_MS = 600;
    const MAX_RECORDING_MS = 15000;
    const CALIBRATION_MS = 250;
    let firstLoudAt = 0;
    let noiseFloor = 0.008;
    let noiseSamples = 0;
    let consecutiveLoudTicks = 0;

    // VAD com piso de ruído adaptativo: se houver música tocando nas caixas do PC,
    // mede o nível ambiente e só dispara quando a voz se destaca acima da música!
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
          const requiredTicks = isFollowUp ? 2 : 1;
          if (consecutiveLoudTicks >= requiredTicks) {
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
      } else if (now - recordingStartedAt >= MAX_RECORDING_MS) {
        stopRecording(!speechDetectedInTurn);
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

  function startPassiveWakeWord() {
    if (!SpeechRecognitionAPI || passiveActive || currentState !== "standby" || isRecording) {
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
        passiveWakeCooldownUntil = Date.now() + 1500;
        stopPassiveWakeWord();
        const normalized = `Kiki, ${afterWake}`;
        appendChat("didi", normalized);
        sendWs({ type: "wake_word", keyword: "kiki" });
        sendWs({ type: "user_text", text: normalized });
        return;
      }

      if (afterWake.length < 4) {
        passiveWakeCooldownUntil = Date.now() + 1500;
        stopPassiveWakeWord();
        sendWs({ type: "wake_word", keyword: "kiki" });
      }
    };

    rec.onerror = () => {};
    rec.onend = () => {
      passiveRecognition = null;
      if (passiveActive && currentState === "standby" && !isRecording) {
        passiveActive = false;
        setTimeout(() => startPassiveWakeWord(), 250);
      } else {
        passiveActive = false;
      }
    };

    passiveRecognition = rec;
    try { rec.start(); } catch { passiveActive = false; }
  }

  function startSpeakingInterruptListener() {
    if (!SpeechRecognitionAPI || currentState !== "speaking") return;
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

    rec.onerror = () => {};
    rec.onend = () => {
      passiveRecognition = null;
      if (passiveActive && currentState === "speaking") {
        passiveActive = false;
        setTimeout(() => startSpeakingInterruptListener(), 250);
      } else {
        passiveActive = false;
      }
    };

    passiveRecognition = rec;
    try { rec.start(); } catch { passiveActive = false; }
  }

  function stopPassiveWakeWord() {
    passiveActive = false;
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
    if (currentState !== "standby") return;
    try {
      const res = await fetch("/api/spotify/playback");
      if (!res.ok) return;
      const data = await res.json();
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
        lblSpotifyMini.textContent = 'Spotify: conectando "Kiki (Mesa)"...';
        if (!spotifySdkLoaded) {
          spotifySdkLoaded = true;
          window.onSpotifyWebPlaybackSDKReady = setupSpotifyPlayerInstance;
          const s = document.createElement("script");
          s.src = "https://sdk.scdn.co/spotify-player.js";
          s.async = true;
          document.body.appendChild(s);
        }
      } else {
        lblSpotifyMini.textContent = sp.connected
          ? "Spotify: conectado (reconecte em /voice pro player Kiki)"
          : "Spotify: desconectado (conecte em /voice)";
      }
    } catch {}

    try {
      const shRes = await fetch("/api/smart-home/state");
      const sh = await shRes.json();
      const count = sh.smartHome?.devices?.length || 0;
      const modeLabel =
        sh.smartHome?.provider === "home-assistant" ? "Home Assistant" : "Simulador";
      lblHomeMini.textContent = `Casa Inteligente: ${modeLabel} (${count} dispositivos)`;
    } catch {}
  }

  // =========================================================================
  // WebSocket com o Cérebro
  // =========================================================================

  function updateControlsState() {
    btnWake.disabled = currentState !== "sleeping";
    btnSleep.disabled = currentState === "sleeping";
    btnListen.disabled =
      currentState === "sleeping" || currentState === "thinking" || currentState === "speaking";
    btnInterrupt.disabled = currentState !== "speaking" && currentState !== "thinking";
  }

  function connectWs() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.onopen = () => {
      lblStatus.textContent = "online • aguardando acordar";
      sendWs({
        type: "hello",
        deviceId: "kiki-virtual-body",
        clientType: "simulator",
        protocolVersion: 1,
        capabilities: { audio: true },
      });
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      switch (msg.type) {
        case "welcome":
          followUpWindowMs = msg.config?.followUpWindowMs || 5000;
          standbyTimeoutMs = msg.config?.standbyTimeoutMs || 300_000;
          currentState = msg.state;
          face.setState(msg.state, msg.mood);
          updateControlsState();
          lblStatus.textContent = `${msg.state} • sessão ${msg.sessionId.slice(0, 6)}`;
          if (msg.state === "sleeping") startSleepBlackoutTimer();
          else cancelSleepBlackout();
          break;

        case "state": {
          currentState = msg.state;
          lblStatus.textContent =
            `${msg.state} • ${msg.mood}` + (msg.mode ? ` (${msg.mode})` : "");
          face.setState(msg.state, msg.mood, msg.activity || null);
          updateControlsState();
          updateSpotifyDucking(msg.state, msg.reason || "");

          if (msg.reason === "timer_alert") {
            hideMochiGif();
            face.triggerTimerAlertSequence();
          }

          if (msg.state === "sleeping") {
            stopSpotifyPolling();
            externalSpotifyIsPlaying = false;
            face.setMusicPlaying(false);
            clearSleepCountdownTimers();
            clearIdleGifTimer();
            stopFollowUpTracking();
            stopAudioPlayback();
            stopPassiveWakeWord();
            releaseMediaStreamOnly();
            hideMochiGif();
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
          } else if (msg.state === "listening") {
            stopSpotifyPolling();
            cancelSleepBlackout();
            clearSleepCountdownTimers();
            clearIdleGifTimer();
            hideMochiGif();
            if (msg.followUp) startFollowUpTracking(followUpWindowMs);
            startRecording(Boolean(msg.followUp));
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
          appendChat("kiki", msg.text);
          showSubtitle(msg.text, 7500);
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
          if (msg.frameMode === "round" || msg.frameMode === "fullscreen") {
            const isRound = msg.frameMode === "round";
            faceShell.classList.toggle("round-frame", isRound);
            btnFrameToggle.classList.toggle("active", isRound);
            btnFrameToggle.textContent = isRound ? "Tela Cheia OLED" : "Moldura Redonda";
            setTimeout(() => face.resize(), 300);
            face.resize();
          }
          if (
            msg.visualMode === "hybrid" ||
            msg.visualMode === "vector" ||
            msg.visualMode === "mochi"
          ) {
            visualMode = msg.visualMode;
            vmodeBtns.forEach((b) =>
              b.classList.toggle("active", b.dataset.vmode === visualMode),
            );
            if (visualMode === "vector") {
              hideMochiGif();
              clearIdleGifTimer();
            } else if (visualMode === "mochi" && currentState === "standby") {
              triggerNextScaleReaction();
            } else if (visualMode === "hybrid" && currentState === "standby") {
              hideMochiGif();
              scheduleIdleRandomGif();
            }
          }
          if (typeof msg.subtitles === "boolean") {
            subtitlesEnabled = msg.subtitles;
            btnToggleSubtitles.classList.toggle("active", subtitlesEnabled);
            btnToggleSubtitles.textContent = subtitlesEnabled
              ? "Legendas: ON"
              : "Legendas: OFF";
            if (!subtitlesEnabled) subtitleBar.classList.remove("visible");
          }
          break;

        case "error":
          showSubtitle(`Aviso: ${msg.message}`, 4000);
          if (msg.code === "TTS_ERROR" && lastAssistantText) {
            speakBrowserFallback(lastAssistantText);
          }
          break;
      }
    };

    ws.onclose = () => {
      lblStatus.textContent = "reconectando...";
      stopPassiveWakeWord();
      stopRecording(true);
      setTimeout(connectWs, 2000);
    };
  }

  // =========================================================================
  // Eventos do Painel Lateral
  // =========================================================================

  async function wakeKikiAction() {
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

  function setDrawerOpen(open) {
    drawer.classList.toggle("open", open);
    btnMenu.classList.toggle("open", open);
    drawer.setAttribute("aria-hidden", String(!open));
  }

  btnMenu.addEventListener("click", (e) => {
    e.stopPropagation();
    setDrawerOpen(!drawer.classList.contains("open"));
  });
  btnCloseDrawer.addEventListener("click", () => setDrawerOpen(false));

  btnWake.addEventListener("click", wakeKikiAction);
  btnSleep.addEventListener("click", () => {
    stopAudioPlayback();
    sendWs({ type: "sleep", reason: "manual" });
  });
  btnListen.addEventListener("click", () => {
    hideMochiGif();
    sendWs({ type: "wake_word", keyword: "panel_button" });
  });
  btnInterrupt.addEventListener("click", () => {
    stopAudioPlayback();
    sendWs({ type: "interrupt" });
  });

  btnFullscreen.addEventListener("click", () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  btnFrameToggle.addEventListener("click", () => {
    const isRound = faceShell.classList.toggle("round-frame");
    btnFrameToggle.classList.toggle("active", isRound);
    btnFrameToggle.textContent = isRound ? "Tela Cheia OLED" : "Moldura Redonda";
    setTimeout(() => face.resize(), 300);
    face.resize();
  });

  vmodeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      visualMode = btn.dataset.vmode;
      vmodeBtns.forEach((b) => b.classList.toggle("active", b.dataset.vmode === visualMode));
      if (visualMode === "vector") {
        hideMochiGif();
        clearIdleGifTimer();
      } else if (visualMode === "mochi" && currentState === "standby") {
        triggerNextScaleReaction();
      } else if (visualMode === "hybrid" && currentState === "standby") {
        hideMochiGif();
        scheduleIdleRandomGif();
      }
    });
  });

  btnNextScaleGif.addEventListener("click", () => {
    triggerNextScaleReaction();
  });

  btnToggleSubtitles.addEventListener("click", () => {
    subtitlesEnabled = !subtitlesEnabled;
    btnToggleSubtitles.classList.toggle("active", subtitlesEnabled);
    btnToggleSubtitles.textContent = subtitlesEnabled ? "Legendas: ON" : "Legendas: OFF";
    if (!subtitlesEnabled) subtitleBar.classList.remove("visible");
  });

  btnLocation.addEventListener("click", () => {
    if (!("geolocation" in navigator)) return;
    btnLocation.textContent = "Buscando GPS...";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        sendWs({
          type: "set_location",
          latitude: Number(pos.coords.latitude.toFixed(4)),
          longitude: Number(pos.coords.longitude.toFixed(4)),
        });
        btnLocation.textContent = "GPS Ativo";
        btnLocation.classList.add("active");
      },
      () => {
        btnLocation.textContent = "GPS Recusado";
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
    if (currentState === "sleeping") sendWs({ type: "wake" });
    if (currentState === "standby" || currentState === "sleeping") {
      sendWs({ type: "wake_word", keyword: "text_input" });
    }
    sendWs({ type: "user_text", text });
  }

  btnSend.addEventListener("click", sendTextMsg);
  txtMsg.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendTextMsg();
  });

  // Popula grade de teste rápido das 24 expressões vetoriais 60 FPS
  for (const expr of window.KIKI_EXPRESSIONS || []) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "expr-chip";
    chip.textContent = expr;
    chip.addEventListener("click", () => {
      cancelSleepBlackout();
      hideMochiGif();
      face.setTemporaryExpression(expr, 3500);
      lblScaleInfo.textContent = `Preview vetorial: ${expr}`;
    });
    exprGrid.appendChild(chip);
  }

  window.addEventListener("beforeunload", () => {
    if (spotifyPlayer && typeof spotifyPlayer.disconnect === "function") {
      spotifyPlayer.disconnect();
    }
  });

  loadMochiCatalog();
  initIntegrationsStatus();
  connectWs();
})();
