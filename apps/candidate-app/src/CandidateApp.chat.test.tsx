import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CandidateApp from "./CandidateApp";
import { getChatSessionId } from "./lib/api";

type ChatCall = { body: Record<string, unknown> };

/**
 * Substitui o `fetch` global: `/assistant/chat` devolve os `sessionId` na ordem
 * informada (o backend gera um quando o cliente não manda nenhum) e a `resposta`
 * informada, qualquer outra rota devolve 200 vazio.
 */
function stubApi(sessionIds: (string | undefined)[], resposta = "ok") {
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
            resposta,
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

async function openChatAndAsk(
  user: ReturnType<typeof userEvent.setup>,
  {
    pergunta = "Como me inscrever?",
    aguardar = "ok",
  }: { pergunta?: string; aguardar?: string | RegExp } = {},
) {
  await user.click(screen.getByRole("button", { name: /Ajuda/ }));
  await user.click(
    await screen.findByRole("button", { name: /Falar com o assistente/i }),
  );
  const input = await screen.findByPlaceholderText("Digite sua dúvida…");
  await user.type(input, pergunta);
  await user.keyboard("{Enter}");
  await screen.findByText(aguardar);
}

/** Bolha da mensagem que contém `texto` — para escopar asserções ao chat. */
function bubbleOf(texto: HTMLElement): HTMLElement {
  const bubble = texto.closest('div[class*="max-w-["]');
  if (!(bubble instanceof HTMLElement)) {
    throw new Error("bolha da mensagem não encontrada");
  }
  return bubble;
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

describe("CandidateApp chat Markdown", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_USE_MOCKS", "1");
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it("renders the assistant answer as Markdown, not as literal text", async () => {
    stubApi(
      ["srv-uuid-1"],
      [
        "**Como se inscrever**",
        "",
        "1. Abra o curso desejado",
        "2. Toque em INSCREVER-SE",
        "",
        "Detalhes no [edital](https://ifb.edu.br/edital.pdf).",
      ].join("\n"),
    );
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChatAndAsk(user, { aguardar: "Como se inscrever" });

    // O `**` virou elemento — é esta asserção que falha sem o renderizador.
    expect(screen.getByText("Como se inscrever").tagName).toBe("STRONG");
    expect(screen.queryByText(/\*\*/)).toBeNull();

    const lista = screen.getByRole("list");
    expect(within(lista).getAllByRole("listitem")).toHaveLength(2);

    const link = screen.getByRole("link", { name: "edital" });
    expect(link).toHaveAttribute("href", "https://ifb.edu.br/edital.pdf");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("renders GFM tables (remark-gfm wired up)", async () => {
    stubApi(
      ["srv-uuid-1"],
      ["| Etapa | Data |", "| --- | --- |", "| Inscrição | 01/02 |"].join("\n"),
    );
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChatAndAsk(user, { aguardar: "Etapa" });

    const tabela = screen.getByRole("table");
    expect(
      within(tabela).getByRole("columnheader", { name: "Etapa" }),
    ).toBeInTheDocument();
    expect(
      within(tabela).getByRole("cell", { name: "01/02" }),
    ).toBeInTheDocument();
  });

  it("never turns raw HTML from the answer into elements", async () => {
    stubApi(
      ["srv-uuid-1"],
      'Resposta <img src=x onerror="alert(1)"> com html cru',
    );
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChatAndAsk(user, { aguardar: /com html cru/ });

    // O react-markdown só renderiza HTML com `rehype-raw`, que não usamos: se
    // alguém o adicionar, esta asserção passa a falhar.
    const bolha = bubbleOf(screen.getByText(/com html cru/));
    expect(bolha.querySelector("img")).toBeNull();
    expect(bolha.querySelector("script")).toBeNull();
    expect(within(bolha).queryByRole("img")).toBeNull();
  });

  it("keeps the candidate's own message literal", async () => {
    stubApi(["srv-uuid-1"]);
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChatAndAsk(user, { pergunta: "**oi**" });

    // Asteriscos digitados pelo candidato são asteriscos, não negrito.
    expect(screen.getByText("**oi**")).toBeInTheDocument();
    expect(screen.queryByText("oi")).toBeNull();
  });
});

const PERGUNTA_VIGENTES = "Quais são os próximos passos da minha inscrição?";

/**
 * `fetch` com a rota do read model de inscrições instrumentada. `resposta` é o
 * corpo de sucesso; `status` permite exercitar o caminho de não autenticado.
 */
function stubInscricoes({
  status = 200,
  resposta = "**Inscrição 001/2026** — nada pendente.",
}: { status?: number; resposta?: string } = {}) {
  const calls: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/config")) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url.endsWith("/me/inscricoes/vigentes")) {
        calls.push(url);
        if (status !== 200) {
          return new Response(JSON.stringify({ message: "não autenticado" }), {
            status,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ resposta, inscricoes: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }),
  );

  return calls;
}

async function openChat(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /Ajuda/ }));
  await user.click(
    await screen.findByRole("button", { name: /Falar com o assistente/i }),
  );
  return screen.findByPlaceholderText("Digite sua dúvida…");
}

describe("CandidateApp chat personal quick action", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_USE_MOCKS", "1");
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it("answers from /me/inscricoes/vigentes instead of the assistant agent", async () => {
    const calls = stubInscricoes();
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChat(user);

    const acao = await screen.findByRole("button", { name: PERGUNTA_VIGENTES });
    await user.click(acao);

    // O texto vem do read model canônico — o agente (e o n8n) ficam de fora.
    expect(await screen.findByText("Inscrição 001/2026")).toBeInTheDocument();
    expect(calls).toHaveLength(1);

    // A pergunta aparece como mensagem do candidato, como nas FAQs.
    const pergunta = screen.getByText(PERGUNTA_VIGENTES);
    expect(pergunta.closest('div[class*="justify-end"]')).not.toBeNull();
  });

  it("renders the endpoint answer as Markdown", async () => {
    stubInscricoes({
      resposta: "**Próximos passos**\n\n- Envie o RG\n- Acompanhe o cronograma",
    });
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChat(user);
    await user.click(
      await screen.findByRole("button", { name: PERGUNTA_VIGENTES }),
    );

    expect((await screen.findByText("Próximos passos")).tagName).toBe("STRONG");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("asks the candidate to log in when the endpoint answers 401", async () => {
    stubInscricoes({ status: 401 });
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChat(user);
    await user.click(
      await screen.findByRole("button", { name: PERGUNTA_VIGENTES }),
    );

    // 401 é "entre na conta", não "tente de novo": a ação é outra.
    expect(await screen.findByText(/precisa entrar na sua conta/)).toBeInTheDocument();
  });

  it("degrades to a retry message on a transient failure", async () => {
    stubInscricoes({ status: 500 });
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChat(user);
    await user.click(
      await screen.findByRole("button", { name: PERGUNTA_VIGENTES }),
    );

    expect(
      await screen.findByText(/Não consegui consultar a sua inscrição agora/),
    ).toBeInTheDocument();
  });

  it("hides the quick actions after the first message", async () => {
    stubInscricoes();
    const user = userEvent.setup();

    render(<CandidateApp />);
    await openChat(user);
    await user.click(
      await screen.findByRole("button", { name: PERGUNTA_VIGENTES }),
    );
    await screen.findByText("Inscrição 001/2026");

    expect(
      screen.queryByRole("button", { name: PERGUNTA_VIGENTES }),
    ).toBeNull();
  });
});
