import { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { BrainService } from "./brain/brainService.js";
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
  /** Adaptador de WebSocket específico do runtime (Node.js local ou Cloudflare Workers). */
  upgradeWebSocket: UpgradeWebSocket;
  /** Sobrescrita opcional dos tempos da sessão (útil em testes automatizados). */
  sessionConfig?: Partial<SessionConfig>;
  /** Fábrica que cria uma instância do Cérebro (Kiki) para cada conexão WebSocket. */
  createBrain?: () => BrainService;
}

/**
 * Registra as rotas HTTP e WebSocket do Cérebro em uma instância Hono.
 *
 * Mantemos este módulo 100% independente do Node.js (sem importar APIs exclusivas
 * de servidor local), permitindo reutilizar exatamente as mesmas rotas quando
 * fizermos o deploy 24/7 na nuvem (Etapa 6).
 */
export function registerRoutes(
  app: Hono,
  { upgradeWebSocket, sessionConfig, createBrain }: RegisterRoutesOptions,
): Hono {
  // Endpoint simples de monitoramento e verificação de saúde do serviço
  app.get("/health", (c) => {
    return c.json({
      status: "ok",
      service: "ai-assistant-brain",
      protocolVersion: PROTOCOL_VERSION,
    });
  });

  // Canal principal em tempo real entre o Corpo (simulador/ESP32) e o Cérebro
  app.get(
    "/ws",
    upgradeWebSocket(() => {
      let session: AssistantSession | null = null;

      return {
        onOpen(_event, ws) {
          const send = (message: ServerMessage) => {
            ws.send(JSON.stringify(message));
          };
          session = new AssistantSession(send, {
            config: sessionConfig,
            brain: createBrain?.(),
          });
        },

        onMessage(event, ws) {
          if (!session) return;

          // Frames binários ficam reservados para o pipeline de voz (Etapa 2)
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

          // 1. Faz o parse seguro do JSON recebido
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

          // 2. Valida o payload contra o contrato oficial (Zod)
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

          // 3. Delega o evento validado para a máquina de estados da sessão
          void session.handleMessage(parsed.data);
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
