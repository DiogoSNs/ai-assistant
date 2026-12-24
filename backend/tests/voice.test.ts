import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PROTOCOL_VERSION,
  type ServerMessage,
} from "../src/protocol/messages.js";
import { readPositiveNumber } from "../src/config/env.js";
import { AssistantSession } from "../src/session/sessionManager.js";
import {
  GoogleCloudTtsProvider,
  resolveChirp3VoiceName,
  type TtsUsageRecord,
  type TtsUsageStore,
} from "../src/voice/googleCloudTtsProvider.js";
import {
  MockSttProvider,
  MockTtsProvider,
} from "../src/voice/mockVoiceProviders.js";
import {
  sanitizeTextForSpeech,
  type TTSProvider,
} from "../src/voice/types.js";

describe("Pipeline de Voz na AssistantSession (STT -> Cérebro -> TTS -> playback_end)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("executa user_audio -> transcript -> assistant_audio e só abre janela de 5s após playback_end", async () => {
    vi.useFakeTimers();
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      config: { followUpWindowMs: 5_000, standbyTimeoutMs: 60_000 },
      stt: new MockSttProvider("Oi Kiki, tudo bem?"),
      tts: new MockTtsProvider(),
    });

    await session.handleMessage({
      type: "hello",
      deviceId: "voice-test",
      clientType: "simulator",
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { audio: true },
    });

    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word", keyword: "kiki" });

    // Envia áudio codificado em Base64
    await session.handleMessage({
      type: "user_audio",
      audioBase64: Buffer.from("fake-audio").toString("base64"),
      mimeType: "audio/webm",
    });

    // Verifica que transcreveu, respondeu em texto e emitiu áudio
    expect(events.some((e) => e.type === "transcript" && e.text === "Oi Kiki, tudo bem?")).toBe(true);
    expect(events.some((e) => e.type === "assistant_text")).toBe(true);
    expect(events.some((e) => e.type === "assistant_audio")).toBe(true);

    // Enquanto o áudio toca, a sessão DEVE permanecer em 'speaking' (não disparar 5s cedo)
    expect(session.state).toBe("speaking");
    vi.advanceTimersByTime(10_000);
    expect(session.state).toBe("speaking");

    // Cliente avisa que o áudio acabou -> agora sim abre a janela de 5s!
    await session.handleMessage({ type: "playback_end" });
    expect(session.state).toBe("listening");
    expect(events.at(-1)).toMatchObject({
      type: "state",
      state: "listening",
      followUp: true,
    });

    // Passam 5s sem fala -> volta para standby
    vi.advanceTimersByTime(5_000);
    expect(session.state).toBe("standby");

    session.dispose();
  });

  it("cancela o timer de 5s ao receber speech_start para não cortar frases longas", async () => {
    vi.useFakeTimers();
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      config: { followUpWindowMs: 5_000, standbyTimeoutMs: 60_000 },
      stt: new MockSttProvider("Quero falar uma frase bem longa de continuação"),
      tts: new MockTtsProvider(),
    });

    await session.handleMessage({
      type: "hello",
      deviceId: "voice-test",
      clientType: "simulator",
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { audio: true },
    });
    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word" });
    await session.handleMessage({ type: "user_text", text: "Oi Kiki" });
    await session.handleMessage({ type: "playback_end" });
    expect(session.state).toBe("listening");

    // Usuário começa a falar aos 2s da janela de 5s
    vi.advanceTimersByTime(2_000);
    await session.handleMessage({ type: "speech_start" });

    // Mesmo passando mais 8s (total 10s), NÃO pode cair em standby enquanto ele fala
    vi.advanceTimersByTime(8_000);
    expect(session.state).toBe("listening");

    // Quando ele termina e envia o áudio, ela responde normalmente
    await session.handleMessage({
      type: "user_audio",
      audioBase64: Buffer.from("long-sentence").toString("base64"),
      mimeType: "audio/webm",
    });
    expect(session.state).toBe("speaking");

    session.dispose();
  });

  it("permite trocar a voz com set_voice e aguarda playback_end antes de dormir em 'pode descansar'", async () => {
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      stt: new MockSttProvider("pode descansar"),
      tts: new MockTtsProvider(),
    });

    await session.handleMessage({
      type: "hello",
      deviceId: "voice-test",
      clientType: "simulator",
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { audio: true },
    });
    await session.handleMessage({
      type: "set_voice",
      voice: "Leda",
    });
    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word" });
    await session.handleMessage({
      type: "user_audio",
      audioBase64: Buffer.from("fake-sleep").toString("base64"),
      mimeType: "audio/webm",
    });

    // Ainda falando a despedida com a nova voz escolhida
    expect(session.state).toBe("speaking");
    const audioEvent = events.find((e) => e.type === "assistant_audio");
    expect(audioEvent).toMatchObject({
      type: "assistant_audio",
      voice: "Leda",
    });

    // Terminou de falar a despedida -> entra em sleeping
    await session.handleMessage({ type: "playback_end" });
    expect(session.state).toBe("sleeping");

    session.dispose();
  });

  it("aceita interrupção (barge-in) durante speaking e volta imediatamente para listening", async () => {
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      tts: new MockTtsProvider(),
    });

    await session.handleMessage({
      type: "hello",
      deviceId: "voice-test",
      clientType: "simulator",
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { audio: true },
    });
    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word" });
    await session.handleMessage({ type: "user_text", text: "Me conta uma história" });
    expect(session.state).toBe("speaking");

    await session.handleMessage({ type: "interrupt" });
    expect(session.state).toBe("listening");
    expect(events.at(-1)).toMatchObject({
      type: "state",
      state: "listening",
      reason: "interrupt",
    });

    session.dispose();
  });

  it("emite TTS_ERROR sem derrubar a sessão quando o motor de voz falha", async () => {
    const brokenTts: TTSProvider = {
      name: "broken-tts",
      synthesize: async () => {
        throw new Error("Serviço TTS indisponível");
      },
    };

    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      tts: brokenTts,
    });

    await session.handleMessage({
      type: "hello",
      deviceId: "voice-test",
      clientType: "simulator",
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { audio: true },
    });
    await session.handleMessage({ type: "wake" });
    await session.handleMessage({ type: "wake_word" });
    await session.handleMessage({ type: "user_text", text: "Olá!" });

    expect(events.some((e) => e.type === "error" && e.code === "TTS_ERROR")).toBe(true);
    // O cliente fala com a voz local: só abre o microfone quando ele avisar que terminou
    expect(session.state).toBe("speaking");
    await session.handleMessage({ type: "playback_end" });
    expect(session.state).toBe("listening");

    session.dispose();
  });

  /** Provedor que nunca responde e só termina quando é abortado. */
  const hangUntilAbort = (signal?: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });

  const hello = {
    type: "hello",
    deviceId: "voice-test",
    clientType: "simulator",
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { audio: true },
  } as const;

  it("sai de 'thinking' com STT_ERROR quando a transcrição estoura o tempo", async () => {
    vi.useFakeTimers();
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      config: { voiceTimeoutMs: 1_000 },
      stt: { name: "lento", transcribe: (_a, _m, signal) => hangUntilAbort(signal) },
    });
    await session.handleMessage({ type: "wake" });
    const turn = session.handleMessage({
      type: "user_audio",
      audioBase64: "AAAA",
      mimeType: "audio/webm",
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await turn;

    expect(events.some((e) => e.type === "error" && e.code === "STT_ERROR")).toBe(true);
    // A falha também vira fala: sem isso ela só voltava ao repouso, muda
    expect(events.some((e) => e.type === "assistant_text" && e.text.includes("Pode repetir"))).toBe(true);
    expect(session.state).toBe("standby");
    session.dispose();
  });

  it("avisa TTS_ERROR no timeout da voz e não fica presa em 'speaking' sem playback_end", async () => {
    vi.useFakeTimers();
    const events: ServerMessage[] = [];
    const session = new AssistantSession((msg) => events.push(msg), {
      config: { voiceTimeoutMs: 1_000, followUpWindowMs: 2_000 },
      tts: { name: "lento", synthesize: (_t, _o, signal) => hangUntilAbort(signal) },
    });
    await session.handleMessage(hello);
    await session.handleMessage({ type: "wake" });
    const turn = session.handleMessage({ type: "user_text", text: "Olá!" });
    await vi.advanceTimersByTimeAsync(1_000);
    await turn;

    expect(events.some((e) => e.type === "error" && e.code === "TTS_ERROR")).toBe(true);
    expect(session.state).toBe("speaking");

    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.state).toBe("standby");
    session.dispose();
  });
});

