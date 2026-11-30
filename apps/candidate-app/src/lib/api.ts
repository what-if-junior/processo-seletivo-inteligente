const TOKEN_KEY = "psi.candidate.access_token";

/**
 * `||` e não `??`: quando o build-arg chega vazio (variável do GitHub Actions
 * não definida), o valor inlinado é "" — e `??` NÃO cai no fallback, gerando
 * requests relativos para o próprio :3001.
 */
function buildTimeApiUrl(): string {
  return process.env.NEXT_PUBLIC_API_URL || "http://localhost:5005";
}

let runtimeApiUrl: string | null = null;
let runtimeConfigPromise: Promise<string | null> | null = null;

/**
 * Busca /api/config uma única vez. Esse endpoint lê `API_URL` em tempo de
 * request, então corrigir o `.env` + reiniciar o container basta — sem
 * rebuild da imagem (NEXT_PUBLIC_* é inlinada no build e não muda).
 */
export function loadRuntimeApiUrl(): Promise<string | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (runtimeApiUrl) return Promise.resolve(runtimeApiUrl);
  if (runtimeConfigPromise) return runtimeConfigPromise;

  runtimeConfigPromise = fetch("/api/config", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : null))
    .then((data: { apiUrl?: string } | null) => {
      const value = data?.apiUrl?.trim();
      if (value) runtimeApiUrl = value;
      return runtimeApiUrl;
    })
    .catch(() => null);

  return runtimeConfigPromise;
}

export function getApiBaseUrl(): string {
  if (typeof window === "undefined") {
    return (
      process.env.BACKEND_SERVICE_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      "http://localhost:5005"
    );
  }
  return runtimeApiUrl ?? buildTimeApiUrl();
}

export function getAccessToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.sessionStorage.getItem(TOKEN_KEY);
}

export function setAccessToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
  else window.sessionStorage.removeItem(TOKEN_KEY);
}

const CHAT_SESSION_KEY = "psi.candidate.chat_session";

/**
 * Id da conversa do assistente virtual. O backend gera um quando o cliente não
 * envia, então persistimos o valor devolvido para que as mensagens seguintes
 * continuem a mesma conversa (sem ele o workflow do n8n falha).
 * Em `sessionStorage` — mesmo escopo do token — some ao fechar a aba.
 */
export function getChatSessionId(): string | null {
  if (typeof window === "undefined") return null;
  return window.sessionStorage.getItem(CHAT_SESSION_KEY);
}

export function setChatSessionId(sessionId: string | null): void {
  if (typeof window === "undefined") return;
  if (sessionId) window.sessionStorage.setItem(CHAT_SESSION_KEY, sessionId);
  else window.sessionStorage.removeItem(CHAT_SESSION_KEY);
}

export class ApiError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  const isFormData =
    typeof FormData !== "undefined" && init.body instanceof FormData;
  if (!headers.has("Content-Type") && init.body && !isFormData) {
    headers.set("Content-Type", "application/json");
  }
  const token = getAccessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  // Garante que a URL de runtime (/api/config) foi carregada antes do fetch.
  await loadRuntimeApiUrl();

  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    let body: unknown = undefined;
    try {
      body = await res.json();
    } catch {
      body = await res.text();
    }
    throw new ApiError(res.status, `API ${res.status} ${path}`, body);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Authenticated binary download (e.g. comprovante PDF). */
export async function apiFetchBlob(path: string): Promise<Blob> {
  const headers = new Headers();
  const token = getAccessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  await loadRuntimeApiUrl();

  const res = await fetch(`${getApiBaseUrl()}${path}`, { headers });
  if (!res.ok) {
    let body: unknown = undefined;
    try {
      body = await res.json();
    } catch {
      body = await res.text();
    }
    throw new ApiError(res.status, `API ${res.status} ${path}`, body);
  }
  return res.blob();
}

