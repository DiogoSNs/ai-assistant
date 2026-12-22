import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { registerRoutes } from "./app.js";

const PORT = Number(process.env.PORT ?? 3001);

const app = new Hono();
const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

registerRoutes(app, { upgradeWebSocket });

const server = serve(
  {
    fetch: app.fetch,
    port: PORT,
  },
  (info) => {
    console.log(`[brain] Servidor rodando em http://localhost:${info.port}`);
    console.log(`[brain] WebSocket disponível em ws://localhost:${info.port}/ws`);
  },
);

injectWebSocket(server);
