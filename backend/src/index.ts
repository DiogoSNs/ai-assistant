import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { registerRoutes } from "./app.js";
import { BrainService } from "./brain/brainService.js";
import {
  createRouterFromEnv,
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

const app = new Hono();
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

registerRoutes(app, {
  upgradeWebSocket,
  createBrain: () => new BrainService({ router, profile }),
});

const server = serve(
  {
    fetch: app.fetch,
    port: PORT,
  },
  (info) => {
    console.log(`[brain] Kiki rodando em http://localhost:${info.port}`);
    console.log(`[brain] WebSocket disponível em ws://localhost:${info.port}/ws`);
    console.log(`[brain] Provedores de IA: ${activeProviders.join(" -> ")}`);
    console.log(`[brain] Perfil carregado: ${profile.fullName} ("${profile.nickname}")`);
  },
);

injectWebSocket(server);
