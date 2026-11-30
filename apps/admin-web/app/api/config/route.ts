import { NextResponse } from "next/server";

// Lido em tempo de REQUEST, não de build. `API_URL` não tem o prefixo
// NEXT_PUBLIC_, então o Next NÃO a inlina no bundle — é o único jeito de
// corrigir a URL da API em produção sem reconstruir a imagem.
export const dynamic = "force-dynamic";

export function GET() {
  const apiUrl =
    process.env.API_URL?.trim() ||
    process.env.NEXT_PUBLIC_API_URL?.trim() ||
    "";

  return NextResponse.json(
    { apiUrl },
    { headers: { "Cache-Control": "no-store" } },
  );
}
