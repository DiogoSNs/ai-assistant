import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { registerRoutes } from "./app.js";
import { BrainService } from "./brain/brainService.js";
import {
  createGoogleAuthFromEnv,
  createPcControlFromEnv,
  createRouterFromEnv,
  createSmartHomeFromEnv,
  createSpotifyAuthFromEnv,
  createToolsFromEnv,
  createVoiceProvidersFromEnv,
  loadLocalEnv,
  loadUserProfile,
  readPositiveNumber,
} from "./config/env.js";
import { FileMochiGifStore } from "./integrations/mochiGifs.js";
import { FileReminderStore, ReminderService } from "./session/reminders.js";

/**
 * Ponto de entrada exclusivo para execução local em Node.js.
 *
 * Na Etapa 6 (deploy 24/7 em Cloudflare Workers), criaremos um arquivo de entrada
 * separado (ex.: src/worker.ts) reaproveitando o mesmo `registerRoutes` sem
 * alterar nenhuma regra de negócio.
 */
loadLocalEnv();

const PORT = Number(process.env.PORT ?? 3001);
// Só este computador por padrão. Para abrir na rede de casa: HOST=0.0.0.0 + KIKI_ACCESS_PIN
const HOST = process.env.HOST?.trim() || "127.0.0.1";
const accessPin = process.env.KIKI_ACCESS_PIN?.trim() || undefined;
if (!["127.0.0.1", "localhost", "::1"].includes(HOST) && !accessPin) {
  console.error(
    "[brain] HOST abre a Kiki para a rede, mas falta KIKI_ACCESS_PIN no .env. Defina um PIN e rode de novo.",
  );
  process.exit(1);
}
const profile = loadUserProfile();
const { router, activeProviders } = createRouterFromEnv();
const { stt, tts, defaultVoice } = createVoiceProvidersFromEnv();
const googleAuth = createGoogleAuthFromEnv();
const spotifyAuth = createSpotifyAuthFromEnv();
const smartHome = createSmartHomeFromEnv();
const pcControl = createPcControlFromEnv();
const { tools, activeTools } = createToolsFromEnv(
  process.env,
  googleAuth,
  spotifyAuth,
  smartHome,
  pcControl,
);

const publicDir = resolve(process.cwd(), "public");
const readPublicAsset = (filename: string): string | undefined => {
  try {
    return readFileSync(resolve(publicDir, filename), "utf-8");
  } catch {
    return undefined;
  }
};
const readPublicBinary = (filename: string): Uint8Array<ArrayBuffer> | undefined => {
  try {
    return new Uint8Array(readFileSync(resolve(publicDir, filename)));
  } catch {
    return undefined;
  }
};
const getVoiceTestHtml = () => readPublicAsset("voice.html");
const mochiGifs = new FileMochiGifStore();

const app = new Hono();
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

const voiceTimeoutMs = readPositiveNumber(
  process.env.VOICE_TIMEOUT_MS,
  "VOICE_TIMEOUT_MS",
);

registerRoutes(app, {
  upgradeWebSocket,
  sessionConfig: voiceTimeoutMs ? { voiceTimeoutMs } : undefined,
  accessPin,
  createBrain: () => new BrainService({ router, profile, tools }),
  stt,
  tts,
  defaultVoice,
  voiceTestHtml: getVoiceTestHtml,
  readPublicAsset,
  readPublicBinary,
  mochiGifs,
  googleAuth,
  spotifyAuth,
  smartHome,
  pcControl,
  reminders: new ReminderService(new FileReminderStore()),
});

const server = serve(
  {
    fetch: app.fetch,
    port: PORT,
    hostname: HOST,
  },
  (info) => {
    const linked = googleAuth
      .listConnectedAccounts()
      .map((a) => `${a.account}(${a.email ?? "ok"})`);
    const sp = spotifyAuth.getStatus();
    const gifCatalog = mochiGifs.getCatalog();
    console.log(`[brain] Kiki (Corpo Virtual) em http://localhost:${info.port}/`);
    console.log(`[brain] Estúdio técnico de voz: http://localhost:${info.port}/voice`);
    console.log(`[brain] WebSocket disponível em ws://localhost:${info.port}/ws`);
    console.log(
      `[brain] GIFs locais Mochi: ${gifCatalog.total} arquivos em ${gifCatalog.scales.length} escalas`,
    );
    console.log(`[brain] Provedores de IA: ${activeProviders.join(" -> ")}`);
    console.log(
      `[brain] Ferramentas ativas (Etapa 3 + Etapa 4): ${activeTools.join(", ")}`,
    );
    console.log(
      `[brain] Casa Inteligente: ${smartHome.mode === "home-assistant" ? `Home Assistant (${process.env.HA_URL})` : "Simulador Virtual (pronto para HA_URL + HA_TOKEN)"} | PC: ${pcControl.isAvailable() ? pcControl.name : "desligado"}`,
    );
    console.log(
      `[brain] Google OAuth: ${googleAuth.isConfigured() ? (linked.length > 0 ? linked.join(", ") : "configurado (nenhuma conta conectada ainda)") : "aguardando CLIENT_ID/SECRET no .env"}`,
    );
    console.log(
      `[brain] Spotify OAuth: ${sp.configured ? (sp.connected ? `conectado (${sp.displayName ?? "ok"})` : "configurado (aguardando login no /voice)") : "aguardando SPOTIFY_CLIENT_ID/SECRET no .env"}`,
    );
    console.log(
      `[brain] Voz: STT=${stt?.name ?? "desligado"} | TTS=${tts?.name ?? "fallback navegador"} (${defaultVoice})`,
    );
    console.log(
      `[brain] Perfil carregado: ${profile.fullName} ("${profile.nickname}")`,
    );
  },
);

injectWebSocket(server);
