import { describe, expect, it, vi } from "vitest";
import {
  GoogleAuthManager,
  normalizeAccountLabel,
  type GoogleTokenMap,
  type GoogleTokenStore,
} from "../src/integrations/googleAuth.js";
import {
  createGoogleCalendarTools,
  normalizeCalendarStartIso,
} from "../src/tools/google/calendarTools.js";
import { createGmailReadTool } from "../src/tools/google/gmailTools.js";
import { createGoogleTasksTools } from "../src/tools/google/tasksTools.js";

function createMemoryStore(initial: GoogleTokenMap = {}): GoogleTokenStore {
  let state: GoogleTokenMap = { ...initial };
  return {
    load: () => ({ ...state }),
    save: (next) => {
      state = { ...next };
    },
  };
}

function jsonResponse(body: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("GoogleAuthManager (OAuth 2.0 multi-contas e renovação automática)", () => {
  it("normaliza apelidos de conta como utfpr -> faculdade", () => {
    expect(normalizeAccountLabel("UTFPR")).toBe("faculdade");
    expect(normalizeAccountLabel("Pessoal")).toBe("pessoal");
    expect(normalizeAccountLabel(undefined)).toBe("pessoal");
  });

  it("gera URL OAuth com gmail.readonly, conclui callback e renova token expirado", async () => {
    const store = createMemoryStore();
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        return jsonResponse({
          access_token: "access-token-1",
          refresh_token: "refresh-token-1",
          expires_in: 3600,
        });
      }
      if (url.includes("userinfo")) {
        return jsonResponse({ email: "didi@gmail.com" });
      }
      return jsonResponse({}, 404);
    });

    const auth = new GoogleAuthManager({
      clientId: "client-123",
      clientSecret: "secret-456",
      store,
      fetchImpl: fetchMock,
    });

    const authUrl = new URL(auth.createAuthorizationUrl("pessoal"));
    expect(authUrl.searchParams.get("scope")).toContain("gmail.readonly");
    expect(authUrl.searchParams.get("scope")).not.toContain("gmail.send");

    const state = authUrl.searchParams.get("state")!;
    const linked = await auth.handleCallback("oauth-code-abc", state);
    expect(linked).toEqual({ account: "pessoal", email: "didi@gmail.com" });

    // Força expiração do token para testar renovação automática
    const saved = store.load();
    saved.pessoal!.expiresAt = Date.now() - 5_000;
    store.save(saved);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ access_token: "access-token-renewed", expires_in: 3600 }),
    );

    const fresh = await auth.getAccessToken("pessoal");
    expect(fresh.accessToken).toBe("access-token-renewed");
  });
});

