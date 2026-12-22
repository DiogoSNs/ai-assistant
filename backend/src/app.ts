import { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import {
  ClientMessageSchema,
  PROTOCOL_VERSION,
  type ServerMessage,
} from "./protocol/messages.js";
import {
  AssistantSession,
  type SessionConfig,
} from "./session/sessionManager.js";

export interface RegisterRoutesOptions {
  upgradeWebSocket: UpgradeWebSocket;
  sessionConfig?: Partial<SessionConfig>;
}

export function registerRoutes(
  app: Hono,
  { upgradeWebSocket, sessionConfig }: RegisterRoutesOptions,
): Hono {
  app.get("/health", (c) => {
    return c.json({
      status: "ok",
      service: "ai-assistant-brain",
      protocolVersion: PROTOCOL_VERSION,
    });
  });

  app.get(
    "/ws",
    upgradeWebSocket(() => {
      let session: AssistantSession | null = null;

      return {
        onOpen(_event, ws) {
          const send = (message: ServerMessage) => {
            ws.send(JSON.stringify(message));
          };
          session = new AssistantSession(send, sessionConfig);
        },

        onMessage(event, ws) {
          if (!session) return;

          if (typeof event.data !== "string") {
            ws.send(
              JSON.stringify({
                type: "error",
                code: "AUDIO_NOT_ENABLED",
                message: "Streaming de áudio binário será ativado na Etapa 2.",
              } satisfies ServerMessage),
            );
            return;
          }

          let raw: unknown;
          try {
            raw = JSON.parse(event.data);
          } catch {
            ws.send(
              JSON.stringify({
                type: "error",
                code: "INVALID_JSON",
                message: "Mensagem recebida não é um JSON válido.",
              } satisfies ServerMessage),
            );
            return;
          }

          const parsed = ClientMessageSchema.safeParse(raw);
          if (!parsed.success) {
            ws.send(
              JSON.stringify({
                type: "error",
                code: "INVALID_MESSAGE",
                message: parsed.error.issues
                  .map(
                    (issue) =>
                      `${issue.path.join(".") || "root"}: ${issue.message}`,
                  )
                  .join("; "),
              } satisfies ServerMessage),
            );
            return;
          }

          session.handleMessage(parsed.data);
        },

        onClose() {
          session?.dispose();
          session = null;
        },
      };
    }),
  );

  return app;
}
