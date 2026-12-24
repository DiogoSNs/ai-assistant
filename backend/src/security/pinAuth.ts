import { timingSafeEqual as nodeTimingSafeEqual } from "node:crypto";
import type { PinGuard } from "./pinRateLimiter.js";

// ============================================================================
// Autenticação por PIN (Web Crypto timing-safe + Cookie HMAC-SHA256 HttpOnly)
// Compatível 100% com Cloudflare Workers (nodejs_compat) e Node.js local.
// ============================================================================

export const KIKI_SESSION_COOKIE = "kiki_session";
const SESSION_CONTEXT = "kiki-cloud-session-v2";
/** Tamanho mínimo da chave que assina o cookie (o recomendado são 64 caracteres hexadecimais). */
export const MIN_SESSION_SECRET_LENGTH = 32;
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 90; // 90 dias

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Comparação em tempo constante usando SHA-256 (nunca vaza tamanho do segredo). */
export async function constantTimeStringEqual(
  provided: string,
  expected: string,
): Promise<boolean> {
  const encoder = new TextEncoder();
  const [aBuf, bBuf] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);

  const subtleAny = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean;
  };
  if (typeof subtleAny.timingSafeEqual === "function") {
    return subtleAny.timingSafeEqual(aBuf, bBuf);
  }
  return nodeTimingSafeEqual(new Uint8Array(aBuf), new Uint8Array(bBuf));
}