describe("Ferramentas Google Bloco 3B (Agenda, Gmail R/O e Tasks)", () => {
  const ctx = {
    timeZone: "America/Sao_Paulo",
    signal: new AbortController().signal,
  };

  it("conclui o login mesmo após reinício do servidor e recusa state adulterado", async () => {
    const options = {
      clientId: "id",
      clientSecret: "segredo",
      store: { load: () => ({}), save: () => {} },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600 }),
        )) as typeof fetch,
    };
    const state = new URL(
      new GoogleAuthManager(options).createAuthorizationUrl("faculdade"),
    ).searchParams.get("state")!;

    const restarted = new GoogleAuthManager(options);
    await expect(restarted.handleCallback("code", state)).resolves.toMatchObject({
      account: "faculdade",
    });
    await expect(restarted.handleCallback("code", `${state}x`)).rejects.toThrow(
      /inválido/,
    );
  });

  it("lista e cria eventos na Google Agenda", async () => {
    const store = createMemoryStore({
      pessoal: {
        account: "pessoal",
        email: "didi@gmail.com",
        accessToken: "tok-pessoal",
        refreshToken: "ref-pessoal",
        expiresAt: Date.now() + 600_000,
        scopes: [],
      },
    });
    const auth = new GoogleAuthManager({
      clientId: "id",
      clientSecret: "sec",
      store,
    });

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method === "POST" && url.includes("/events")) {
        return jsonResponse({ id: "ev-99", summary: "Reunião Therion" });
      }
      return jsonResponse({
        items: [
          {
            id: "ev-1",
            summary: "Prova de Redes",
            start: { dateTime: "2026-12-23T14:00:00-03:00" },
          },
        ],
      });
    });

    const [listEvents, createEvent] = createGoogleCalendarTools(auth, fetchMock);

    const listOut = JSON.parse(
      await listEvents.execute({ daysAhead: 3 }, ctx),
    );
    expect(listOut.count).toBe(1);
    expect(listOut.events[0].title).toBe("Prova de Redes");

    const createOut = JSON.parse(
      await createEvent.execute(
        {
          title: "Reunião Therion",
          startIso: "2026-12-26T14:00:00-03:00",
          durationMinutes: 60,
        },
        ctx,
      ),
    );
    expect(createOut.created).toBe(true);
    expect(createOut.title).toBe("Reunião Therion");
  });

  it("lê e-mails de múltiplas contas (pessoal + faculdade) quando solicitado", async () => {
    const store = createMemoryStore({
      pessoal: {
        account: "pessoal",
        email: "didi@gmail.com",
        accessToken: "tok-pessoal",
        refreshToken: "ref-1",
        expiresAt: Date.now() + 600_000,
        scopes: [],
      },
      faculdade: {
        account: "faculdade",
        email: "didi@alunos.utfpr.edu.br",
        accessToken: "tok-faculdade",
        refreshToken: "ref-2",
        expiresAt: Date.now() + 600_000,
        scopes: [],
      },
    });
    const auth = new GoogleAuthManager({
      clientId: "id",
      clientSecret: "sec",
      store,
    });

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authHeader = (init?.headers as Record<string, string>)?.Authorization;
      const isFaculdade = authHeader?.includes("tok-faculdade");

      if (url.includes("/messages?")) {
        return jsonResponse({
          messages: [{ id: isFaculdade ? "m-utfpr" : "m-pessoal" }],
        });
      }
      return jsonResponse({
        id: isFaculdade ? "m-utfpr" : "m-pessoal",
        snippet: isFaculdade ? "Nota lançada no Moodle" : "Fatura do cartão",
        payload: {
          headers: [
            { name: "From", value: isFaculdade ? "Professor UTFPR" : "Nubank" },
            {
              name: "Subject",
              value: isFaculdade ? "Trabalho de Sistemas" : "Resumo mensal",
            },
          ],
        },
      });
    });

    const gmailTool = createGmailReadTool(auth, fetchMock);
    const out = JSON.parse(
      await gmailTool.execute({ unreadOnly: true, limit: 4 }, ctx),
    );

    expect(out.accounts).toHaveLength(2);
    expect(out.accounts[0].account).toBe("pessoal");
    expect(out.accounts[1].account).toBe("faculdade");
    expect(out.accounts[1].emails[0].subject).toBe("Trabalho de Sistemas");
  });

  it("lista e cria tarefas no Google Tasks", async () => {
    const store = createMemoryStore({
      pessoal: {
        account: "pessoal",
        email: "didi@gmail.com",
        accessToken: "tok-pessoal",
        refreshToken: "ref-pessoal",
        expiresAt: Date.now() + 600_000,
        scopes: [],
      },
    });
    const auth = new GoogleAuthManager({
      clientId: "id",
      clientSecret: "sec",
      store,
    });

    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "POST") {
        return jsonResponse({ id: "t-2", title: "Comprar ESP32-S3" });
      }
      return jsonResponse({
        items: [{ id: "t-1", title: "Revisar relatório IC", due: "2026-12-25T00:00:00Z" }],
      });
    });

    const [listTasks, createTask] = createGoogleTasksTools(auth, fetchMock);

    const listOut = JSON.parse(await listTasks.execute({ limit: 5 }, ctx));
    expect(listOut.count).toBe(1);
    expect(listOut.tasks[0].title).toBe("Revisar relatório IC");

    const createOut = JSON.parse(
      await createTask.execute(
        { title: "Comprar ESP32-S3", dueDate: "2026-12-28" },
        ctx,
      ),
    );
    expect(createOut.created).toBe(true);
    expect(createOut.title).toBe("Comprar ESP32-S3");
  });

  it("consulta Agenda e Tasks nas duas contas com isolamento de falha e normaliza ISO sem fuso", async () => {
    expect(
      normalizeCalendarStartIso("2026-12-26T14:00:00", "America/Sao_Paulo"),
    ).toBe("2026-12-26T14:00:00-03:00");
    expect(
      normalizeCalendarStartIso("2026-12-26T14:00:00-03:00", "America/Sao_Paulo"),
    ).toBe("2026-12-26T14:00:00-03:00");

    const store = createMemoryStore({
      pessoal: {
        account: "pessoal",
        email: "didi@gmail.com",
        accessToken: "tok-pessoal",
        refreshToken: "ref-1",
        expiresAt: Date.now() + 600_000,
        scopes: [],
      },
      faculdade: {
        account: "faculdade",
        email: "didi@alunos.utfpr.edu.br",
        accessToken: "tok-faculdade",
        refreshToken: "ref-2",
        expiresAt: Date.now() + 600_000,
        scopes: [],
      },
    });
    const auth = new GoogleAuthManager({
      clientId: "id",
      clientSecret: "sec",
      store,
    });

    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const authHeader = (init?.headers as Record<string, string>)?.Authorization;
      if (authHeader?.includes("tok-faculdade")) {
        return jsonResponse({ error: "token revoked" }, 401);
      }
      return jsonResponse({
        items: [
          {
            id: "ev-ok",
            summary: "Dentista",
            title: "Estudar Redes",
            start: { dateTime: "2026-12-23T16:00:00-03:00" },
          },
        ],
      });
    });

    const [listEvents] = createGoogleCalendarTools(auth, fetchMock);
    const [listTasks] = createGoogleTasksTools(auth, fetchMock);

    const calOut = JSON.parse(await listEvents.execute({ daysAhead: 2 }, ctx));
    expect(calOut.accounts).toHaveLength(2);
    expect(calOut.accounts[0].events[0].title).toBe("Dentista");
    expect(calOut.accounts[1].error).toContain("401");

    const tasksOut = JSON.parse(await listTasks.execute({ limit: 5 }, ctx));
    expect(tasksOut.accounts).toHaveLength(2);
    expect(tasksOut.accounts[0].tasks[0].title).toBe("Estudar Redes");
    expect(tasksOut.accounts[1].error).toContain("401");
  });

  it("deduplica refresh_token simultâneo para a mesma conta Google", async () => {
    const store = createMemoryStore({
      pessoal: {
        account: "pessoal",
        email: "didi@gmail.com",
        accessToken: "expired",
        refreshToken: "ref-1",
        expiresAt: Date.now() - 10_000,
        scopes: [],
      },
    });
    let refreshCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      refreshCalls += 1;
      return jsonResponse({ access_token: "fresh-tok", expires_in: 3600 });
    });

    const auth = new GoogleAuthManager({
      clientId: "id",
      clientSecret: "sec",
      store,
      fetchImpl: fetchMock,
    });

    const [a, b] = await Promise.all([
      auth.getAccessToken("pessoal"),
      auth.getAccessToken("pessoal"),
    ]);
    expect(a.accessToken).toBe("fresh-tok");
    expect(b.accessToken).toBe("fresh-tok");
    expect(refreshCalls).toBe(1);
  });
});
