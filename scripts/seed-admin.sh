#!/usr/bin/env bash
#
# seed-admin.sh — (re)cria o usuário admin/gestor de desenvolvimento.
#
# Por que existe: `database/02_seeds.sql` e `99_seeds.sql` usam INSERT puro
# (sem ON CONFLICT), então NÃO podem ser reexecutados em um banco já populado.
# Quando o volume é recriado e alguém roda `npm run db:migrate` (que pula os
# seeds), o schema fica completo mas sem usuários — e o login falha com 401.
#
# Este script é IDEMPOTENTE: pode rodar quantas vezes quiser. Ele:
#   1. cria/atualiza o usuário admin (senha + ativo = true);
#   2. garante a linha correspondente em "Gestores" (papel 'gestor' no JWT).
#
# Uso:
#   ./scripts/seed-admin.sh                 # aplica (padrão: admin@teste.com / admin123)
#   ./scripts/seed-admin.sh --dry-run       # mostra o SQL sem executar
#   ./scripts/seed-admin.sh --status        # só verifica se o admin existe
#
# Personalização (variáveis de ambiente):
#   ADMIN_EMAIL=admin@teste.com
#   ADMIN_SENHA=admin123
#   ADMIN_NOME="Maria Gestora"
#   ADMIN_CPF=000.000.000-00
#   ADMIN_FUNCAO="Coordenador de Processo Seletivo"
#
# Requer: docker compose com o serviço `postgres` em execução.
# Para gerar o hash de uma senha diferente de `admin123`, o container `backend`
# precisa estar no ar (ele tem o módulo `bcrypt`).
#
set -euo pipefail

# ── Configuração ─────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

SERVICE="${POSTGRES_SERVICE:-postgres}"
DB_USER="${DATABASE_USER:-candidato}"
DB_NAME="${DATABASE_NAME:-processo_seletivo}"

ADMIN_EMAIL="${ADMIN_EMAIL:-admin@teste.com}"
ADMIN_SENHA="${ADMIN_SENHA:-admin123}"
ADMIN_NOME="${ADMIN_NOME:-Maria Gestora}"
ADMIN_CPF="${ADMIN_CPF:-000.000.000-00}"
ADMIN_FUNCAO="${ADMIN_FUNCAO:-Coordenador de Processo Seletivo}"

# Hash bcrypt (cost 10) de "admin123" — usado como fallback quando o container
# backend não está disponível. Verificado contra database/03_auth.sql.
ADMIN123_HASH='$2b$10$HjmDf1.RAYPnVyCCZxxlO./Ju7Lc3NLnXhnQU/mmDAf0.P4IDhm4m'

# ── Cores (desativadas quando não é TTY) ─────────────────────────────────────
if [[ -t 1 ]]; then
  C_OK=$'\033[0;32m'; C_ERR=$'\033[0;31m'; C_WARN=$'\033[0;33m'
  C_DIM=$'\033[2m'; C_BOLD=$'\033[1m'; C_OFF=$'\033[0m'
else
  C_OK=''; C_ERR=''; C_WARN=''; C_DIM=''; C_BOLD=''; C_OFF=''
fi

info()  { printf '%s\n' "$*"; }
ok()    { printf '%s✔%s %s\n' "$C_OK" "$C_OFF" "$*"; }
warn()  { printf '%s!%s %s\n' "$C_WARN" "$C_OFF" "$*"; }
fail()  { printf '%s✘%s %s\n' "$C_ERR" "$C_OFF" "$*" >&2; }
dim()   { printf '%s%s%s\n' "$C_DIM" "$*" "$C_OFF"; }

usage() {
  sed -n '3,29p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

# ── Helpers ──────────────────────────────────────────────────────────────────
require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    fail "docker não encontrado no PATH"
    exit 1
  fi
  if docker compose ps --status running --services 2>/dev/null | grep -qx "${SERVICE}"; then
    return 0
  fi
  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "${SERVICE}"; then
    return 0
  fi
  fail "serviço/container '${SERVICE}' não está em execução"
  fail "  compose: docker compose up -d ${SERVICE}"
  exit 1
}

# Executa psql no serviço do compose ou em um container avulso.
psql_run() {
  if docker compose ps --status running --services 2>/dev/null | grep -qx "${SERVICE}"; then
    docker compose exec -T "${SERVICE}" \
      psql -v ON_ERROR_STOP=1 -q -U "${DB_USER}" -d "${DB_NAME}" "$@"
  else
    docker exec -i "${SERVICE}" \
      psql -v ON_ERROR_STOP=1 -q -U "${DB_USER}" -d "${DB_NAME}" "$@"
  fi
}

# Executa SQL inline e devolve apenas o valor (sem cabeçalho/alinhamento).
psql_value() {
  if docker compose ps --status running --services 2>/dev/null | grep -qx "${SERVICE}"; then
    docker compose exec -T "${SERVICE}" \
      psql -tAq -U "${DB_USER}" -d "${DB_NAME}" -c "$1"
  else
    docker exec -i "${SERVICE}" \
      psql -tAq -U "${DB_USER}" -d "${DB_NAME}" -c "$1"
  fi
}

# Gera o hash bcrypt da senha. Prefere o container backend (tem `bcrypt`);
# cai para o hash pré-calculado de "admin123" quando ele não está no ar.
hash_password() {
  local plain="$1"

  if docker compose ps --status running --services 2>/dev/null | grep -qx backend; then
    local out
    if out="$(docker compose exec -T backend node -e '
      const bcrypt = require("bcrypt");
      bcrypt.hash(process.argv[1], 10).then((h) => process.stdout.write(h));
    ' "$plain" 2>/dev/null)" && [[ -n "${out}" ]]; then
      printf '%s' "${out}"
      return 0
    fi
  fi

  if [[ "${plain}" == "admin123" ]]; then
    printf '%s' "${ADMIN123_HASH}"
    return 0
  fi

  fail "não foi possível gerar o hash de uma senha customizada"
  fail "  suba o backend (docker compose up -d backend) ou use ADMIN_SENHA=admin123"
  exit 1
}

