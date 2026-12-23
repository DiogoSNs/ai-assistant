import { describe, expect, it } from "vitest";
import {
  PinRateLimiter,
  withFallbackGuard,
  type PinGuard,
} from "../src/security/pinRateLimiter.js";

const failing = (message: string): PinGuard => {
  const fail = async () => {
    throw new Error(message);
  };
  return { retryAfter: fail, recordFailure: fail, recordSuccess: fail };
};

describe("withFallbackGuard", () => {
  it("continua limitando o PIN enquanto o Durable Object roda o código antigo", async () => {
    const guard = withFallbackGuard(
      failing('The RPC receiver does not implement the method "pinRetryAfter".'),
      new PinRateLimiter(),
    );
    expect(await guard.retryAfter("a")).toBe(0);
    for (let i = 0; i < 5; i++) await guard.recordFailure("a", `errado${i}`);
    expect(await guard.retryAfter("a")).toBeGreaterThan(0);
  });

  it("não esconde outros erros do Durable Object", async () => {
    const guard = withFallbackGuard(failing("storage caiu"), new PinRateLimiter());
    await expect(guard.retryAfter("a")).rejects.toThrow("storage caiu");
  });
});
