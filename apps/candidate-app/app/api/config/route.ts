import { NextResponse } from "next/server";
import { browserReachableApiUrl } from "../../../src/lib/api-url";

// Lido em tempo de REQUEST, não de build. `API_URL` não tem o prefixo
// NEXT_PUBLIC_, então o Next NÃO a inlina no bundle — é o único jeito de
// corrigir a URL da API em produção sem reconstruir a imagem.
export const dynamic = "force-dynamic";

export function GET() {
  // `API_URL` vence (runtime), mas só se o browser conseguir alcançá-la.
  // Um compose antigo pode ter `API_URL: http://backend:5005` — nome de
  // serviço do Docker, inútil para o browser. Nesse caso cai para
  // NEXT_PUBLIC_API_URL (inlinada no build).
  const apiUrl =
    browserReachableApiUrl(process.env.API_URL) ??
    browserReachableApiUrl(process.env.NEXT_PUBLIC_API_URL) ??
    "";

  return NextResponse.json(
    { apiUrl },
    { headers: { "Cache-Control": "no-store" } },
  );
}
