import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// ============================================================================
// `state` do OAuth assinado: não depende de memória, então o login conclui mesmo
// se o servidor reiniciar enquanto o usuário está na página do Google/Spotify.
// ============================================================================

const MAX_AGE_MS = 15 * 60_000;

const sign = (body: string, secret: string) =>
  createHmac("sha256", secret).update(`kiki-oauth-state:${body}`).digest("base64url");

export function createSignedState(data: string, secret: string): string {
  const body = Buffer.from(
    JSON.stringify({ data, at: Date.now(), nonce: randomBytes(12).toString("hex") }),
  ).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

/** Devolve os dados originais, ou `null` se for forjado, corrompido ou velho demais. */
export function readSignedState(state: string, secret: string): string | null {
  const [body = "", signature = ""] = state.split(".");
  const given = Buffer.from(signature);
  const expected = Buffer.from(sign(body, secret));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf-8")) as {
      data: string;
      at: number;
    };
    return Date.now() - parsed.at <= MAX_AGE_MS ? parsed.data : null;
  } catch {
    return null;
  }
}