describe("GoogleCloudTtsProvider (Chirp 3: HD, sanitização de fala e trava mensal)", () => {
  it("converte nomes curtos para o ID completo pt-BR-Chirp3-HD-*", () => {
    expect(resolveChirp3VoiceName("Leda")).toBe("pt-BR-Chirp3-HD-Leda");
    expect(resolveChirp3VoiceName("pt-BR-Chirp3-HD-Aoede")).toBe(
      "pt-BR-Chirp3-HD-Aoede",
    );
    // Outra família de voz teria preço e cota diferentes
    expect(resolveChirp3VoiceName("pt-BR-Studio-B")).toBe("pt-BR-Chirp3-HD-Sulafat");
  });

  it("remove emojis e markdown antes da síntese para a Kiki nunca ler nome de emoji", () => {
    expect(
      sanitizeTextForSpeech("Opa! Tudo certo por aqui 😊✨ **Linkin Park** tocando 🎵!"),
    ).toBe("Opa! Tudo certo por aqui Linkin Park tocando!");
    expect(
      sanitizeTextForSpeech("Teste de bandeira 🇧🇷 — com travessão e `código`."),
    ).toBe("Teste de bandeira, com travessão e código.");
    expect(sanitizeTextForSpeech("Oi, eu sou a Kiki!")).toBe(
      "Oi, eu sou a Ki-ki!",
    );
  });

  it("mantém a trava de custo quando o limite no .env está inválido", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const bad of ["850 mil", "-1", "0", "", undefined]) {
      expect(readPositiveNumber(bad, "TTS_MAX_MONTHLY_CHARS")).toBeUndefined();
    }
    expect(readPositiveNumber("500000", "TTS_MAX_MONTHLY_CHARS")).toBe(500_000);
    vi.restoreAllMocks();
  });

  it("bloqueia chamadas antes de ultrapassar a trava mensal configurada", async () => {
    const provider = new GoogleCloudTtsProvider({
      apiKey: "fake-key",
      maxMonthlyChars: 10,
    });

    await expect(
      provider.synthesize(
        "Esta frase tem mais de 10 caracteres",
        { voice: "Leda", mode: "playful" },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/Trava de segurança atingida/);
  });

  it("nunca chama o Google além do limite, nem com falhas de rede ou sessões em paralelo", async () => {
    let saved: TtsUsageRecord | null = null;
    const usageStore: TtsUsageStore = {
      load: () => saved,
      save: (rec) => {
        saved = { ...rec };
      },
    };
    let calls = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls += 1;
      if (calls % 3 === 0) throw new Error("conexão caiu depois do envio");
      return Response.json({ audioContent: "AAAA" });
    });
    const make = () =>
      new GoogleCloudTtsProvider({ apiKey: "fake-key", maxMonthlyChars: 1_000, usageStore });
    const sessions = [make(), make()];

    const phrase = "a".repeat(30);
    for (let i = 0; i < 100; i++) {
      await sessions[i % 2]!
        .synthesize(phrase, { voice: "Sulafat", mode: "playful" }, new AbortController().signal)
        .catch(() => {});
    }
    // 33 x 30 = 990: a 34ª passaria de 1.000 e nem sai do servidor
    expect(calls).toBe(33);
    expect(make().getCharsUsed()).toBe(990);
    fetchMock.mockRestore();
  });

  it("persiste a cota mensal de caracteres entre reinícios do servidor", async () => {
    let saved: TtsUsageRecord | null = null;
    const store: TtsUsageStore = {
      load: () => saved,
      save: (rec) => {
        saved = { ...rec };
      },
    };

    const parts = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      timeZone: "America/Los_Angeles",
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === "year")!.value;
    const m = Number(parts.find((p) => p.type === "month")!.value);
    saved = {
      monthKey: `${y}-${m}`,
      charsUsed: 849_995,
    };

    // Simula um novo processo carregando o contador salvo em disco
    const restarted = new GoogleCloudTtsProvider({
      apiKey: "fake-key",
      maxMonthlyChars: 850_000,
      usageStore: store,
    });

    expect(restarted.getCharsUsed()).toBe(849_995);
    await expect(
      restarted.synthesize(
        "Mais de 5 chars",
        { voice: "Sulafat", mode: "playful" },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/Trava de segurança atingida/);
  });
});
