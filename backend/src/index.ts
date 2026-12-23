import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { registerRoutes } from "./app.js";
import { BrainService } from "./brain/brainService.js";
import {
  createGoogleAuthFromEnv,
  createRouterFromEnv,
  createSpotifyAuthFromEnv,
  createToolsFromEnv,
  createVoiceProvidersFromEnv,
  loadLocalEnv,
  loadUserProfile,
} from "./config/env.js";

/**
 * Ponto de entrada exclusivo para execução local em Node.js.
 *
 * Na Etapa 6 (deploy 24/7 em Cloudflare Workers), criaremos um arquivo de entrada
 * separado (ex.: src/worker.ts) reaproveitando o mesmo `registerRoutes` sem
 * alterar nenhuma regra de negócio.
 */
loadLocalEnv();

const PORT = Number(process.env.PORT ?? 3001);
const profile = loadUserProfile();
const { router, activeProviders } = createRouterFromEnv();
const { stt, tts, defaultVoice } = createVoiceProvidersFromEnv();
const googleAuth = createGoogleAuthFromEnv();
const spotifyAuth = createSpotifyAuthFromEnv();
const { tools, activeTools } = createToolsFromEnv(
  process.env,
  googleAuth,
  spotifyAuth,
);

const voiceHtmlPath = resolve(process.cwd(), "public", "voice.html");
const getVoiceTestHtml = () => {
  try {
    return readFileSync(voiceHtmlPath, "utf-8");
  } catch {
    return undefined;
  }
};

const app = new Hono();
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

registerRoutes(app, {
  upgradeWebSocket,
  createBrain: () => new BrainService({ router, profile, tools }),
  stt,
  tts,
  defaultVoice,
  voiceTestHtml: getVoiceTestHtml,
  googleAuth,
  spotifyAuth,
});

const server = serve(
  {
    fetch: app.fetch,
    port: PORT,
  },
  (info) => {
    const linked = googleAuth
      .listConnectedAccounts()
      .map((a) => `${a.account}(${a.email ?? "ok"})`);
    const sp = spotifyAuth.getStatus();
    console.log(`[brain] Kiki rodando em http://localhost:${info.port}`);
    console.log(`[brain] Painel de voz: http://localhost:${info.port}/voice`);
    console.log(`[brain] WebSocket disponível em ws://localhost:${info.port}/ws`);
    console.log(`[brain] Provedores de IA: ${activeProviders.join(" -> ")}`);
    console.log(`[brain] Ferramentas ativas (3A+3B+3C): ${activeTools.join(", ")}`);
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
