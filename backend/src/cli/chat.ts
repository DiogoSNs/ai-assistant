import * as readline from "node:readline";
import WebSocket from "ws";
import {
  PROTOCOL_VERSION,
  ServerMessageSchema,
  type ClientMessage,
} from "../protocol/messages.js";

/**
 * Cliente CLI interativo para conversar com a Kiki ao vivo pelo WebSocket.
 *
 * Simula o comportamento do futuro dispositivo no terminal:
 * - /wake   -> toca para acordar a Kiki (sleeping -> standby)
 * - /sleep  -> coloca em modo soneca
 * - /sair   -> encerra o chat
 * - qualquer outra frase -> envia para a Kiki (acordando automaticamente se necessário)
 */
const WS_URL = process.env.WS_URL ?? "ws://localhost:3001/ws";

const ws = new WebSocket(WS_URL);
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

let currentState = "sleeping";

function send(message: ClientMessage): void {
  ws.send(JSON.stringify(message));
}

function prompt(): void {
  rl.setPrompt(`\n[Didi | Kiki=${currentState}] > `);
  rl.prompt();
}

ws.on("open", () => {
  console.log(`\nConectado à Kiki em ${WS_URL}`);
  console.log("Comandos: /wake (acordar) | /sleep (dormir) | /sair");
  console.log('Dica: fale "pode descansar" para ela dormir ou "kiki falando sério agora" para travar modo.\n');

  send({
    type: "hello",
    deviceId: "cli-didi-pc",
    clientType: "cli",
    protocolVersion: PROTOCOL_VERSION,
  });
});

ws.on("message", (data) => {
  const parsed = ServerMessageSchema.safeParse(JSON.parse(data.toString()));
  if (!parsed.success) return;

  const msg = parsed.data;
  switch (msg.type) {
    case "welcome":
      currentState = msg.state;
      console.log(
        `[sistema] Sessão ${msg.sessionId.slice(0, 8)} iniciada (estado: ${msg.state})`,
      );
      prompt();
      break;

    case "state": {
      currentState = msg.state;
      const modeTag = msg.mode
        ? ` | modo: ${msg.mode}${msg.modeLocked ? " [TRAVADO]" : ""}`
        : "";
      const followUpTag = msg.followUp ? " | janela 5s aberta" : "";
      console.log(
        `\n[estado] ${msg.state} | humor: ${msg.mood}${modeTag}${followUpTag}`,
      );
      if (msg.state === "standby" || msg.state === "sleeping") {
        prompt();
      }
      break;
    }

    case "assistant_text":
      console.log(`\nKiki (${msg.mood}/${msg.mode ?? "playful"}): ${msg.text}`);
      prompt();
      break;

    case "error":
      console.error(`\n[erro ${msg.code}] ${msg.message}`);
      prompt();
      break;
  }
});

ws.on("error", (err) => {
  console.error(`\nNão foi possível conectar em ${WS_URL}: ${err.message}`);
  console.error("Certifique-se de rodar `npm run dev` em outro terminal primeiro.");
  rl.close();
  process.exit(1);
});

ws.on("close", () => {
  console.log("\nConexão encerrada.");
  rl.close();
});

rl.on("line", (line) => {
  const input = line.trim();
  if (!input) {
    prompt();
    return;
  }

  if (input === "/sair" || input === "/exit") {
    ws.close();
    return;
  }

  if (input === "/wake") {
    send({ type: "wake" });
    return;
  }

  if (input === "/sleep") {
    send({ type: "sleep", reason: "manual" });
    return;
  }

  // Se estiver dormindo, acorda primeiro para facilitar o teste no terminal
  if (currentState === "sleeping") {
    send({ type: "wake" });
  }
  if (currentState === "standby" || currentState === "sleeping") {
    send({ type: "wake_word", keyword: "kiki" });
  }

  send({ type: "user_text", text: input });
});
