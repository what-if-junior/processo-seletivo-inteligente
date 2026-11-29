/**
 * Nomes de serviço da rede Docker. Um browser NUNCA resolve esses hostnames —
 * só containers na mesma rede. Se um deles vazar para o bundle, o login falha
 * com "Failed to fetch" e a mensagem mostra algo como http://backend:5005.
 */
const DOCKER_SERVICE_HOSTS = new Set([
  "backend",
  "postgres",
  "admin-web",
  "candidate-app",
  "pgadmin",
]);

/**
 * Retorna a URL apenas se ela for alcançável por um browser.
 * Rejeita hostnames internos do Docker (ex.: `http://backend:5005`), que são
 * um erro de configuração comum em compose antigo (`API_URL: http://backend:5005`).
 */
export function browserReachableApiUrl(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  // `backend` (sem ponto) é nome de serviço; `api.exemplo.com` é domínio real.
  const host = parsed.hostname.toLowerCase();
  if (DOCKER_SERVICE_HOSTS.has(host)) return null;

  return value.replace(/\/+$/, "");
}
