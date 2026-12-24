import { afterEach, describe, expect, it, vi } from "vitest";
import { GroqProvider } from "../src/brain/providers/groqProvider.js";

const tools = [
  { name: "set_timer", description: "timer", parameters: { type: "object" as const, properties: {} } },
];
const signal = new AbortController().signal;
const badToolCall = () => Response.json({ error: { code: "tool_use_failed" } }, { status: 400 });

function groqAnswering(responses: Response[]) {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return responses.shift()!;
  });
  return bodies;
}

describe("Groq com chamada de ferramenta defeituosa", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("repete ainda com as ferramentas, em vez de fingir que fez", async () => {
    const bodies = groqAnswering([
      badToolCall(),
      Response.json({
        choices: [{ message: { tool_calls: [{ id: "1", function: { name: "set_timer", arguments: "{}" } }] } }],
      }),
    ]);
    const output = await new GroqProvider({ apiKey: "x" }).generate(
      [{ role: "user", content: "timer de 5 minutos" }],
      signal,
      tools,
    );
    expect(output.kind).toBe("tool_calls");
    expect(bodies[1]?.tools).toBeTruthy();
  });

  it("falhando de novo, desiste para a próxima IA assumir", async () => {
    groqAnswering([badToolCall(), badToolCall()]);
    await expect(
      new GroqProvider({ apiKey: "x" }).generate([{ role: "user", content: "oi" }], signal, tools),
    ).rejects.toMatchObject({ status: 400 });
  });
});