/** Chave aleatória de 256 bits para assinar o cookie quando não há uma configurada. */
export function createSessionSecret(): string {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Token do cookie, assinado com uma chave secreta que só o servidor conhece. O PIN é
 * curto e o código é público: um token feito só do PIN poderia ser calculado por qualquer um.
 * O PIN entra no texto assinado para que trocá-lo desconecte todos os aparelhos.
 */
export async function deriveSessionToken(
  pin: string,
  sessionSecret: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(sessionSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${SESSION_CONTEXT}|${pin}`),
  );
  return toHex(new Uint8Array(sig));
}

/** Lê um cookie específico do header `Cookie`. */
export function getCookieValue(
  cookieHeader: string | null | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      const raw = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

/** Verifica se a requisição está autorizada (via header `X-Kiki-Pin` ou cookie `kiki_session`). */
export async function isRequestAuthorized(
  request: Request,
  expectedPin: string | undefined,
  sessionSecret: string,
): Promise<boolean> {
  const pin = expectedPin?.trim();
  if (!pin) return true; // Sem PIN configurado -> modo dev aberto

  const headerPin = request.headers.get("x-kiki-pin")?.trim();
  if (headerPin) {
    return constantTimeStringEqual(headerPin, pin);
  }

  const cookieToken = getCookieValue(
    request.headers.get("cookie"),
    KIKI_SESSION_COOKIE,
  );
  if (!cookieToken) return false;

  const expectedToken = await deriveSessionToken(pin, sessionSecret);
  return constantTimeStringEqual(cookieToken, expectedToken);
}

export type PinCheck = { ok: true } | { ok: false; retryAfter: number };

/**
 * Confere um PIN digitado respeitando o limite de tentativas. O palpite é anotado antes
 * da resposta: assim, muitas tentativas ao mesmo tempo não passam juntas pelo limite.
 */
export async function verifyPinAttempt(
  provided: string,
  expectedPin: string,
  guard: PinGuard,
  client: string,
): Promise<PinCheck> {
  const retryAfter = await guard.retryAfter(client);
  if (retryAfter > 0) return { ok: false, retryAfter };
  if (!provided) return { ok: false, retryAfter: 0 };

  await guard.recordFailure(client, provided);
  const blockedNow = await guard.retryAfter(client);
  if (blockedNow > 0) return { ok: false, retryAfter: blockedNow };
  if (!(await constantTimeStringEqual(provided, expectedPin))) {
    return { ok: false, retryAfter: 0 };
  }
  await guard.recordSuccess(client);
  return { ok: true };
}

/**
 * Autoriza uma requisição. O PIN no header entra no limite de tentativas; o cookie não,
 * porque é assinado com 256 bits e não dá para adivinhar. Por isso um cookie válido
 * sempre passa, mesmo com o endereço bloqueado.
 */
export async function authorizeRequest(
  request: Request,
  expectedPin: string,
  sessionSecret: string,
  guard: PinGuard,
  client: string,
): Promise<PinCheck> {
  const headerPin = request.headers.get("x-kiki-pin")?.trim();
  if (headerPin) {
    return verifyPinAttempt(headerPin, expectedPin, guard, client);
  }
  const authorized = await isRequestAuthorized(request, expectedPin, sessionSecret);
  return authorized ? { ok: true } : { ok: false, retryAfter: 0 };
}

/** Resposta JSON padrão para PIN ausente/errado (401) ou excesso de tentativas (429). */
export function pinRejectedResponse(retryAfter: number): Response {
  if (retryAfter > 0) {
    const minutes = Math.ceil(retryAfter / 60);
    return Response.json(
      {
        ok: false,
        error: `Muitas tentativas. Espere ${minutes} min e tente de novo.`,
      },
      { status: 429, headers: { "Retry-After": String(retryAfter) } },
    );
  }
  return Response.json(
    { ok: false, error: "PIN incorreto ou ausente." },
    { status: 401 },
  );
}

/**
 * Detecta chamada vinda de outro site aberto no navegador. Apps nativos e scripts
 * não enviam `Origin` e continuam funcionando.
 */
export function isForeignOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== new URL(request.url).host;
  } catch {
    return true;
  }
}

/** Monta o header Set-Cookie seguro (`HttpOnly`, `SameSite=Lax`, `Secure` em HTTPS). */
export async function buildSessionSetCookieHeader(
  pin: string,
  sessionSecret: string,
  isHttps: boolean,
): Promise<string> {
  const token = await deriveSessionToken(pin, sessionSecret);
  const attrs = [
    `${KIKI_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (isHttps) attrs.push("Secure");
  return attrs.join("; ");
}

/** Tela minimalista preto OLED para digitar o PIN apenas na 1ª vez em cada aparelho. */
export function renderPinUnlockHtml(nextPath: string = "/"): string {
  const safeNext =
    nextPath.startsWith("/") && !nextPath.startsWith("//") ? nextPath : "/";

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="theme-color" content="#000000" />
  <title>Kiki</title>
  <link rel="manifest" href="/manifest.json" />
  <link rel="icon" type="image/svg+xml" href="/icon.svg" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; width: 100%; height: 100dvh;
      background: #000000; color: #e6e6e6;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      display: flex; align-items: center; justify-content: center;
      overflow: hidden;
    }
    .ring {
      width: min(86vmin, 380px); height: min(86vmin, 380px);
      border-radius: 9999px;
      border: 2px solid rgba(255,255,255,0.16);
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 18px; padding: 28px;
      box-shadow: 0 0 80px rgba(255,255,255,0.05);
    }
    .eyes { display: flex; gap: 28px; margin-bottom: 4px; }
    .eye {
      width: 34px; height: 48px; border-radius: 13px;
      background: #e6e6e6; box-shadow: inset -3px 3px 0 #ffffff;
    }
    .title { font-size: 13px; color: #94a3b8; letter-spacing: 0.04em; text-align: center; }
    form { display: flex; flex-direction: column; align-items: center; gap: 12px; width: 100%; max-width: 210px; }
    input {
      width: 100%; text-align: center; letter-spacing: 0.32em;
      font-size: 20px; font-weight: 700; padding: 10px 14px;
      border-radius: 999px; border: 1px solid rgba(255,255,255,0.22);
      background: rgba(255,255,255,0.06); color: #ffffff; outline: none;
    }
    input:focus { border-color: #ffffff; }
    button {
      width: 100%; padding: 10px 16px; border-radius: 999px;
      border: none; background: #e6e6e6; color: #000000;
      font-size: 13px; font-weight: 700; cursor: pointer;
    }
    button:hover { background: #ffffff; }
    .err { font-size: 12px; color: #ff6b81; min-height: 16px; text-align: center; }
  </style>
</head>
<body>
  <div class="ring">
    <div class="eyes"><div class="eye"></div><div class="eye"></div></div>
    <div class="title">Digite o PIN para acordar a Kiki</div>
    <form id="pin-form">
      <input id="pin-input" type="password" inputmode="numeric" autocomplete="current-password" placeholder="••••••" aria-label="PIN de acesso" autofocus required />
      <button type="submit">Desbloquear</button>
      <div id="pin-err" class="err" role="alert"></div>
    </form>
  </div>
  <script>
    if (window.kikiDesktop && window.kikiDesktop.setExpanded) {
      window.kikiDesktop.setExpanded(true);
    }
    const form = document.getElementById("pin-form");
    const input = document.getElementById("pin-input");
    const err = document.getElementById("pin-err");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      try {
        const res = await fetch("/auth/pin", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin: input.value.trim() }),
        });
        if (res.ok) {
          location.replace(${JSON.stringify(safeNext)});
          return;
        }
        const body = await res.json().catch(() => ({}));
        err.textContent = res.status === 429 && body.error
          ? body.error
          : "PIN incorreto. Tente novamente.";
        input.value = "";
        input.focus();
      } catch {
        err.textContent = "Falha de conexão com a Kiki.";
      }
    });
  </script>
</body>
</html>`;
}
