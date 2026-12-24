/**
 * Reconhece se quem está falando é o dono da Kiki.
 *
 * Ele lê algumas frases uma vez por aparelho; a média delas vira a "marca da voz", guardada
 * só aqui (localStorage). Depois, cada fala é comparada com essa marca. Os limites vêm das
 * medições do ADR #010. É um mimo para ela chamar só ele pelo apelido, não uma senha.
 */
(() => {
  "use strict";

  const PRINT_KEY = "kiki-voiceprint";
  const MODEL_ID = "campplus-int8-1"; // marcas feitas com outro modelo não servem
  const SAMPLE_RATE = 16_000;

  // Semelhança mínima para ser ele. Fala curta dá nota menor para todo mundo, então pede menos
  const OWNER_MIN = { short: 0.4, long: 0.5 };
  const SHORT_MS = 600;
  const LONG_MS = 1800;
  const OTHER_MAX = 0.35; // abaixo daqui é outra pessoa; no meio, fica na dúvida
  const ENOUGH_SPEECH_MS = 900; // com menos voz que isso não dá para afirmar que é outra pessoa

  const PHRASES = [
    "Kiki, me conta como está o tempo lá fora hoje.",
    "Acende a luz do quarto e coloca uma música tranquila.",
    "Amanhã eu preciso acordar cedo para ir à faculdade.",
    "Você lembra do que a gente conversou ontem à noite?",
    "Kiki, que horas são e o que eu tenho para fazer agora?",
    "Pode deixar, daqui a pouco eu te chamo de novo.",
  ];
  const FAR_FROM = 4; // as últimas são ditas de mais longe
  const PHRASE_MIN_SPEECH_MS = 1200;
  const SAME_VOICE_MIN = 0.4; // uma frase precisa combinar com as anteriores
  const MAX_TRIES = 3;

  // Uma conferência que trava não pode segurar as próximas para sempre
  const WORKER_TIMEOUT_MS = 60_000;
  const LOAD_TIMEOUT_MS = 5 * 60_000; // a primeira carga baixa 23 MB

  let worker = null;
  let lastId = 0;
  const pending = new Map();

  function dropWorker(message) {
    worker?.terminate();
    worker = null;
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer); // senão derrubaria também o próximo worker
      reject(new Error(message));
    }
    pending.clear();
  }

  function ask(message, transfer = []) {
    if (!worker) {
      worker = new Worker("/kiki-voice-worker.js");
      worker.onmessage = ({ data }) => {
        const request = pending.get(data.id);
        if (!request) return;
        pending.delete(data.id);
        clearTimeout(request.timer);
        if (data.ok) request.resolve(data);
        else request.reject(new Error(data.error));
      };
      worker.onerror = () => dropWorker("o reconhecedor de voz parou");
    }
    return new Promise((resolve, reject) => {
      const id = ++lastId;
      const limitMs = message.type === "load" ? LOAD_TIMEOUT_MS : WORKER_TIMEOUT_MS;
      const timer = setTimeout(() => dropWorker("o reconhecedor de voz não respondeu"), limitMs);
      pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, ...message }, transfer);
    });
  }

  /** Recebe a gravação como ela veio (webm, ogg ou wav) e devolve a voz em números. */
  async function embed(recording) {
    const audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(recording);
    const samples = audio.getChannelData(0).slice();
    return ask({ type: "embed", samples }, [samples.buffer]);
  }

  const similarity = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

  function average(vectors) {
    const sum = vectors[0].map((_, i) => vectors.reduce((total, vector) => total + vector[i], 0));
    const norm = Math.hypot(...sum);
    return sum.map((value) => value / norm);
  }

  function readPrint() {
    try {
      const saved = JSON.parse(localStorage.getItem(PRINT_KEY));
      return saved?.model === MODEL_ID && Array.isArray(saved.voice) ? saved.voice : null;
    } catch {
      return null;
    }
  }

  let print = readPrint();

  function ownerMinimum(speechMs) {
    const length = Math.min(1, Math.max(0, (speechMs - SHORT_MS) / (LONG_MS - SHORT_MS)));
    return OWNER_MIN.short + (OWNER_MIN.long - OWNER_MIN.short) * length;
  }

  /** Compara uma fala com a marca guardada. Nunca falha: sem conseguir ouvir, fica na dúvida. */
  async function identify(recording) {
    try {
      const { embedding, speechMs } = await embed(recording);
      if (!embedding || !print) return { who: "unsure" };
      const score = similarity(embedding, print);
      const minimum = ownerMinimum(speechMs);
      if (score >= minimum) return { who: "owner", score, minimum };
      const isOther = score < OTHER_MAX && speechMs >= ENOUGH_SPEECH_MS;
      return { who: isOther ? "other" : "unsure", score, minimum };
    } catch (error) {
      console.warn("Não deu para conferir a voz:", error);
      return { who: "unsure" };
    }
  }

  /** Grava uma frase: espera ele começar e para quando fica em silêncio. */
  async function recordPhrase(stream, signal) {
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const wave = new Float32Array(analyser.fftSize);
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = ({ data }) => chunks.push(data);

    try {
      await new Promise((resolve, reject) => {
        const startedAt = Date.now();
        let noise = 0.008;
        let loudTicks = 0;
        let lastLoudAt = 0;
        const finish = (settle, value) => {
          clearInterval(timer);
          signal.removeEventListener("abort", onAbort);
          settle(value);
        };
        const onAbort = () => finish(reject, signal.reason);
        signal.addEventListener("abort", onAbort);
        recorder.onstop = () => finish(resolve);
        recorder.onerror = () => finish(reject, new Error("a gravação falhou"));
        const timer = setInterval(() => {
          analyser.getFloatTimeDomainData(wave);
          const level = Math.sqrt(wave.reduce((sum, value) => sum + value * value, 0) / wave.length);
          const now = Date.now();
          if (level > Math.max(0.014, noise * 2.2)) {
            loudTicks += 1;
            lastLoudAt = now;
          } else if (loudTicks < 3) {
            noise = noise * 0.9 + level * 0.1;
          }
          const finished = loudTicks >= 3 && now - lastLoudAt > 1100;
          if ((finished || now - startedAt > 12_000) && recorder.state === "recording") recorder.stop();
        }, 80);
        recorder.start(200);
      });
      return await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer();
    } finally {
      if (recorder.state !== "inactive") recorder.stop();
      context.close().catch(() => {});
    }
  }

  /**
   * Aprende a voz, frase por frase. `onStep` recebe o que mostrar na tela.
   * Só troca a marca antiga quando todas as frases deram certo.
   */
  async function enroll({ onStep, signal }) {
    onStep({ stage: "loading" });
    await ask({ type: "load" });
    signal.throwIfAborted();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    try {
      const voices = [];
      let tries = 0;
      while (voices.length < PHRASES.length) {
        signal.throwIfAborted();
        const index = voices.length;
        const step = { index, total: PHRASES.length, phrase: PHRASES[index], far: index >= FAR_FROM };
        onStep({ stage: "speak", retry: tries > 0, ...step });
        const recording = await recordPhrase(stream, signal);
        onStep({ stage: "checking", ...step });
        const { embedding, speechMs } = await embed(recording);
        signal.throwIfAborted();
        const heard = embedding && speechMs >= PHRASE_MIN_SPEECH_MS;
        if (heard && (index === 0 || similarity(embedding, average(voices)) >= SAME_VOICE_MIN)) {
          voices.push(embedding);
          tries = 0;
        } else if (++tries === MAX_TRIES) {
          throw new Error("Não consegui ouvir bem. Tente num lugar mais silencioso.");
        }
      }
      const voice = average(voices).map((value) => Number(value.toFixed(5)));
      localStorage.setItem(PRINT_KEY, JSON.stringify({ model: MODEL_ID, voice }));
      print = voice;
    } finally {
      stream.getTracks().forEach((track) => track.stop());
    }
  }

  window.KikiVoiceId = {
    get enrolled() {
      return print !== null;
    },
    /** Falso quando os arquivos do modelo não foram publicados ou o navegador não dá conta. */
    async isAvailable() {
      if (!window.Worker || !window.WebAssembly || !window.MediaRecorder) return false;
      const files = ["model.onnx", "ort-wasm-simd-threaded.wasm"];
      const found = await Promise.all(
        files.map((file) => fetch(`/voice-id/${file}`, { method: "HEAD" }).then((res) => res.ok, () => false)),
      );
      return found.every(Boolean);
    },
    /** Deixa o modelo pronto: a primeira carga leva alguns segundos. */
    warmUp: () => ask({ type: "load" }).then(() => {}, () => {}),
    identify,
    enroll,
    forget() {
      localStorage.removeItem(PRINT_KEY);
      print = null;
      dropWorker("a voz foi esquecida");
    },
  };
})();
