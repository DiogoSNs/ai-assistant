import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { registerRoutes } from "./app.js";
import { BrainService } from "./brain/brainService.js";
import {
  createRouterFromEnv,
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
const { tools, activeTools } = createToolsFromEnv();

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
});

const server = serve(
  {
    fetch: app.fetch,
    port: PORT,
  },
  (info) => {
    console.log(`[brain] Kiki rodando em http://localhost:${info.port}`);
    console.log(`[brain] Painel de voz (Etapa 2): http://localhost:${info.port}/voice`);
    console.log(`[brain] WebSocket disponível em ws://localhost:${info.port}/ws`);
    console.log(`[brain] Provedores de IA: ${activeProviders.join(" -> ")}`);
    console.log(`[brain] Ferramentas ativas (Etapa 3A): ${activeTools.join(", ")}`);
    console.log(
      `[brain] Voz: STT=${stt?.name ?? "desligado"} | TTS=${tts?.name ?? "fallback navegador"} (${defaultVoice})`,
    );
    console.log(
      `[brain] Perfil carregado: ${profile.fullName} ("${profile.nickname}")`,
    );
  },
);

injectWebSocket(server);