# ── Argumentos ───────────────────────────────────────────────────────────────
MODE="apply"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --status)  MODE="status" ;;
    -h|--help) usage ;;
    *) fail "argumento desconhecido: $1"; usage ;;
  esac
  shift
done
DRY_RUN="${DRY_RUN:-0}"

require_docker

# ── Sanidade: o schema precisa existir ───────────────────────────────────────
if [[ "$(psql_value "SELECT to_regclass('public.\"Usuarios\"') IS NOT NULL;")" != "t" ]]; then
  fail "tabela \"Usuarios\" não existe em ${DB_NAME}"
  fail "  rode as migrações primeiro: npm run db:migrate"
  exit 1
fi

# ── --status ─────────────────────────────────────────────────────────────────
if [[ "${MODE}" == "status" ]]; then
  info "${C_BOLD}Admin:${C_OFF} ${ADMIN_EMAIL}"
  info ""
  psql_run -v admin_email="${ADMIN_EMAIL}" <<'SQL'
SELECT
  u.id,
  u.email,
  u.ativo,
  (u.senha IS NOT NULL) AS tem_senha,
  (g.id IS NOT NULL)    AS e_gestor
FROM "Usuarios" u
LEFT JOIN "Gestores" g ON g.id_usuario = u.id
WHERE u.email = :'admin_email';
SQL
  exit 0
fi

# ── Monta o SQL ──────────────────────────────────────────────────────────────
HASH="$(hash_password "${ADMIN_SENHA}")"

read -r -d '' SQL_BODY <<'SQL' || true
BEGIN;

-- 1) Adota um gestor existente cujo e-mail foi alterado (mesmo CPF).
--    Só age quando o dono do CPF JÁ é gestor — nunca sequestra conta de
--    candidato. Restaura e-mail, senha e ativo.
UPDATE "Usuarios" u
SET email         = :'admin_email',
    senha         = :'admin_hash',
    ativo         = true,
    atualizado_em = NOW()
WHERE u."CPF" = :'admin_cpf'
  AND u.email <> :'admin_email'
  AND EXISTS (SELECT 1 FROM "Gestores" g WHERE g.id_usuario = u.id)
  AND NOT EXISTS (SELECT 1 FROM "Usuarios" x WHERE x.email = :'admin_email');

-- 2) Usuário admin: cria ou atualiza senha/ativo. Idempotente por e-mail.
INSERT INTO "Usuarios"
  (nome_completo, email, "CPF", data_nascimento, telefone, pcd,
   criado_em, atualizado_em, senha, ativo)
VALUES
  (:'admin_nome', :'admin_email', :'admin_cpf', DATE '1980-01-01',
   '11888888888', false, NOW(), NOW(), :'admin_hash', true)
ON CONFLICT ("email") DO UPDATE
  SET senha         = EXCLUDED.senha,
      ativo         = true,
      atualizado_em = NOW();

-- 3) Papel de gestor (o JWT só recebe role='gestor' se houver linha aqui).
INSERT INTO "Gestores" (id_usuario, funcao)
SELECT u.id, :'admin_funcao'
FROM "Usuarios" u
WHERE u.email = :'admin_email'
  AND NOT EXISTS (
    SELECT 1 FROM "Gestores" g WHERE g.id_usuario = u.id
  );

COMMIT;
SQL

if [[ "${DRY_RUN}" -eq 1 ]]; then
  warn "--dry-run: nada foi executado"
  info ""
  info "${C_DIM}-- parâmetros --${C_OFF}"
  dim "  admin_email  = ${ADMIN_EMAIL}"
  dim "  admin_nome   = ${ADMIN_NOME}"
  dim "  admin_cpf    = ${ADMIN_CPF}"
  dim "  admin_funcao = ${ADMIN_FUNCAO}"
  dim "  admin_hash   = ${HASH}"
  info ""
  info "${C_DIM}-- SQL --${C_OFF}"
  printf '%s\n' "${SQL_BODY}"
  exit 0
fi

# ── Aplica ───────────────────────────────────────────────────────────────────
printf '%s→%s seed admin (%s) ... ' "${C_BOLD}" "${C_OFF}" "${ADMIN_EMAIL}"
if printf '%s\n' "${SQL_BODY}" | psql_run \
  -v admin_email="${ADMIN_EMAIL}" \
  -v admin_nome="${ADMIN_NOME}" \
  -v admin_cpf="${ADMIN_CPF}" \
  -v admin_funcao="${ADMIN_FUNCAO}" \
  -v admin_hash="${HASH}" >/tmp/seed-admin.err 2>&1
then
  printf '%s✔%s\n' "${C_OK}" "${C_OFF}"
else
  printf '%s✘%s\n' "${C_ERR}" "${C_OFF}"
  fail "falha ao criar/atualizar o admin"
  info ""
  sed 's/^/    /' /tmp/seed-admin.err >&2
  info ""
  fail "dica: se o CPF ${ADMIN_CPF} já pertence a outro usuário, use ADMIN_CPF=..."
  rm -f /tmp/seed-admin.err
  exit 1
fi
rm -f /tmp/seed-admin.err

info ""
ok "admin pronto"
dim "  e-mail: ${ADMIN_EMAIL}"
dim "  senha:  ${ADMIN_SENHA}"
dim "  papel:  gestor"
