/**
 * Transforma uma fala em 192 números que representam o timbre de quem falou.
 *
 * Roda fora da página para o rosto não travar, e dentro do próprio aparelho: nem o som nem
 * os números saem daqui. O modelo é o CAM++ bilíngue da 3D-Speaker (Apache 2.0).
 * Decisões e medições no ADR #010.
 */
"use strict";

const VOICE_FILES = "/voice-id/";
const MODEL = "model.onnx";
const ENGINE = "ort-wasm-simd-threaded.wasm";
const FILES_CACHE = "kiki-voice-id-1"; // trocar o número ao trocar o modelo ou o motor

const SAMPLE_RATE = 16_000;
const FRAME = 400; // 25 ms
const HOP = 160; // 10 ms
const FFT = 512;
const BANDS = 80;
const MAX_SPEECH_FRAMES = 300; // 3 segundos de voz bastam, e no celular cada um custa tempo

const hamming = Float64Array.from({ length: FRAME }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));
const twiddle = Array.from({ length: FFT / 2 }, (_, i) => [
  Math.cos((2 * Math.PI * i) / FFT),
  -Math.sin((2 * Math.PI * i) / FFT),
]);
const melBands = buildMelBands();

/** Filtros triangulares na escala mel, de 20 a 8000 Hz, como no Kaldi. */
function buildMelBands() {
  const mel = (hz) => 1127 * Math.log(1 + hz / 700);
  const low = mel(20);
  const step = (mel(SAMPLE_RATE / 2) - low) / (BANDS + 1);
  return Array.from({ length: BANDS }, (_, band) => {
    const [left, center, right] = [0, 1, 2].map((i) => low + (band + i) * step);
    const weights = [];
    for (let bin = 0; bin < FFT / 2; bin++) {
      const at = mel((bin * SAMPLE_RATE) / FFT);
      const weight = Math.min((at - left) / (center - left), (right - at) / (right - center));
      if (weight > 0) weights.push([bin, weight]);
    }
    return weights;
  });
}

function fftInPlace(re, im) {
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let size = 2; size <= FFT; size <<= 1) {
    const half = size >> 1;
    const stride = FFT / size;
    for (let start = 0; start < FFT; start += size) {
      for (let k = 0; k < half; k++) {
        const [wr, wi] = twiddle[k * stride];
        const a = start + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

/** Quais quadros têm voz: os que se destacam do silêncio, com uma folga em volta. */
function findSpeech(samples, frames) {
  const levels = Float64Array.from({ length: frames }, (_, f) => {
    let sum = 0;
    for (let i = f * HOP; i < f * HOP + FRAME; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / FRAME);
  });
  const sorted = [...levels].sort((a, b) => a - b);
  const loud = sorted[Math.floor(frames * 0.95)];
  const quiet = sorted[Math.floor(frames * 0.1)];
  const threshold = Math.max(loud * 0.1, Math.min(quiet * 1.8, loud * 0.35), 0.001);
  const MARGIN = 6;
  const speech = [];
  let voiced = 0;
  let lastLoud = -Infinity;
  let nextLoud = 0;
  for (let f = 0; f < frames; f++) {
    if (levels[f] > threshold) {
      voiced++;
      lastLoud = f;
    }
    if (nextLoud < f) nextLoud = f;
    while (nextLoud < frames && levels[nextLoud] <= threshold) nextLoud++;
    if (f - lastLoud <= MARGIN || nextLoud - f <= MARGIN) speech.push(f);
  }
  return { speech: speech.slice(0, MAX_SPEECH_FRAMES), speechMs: voiced * 10 };
}

/** Energia por faixa de frequência, a cada 10 ms, só nos quadros com voz. */
function extractFeatures(samples) {
  const frames = samples.length < FRAME ? 0 : 1 + Math.floor((samples.length - FRAME) / HOP);
  if (frames === 0) return { features: null, count: 0, speechMs: 0 };
  const { speech, speechMs } = findSpeech(samples, frames);
  const features = new Float32Array(speech.length * BANDS);
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);

  speech.forEach((frame, row) => {
    const start = frame * HOP;
    let mean = 0;
    for (let i = 0; i < FRAME; i++) mean += samples[start + i];
    mean /= FRAME;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < FRAME; i++) {
      const previous = samples[start + Math.max(0, i - 1)] - mean;
      re[i] = (samples[start + i] - mean - 0.97 * previous) * hamming[i];
    }
    fftInPlace(re, im);
    melBands.forEach((weights, band) => {
      let energy = 0;
      for (const [bin, weight] of weights) energy += weight * (re[bin] * re[bin] + im[bin] * im[bin]);
      features[row * BANDS + band] = Math.log(Math.max(energy, 1.1920929e-7));
    });
  });

  // Tira a média de cada faixa: desconta o microfone e a distância
  for (let band = 0; band < BANDS; band++) {
    let mean = 0;
    for (let row = 0; row < speech.length; row++) mean += features[row * BANDS + band];
    mean /= speech.length || 1;
    for (let row = 0; row < speech.length; row++) features[row * BANDS + band] -= mean;
  }
  return { features, count: speech.length, speechMs };
}

/** Guarda no aparelho: o cache comum do app é pequeno e baixaria os 23 MB de novo toda vez. */
async function loadFiles(names) {
  const cache = await caches.open(FILES_CACHE).catch(() => null);
  const parts = await Promise.all(
    names.map(async (name) => {
      const url = VOICE_FILES + name;
      const saved = await cache?.match(url);
      if (saved) return new Uint8Array(await saved.arrayBuffer());
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`reconhecedor de voz indisponível (${res.status})`);
      await cache?.put(url, res.clone()).catch(() => {});
      return new Uint8Array(await res.arrayBuffer());
    }),
  );
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

let session = null;

function getSession() {
  session ??= (async () => {
    importScripts(`${VOICE_FILES}ort.wasm.min.js`);
    ort.env.wasm.wasmPaths = VOICE_FILES;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = await loadFiles([ENGINE]);
    return ort.InferenceSession.create(await loadFiles([MODEL]));
  })();
  session.catch(() => {
    session = null; // sem internet agora: tenta de novo na próxima
  });
  return session;
}

async function embed(samples) {
  const { features, count, speechMs } = extractFeatures(samples);
  if (count === 0) return { embedding: null, speechMs };
  const model = await getSession();
  const input = new ort.Tensor("float32", features, [1, count, BANDS]);
  const output = await model.run({ [model.inputNames[0]]: input });
  const vector = output[model.outputNames[0]].data;
  const norm = Math.hypot(...vector);
  return { embedding: Array.from(vector, (v) => v / norm), speechMs };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      await getSession();
      self.postMessage({ id: data.id, ok: true });
      return;
    }
    self.postMessage({ id: data.id, ok: true, ...(await embed(data.samples)) });
  } catch (error) {
    self.postMessage({ id: data.id, ok: false, error: String(error?.message ?? error) });
  }
};
