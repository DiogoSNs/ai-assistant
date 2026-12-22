import { Hono } from "hono";
import { serve, type ServerType } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { registerRoutes } from "../src/app.js";
import {
  PROTOCOL_VERSION,
  ServerMessageSchema,
  type ServerMessage,
} from "../src/protocol/messages.js";

function nextMessage(ws: WebSocket): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    ws.once("message", (data) => {
      try {
        const parsed = ServerMessageSchema.parse(JSON.parse(data.toString()));
        resolve(parsed);
      } catch (err) {
        reject(err);
      }
    });
    ws.once("error", reject);
  });
}

describe("WebSocket & HTTP /health (contrato de ponta a ponta)", () => {
  let server: ServerType;
  let port: number;

  beforeAll(async () => {
    const app = new Hono();
    const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
    registerRoutes(app, {
      upgradeWebSocket,
      sessionConfig: { followUpWindowMs: 200, standbyTimeoutMs: 5_000 },
    });

    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0 }, (info) => {
        port = info.port;
        resolve();
      });
      injectWebSocket(server);
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("responde 200 OK em GET /health", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      status: "ok",
      service: "ai-assistant-brain",
      protocolVersion: PROTOCOL_VERSION,
    });
  });

  it("valida hello, ping, wake e rejeita JSON inválido via WebSocket", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    // 1. Handshake
    const welcomePromise = nextMessage(ws);
    ws.send(
      JSON.stringify({
        type: "hello",
        deviceId: "test-client",
        clientType: "cli",
        protocolVersion: 1,
      }),
    );
    const welcome = await welcomePromise;
    expect(welcome.type).toBe("welcome");

    // 2. Ping -> Pong
    const pongPromise = nextMessage(ws);
    ws.send(JSON.stringify({ type: "ping", ts: 12345 }));
    const pong = await pongPromise;
    expect(pong).toMatchObject({ type: "pong", ts: 12345 });

    // 3. Wake -> standby
    const wakePromise = nextMessage(ws);
    ws.send(JSON.stringify({ type: "wake" }));
    const wakeState = await wakePromise;
    expect(wakeState).toMatchObject({
      type: "state",
      state: "standby",
      mood: "neutral",
    });

    // 4. Mensagem inválida -> erro estruturado
    const errPromise = nextMessage(ws);
    ws.send(JSON.stringify({ type: "comando_inexistente" }));
    const errMsg = await errPromise;
    expect(errMsg).toMatchObject({
      type: "error",
      code: "INVALID_MESSAGE",
    });

    ws.close();
  });
});
