import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CandidateApp from "./CandidateApp";
import { getChatSessionId } from "./lib/api";

type ChatCall = { body: Record<string, unknown> };

/**
 * Substitui o `fetch` global: `/assistant/chat` devolve os `sessionId` na ordem
 * informada (o backend gera um quando o cliente não manda nenhum), qualquer
 * outra rota devolve 200 vazio.
 */
function stubApi(sessionIds: (string | undefined)[]) {
  const calls: ChatCall[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/config")) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url.endsWith("/assistant/chat")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        calls.push({ body });
        return new Response(
          JSON.stringify({
            resposta: "ok",
            messageId: calls.length,
            sessionId: sessionIds[calls.length - 1],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }),
  );

  return calls;
}

async function openChatAndAsk(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /Ajuda/ }));
  await user.click(
    await screen.findByRole("button", { name: /Falar com o assistente/i }),
  );
  const input = await screen.findByPlaceholderText("Digite sua dúvida…");
  await user.type(input, "Como me inscrever?");
  await user.keyboard("{Enter}");
  await screen.findByText("ok");
}

describe("CandidateApp chat session", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_USE_MOCKS", "1");
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it("omits sessionId on the first message and stores the one the backend returns", async () => {
    const calls = stubApi(["srv-uuid-1"]);
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChatAndAsk(user);

    expect(calls.map((c) => c.body.sessionId)).toEqual([undefined]);
    // Sem isso o n8n recebe a requisição sem `sessionId` e o workflow falha.
    expect(getChatSessionId()).toBe("srv-uuid-1");
  });

  it("reuses the stored session id on the next conversation", async () => {
    const calls = stubApi(["srv-uuid-1", "srv-uuid-1"]);
    const user = userEvent.setup();

    const first = render(<CandidateApp />);
    await openChatAndAsk(user);
    first.unmount();

    // Nova instância do app, mesmo `sessionStorage`: continua a conversa.
    render(<CandidateApp />);
    await openChatAndAsk(user);

    expect(calls.map((c) => c.body.sessionId)).toEqual([
      undefined,
      "srv-uuid-1",
    ]);
  });
});
