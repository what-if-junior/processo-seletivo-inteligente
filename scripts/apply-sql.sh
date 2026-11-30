#!/usr/bin/env bash
#
# apply-sql.sh — aplica os scripts de `database/*.sql` em ordem, uma única vez.
#
# Por que existe: `database/` é montado em /docker-entrypoint-initdb.d, mas o
# Postgres só executa esses arquivos quando o volume está VAZIO. Em um banco já
# existente, mudanças de schema precisam ser aplicadas manualmente — e os
# arquivos NÃO são idempotentes (usam CREATE TYPE / CREATE TABLE sem IF NOT
# EXISTS), então reexecutá-los quebra com "already exists".
#
# Este script mantém um ledger em `public.schema_migrations` e aplica apenas os
# arquivos ainda não registrados, em ordem lexical.
#
# Uso:
#   ./scripts/apply-sql.sh                 # aplica pendentes
#   ./scripts/apply-sql.sh --dry-run       # lista o que seria aplicado
#   ./scripts/apply-sql.sh --status        # mostra aplicados e pendentes
#   ./scripts/apply-sql.sh --baseline      # marca todos como aplicados (sem rodar)
#   ./scripts/apply-sql.sh --file 26_w34_webhook_logs.sql
#   ./scripts/apply-sql.sh --include-seeds # inclui 02_, 05_, 07_, 09_, 11_, 99_
#
# Requer: docker compose com o serviço `postgres` em execução.
#
set -euo pipefail

# ── Configuração ─────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
SQL_DIR="${REPO_ROOT}/database"

SERVICE="${POSTGRES_SERVICE:-postgres}"
DB_USER="${DATABASE_USER:-candidato}"
DB_NAME="${DATABASE_NAME:-processo_seletivo}"

# Arquivos de seed: dados de exemplo, não schema. Pulados por padrão.
SEED_PATTERN='^(02|05|07|09|11)_|^99_'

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

# ── Helpers ──────────────────────────────────────────────────────────────────
usage() {
  sed -n '3,23p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
}

# Executa SQL no container. Lê de stdin para não depender do path do container.
psql_stdin() {
  psql_run "$@"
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

require_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    fail "docker não encontrado no PATH"
    exit 1
  fi

  # Aceita tanto um serviço do compose quanto um container avulso (útil em testes).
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

# Cria o ledger se ainda não existir.
ensure_ledger() {
  psql_stdin >/dev/null 2>&1 <<'SQL'
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  filename    TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checksum    TEXT
);
SQL
}

# Lista os arquivos .sql do diretório, em ordem lexical.
list_files() {
  find "${SQL_DIR}" -maxdepth 1 -type f -name '*.sql' -printf '%f\n' | sort
}

# Lista os arquivos já aplicados (um por linha).
applied_files() {
  psql_value "SELECT filename FROM public.schema_migrations ORDER BY filename;"
}

# Checksum estável do arquivo (sha256, apenas os 16 primeiros hex).
checksum_of() {
  sha256sum "${SQL_DIR}/$1" | cut -c1-16
}

# ── Ações ────────────────────────────────────────────────────────────────────
MODE="apply"
DRY_RUN=0
INCLUDE_SEEDS=0
ONLY_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)       DRY_RUN=1 ;;
    --status)        MODE="status" ;;
    --baseline)      MODE="baseline" ;;
    --include-seeds) INCLUDE_SEEDS=1 ;;
    --file)          ONLY_FILE="${2:-}"; shift ;;
    -h|--help)       usage ;;
    *) fail "argumento desconhecido: $1"; usage ;;
  esac
  shift
done

require_docker

if [[ ! -d "${SQL_DIR}" ]]; then
  fail "diretório não encontrado: ${SQL_DIR}"
  exit 1
fi

ensure_ledger

# Monta a lista de candidatos respeitando --include-seeds e --file.
declare -a CANDIDATES=()
while IFS= read -r f; do
  [[ -z "${f}" ]] && continue
  if [[ -n "${ONLY_FILE}" && "${f}" != "${ONLY_FILE}" ]]; then
    continue
  fi
  if [[ ${INCLUDE_SEEDS} -eq 0 && "${f}" =~ ${SEED_PATTERN} ]]; then
    continue
  fi
  CANDIDATES+=("${f}")
done < <(list_files)

if [[ ${#CANDIDATES[@]} -eq 0 ]]; then
  warn "nenhum arquivo .sql encontrado em ${SQL_DIR}"
  exit 0
fi

# Mapa de aplicados.
declare -A APPLIED=()
while IFS= read -r f; do
  [[ -n "${f}" ]] && APPLIED["${f}"]=1
done < <(applied_files)

# ── --status ─────────────────────────────────────────────────────────────────
if [[ "${MODE}" == "status" ]]; then
  info "${C_BOLD}Ledger:${C_OFF} public.schema_migrations"
  info ""
  printf '  %-34s %s\n' "ARQUIVO" "ESTADO"
  printf '  %-34s %s\n' "----------------------------------" "------"
  for f in "${CANDIDATES[@]}"; do
    if [[ -n "${APPLIED[${f}]:-}" ]]; then
      printf '  %-34s %s✔ aplicado%s\n' "${f}" "${C_OK}" "${C_OFF}"
    else
      printf '  %-34s %s· pendente%s\n' "${f}" "${C_WARN}" "${C_OFF}"
    fi
  done
  info ""
  pend=0
  for f in "${CANDIDATES[@]}"; do
    [[ -z "${APPLIED[${f}]:-}" ]] && pend=$((pend + 1))
  done
  info "  ${pend} pendente(s) de ${#CANDIDATES[@]} arquivo(s)"
  exit 0
fi

# ── --baseline ───────────────────────────────────────────────────────────────
if [[ "${MODE}" == "baseline" ]]; then
  warn "Marcando arquivos como aplicados SEM executá-los."
  warn "Use apenas em um banco que já tem o schema completo."
  n=0
  for f in "${CANDIDATES[@]}"; do
    if [[ -n "${APPLIED[${f}]:-}" ]]; then
      dim "  = ${f} (já registrado)"
      continue
    fi
    psql_stdin >/dev/null <<SQL
INSERT INTO public.schema_migrations (filename, checksum)
VALUES ('${f}', '$(checksum_of "${f}")')
ON CONFLICT (filename) DO NOTHING;
SQL
    ok "  + ${f}"
    n=$((n + 1))
  done
  info ""
  ok "${n} arquivo(s) marcados como aplicados"
  exit 0
fi

# ── apply / --dry-run ────────────────────────────────────────────────────────
declare -a PENDING=()
for f in "${CANDIDATES[@]}"; do
  [[ -z "${APPLIED[${f}]:-}" ]] && PENDING+=("${f}")
done

if [[ ${#PENDING[@]} -eq 0 ]]; then
  ok "nada a aplicar — banco já está atualizado"
  exit 0
fi

info "${C_BOLD}${#PENDING[@]} arquivo(s) pendente(s):${C_OFF}"
for f in "${PENDING[@]}"; do
  dim "  · ${f}"
done
info ""

if [[ ${DRY_RUN} -eq 1 ]]; then
  warn "--dry-run: nada foi executado"
  exit 0
fi

# Aplica cada arquivo em uma transação própria. Se um falhar, para tudo e
# informa qual arquivo quebrou — os anteriores permanecem aplicados.
applied_count=0
for f in "${PENDING[@]}"; do
  printf '%s→%s %s ... ' "${C_BOLD}" "${C_OFF}" "${f}"
  sum="$(checksum_of "${f}")"

  # Executa o arquivo e registra no ledger na MESMA transação: ou schema +
  # registro, ou nada. ON_ERROR_STOP=1 faz um erro abortar tudo.
  if {
    printf 'BEGIN;\n'
    cat "${SQL_DIR}/${f}"
    printf '\nINSERT INTO public.schema_migrations (filename, checksum)\n'
    printf "VALUES ('%s', '%s') ON CONFLICT (filename) DO NOTHING;\n" "${f}" "${sum}"
    printf 'COMMIT;\n'
  } | psql_stdin >/tmp/apply-sql.err 2>&1
  then
    printf '%s✔%s\n' "${C_OK}" "${C_OFF}"
    applied_count=$((applied_count + 1))
  else
    printf '%s✘%s\n' "${C_ERR}" "${C_OFF}"
    fail "falha ao aplicar ${f}"
    info ""
    sed 's/^/    /' /tmp/apply-sql.err >&2
    info ""
    fail "abortando — ${applied_count} arquivo(s) aplicado(s) antes da falha"
    exit 1
  fi
done

rm -f /tmp/apply-sql.err
info ""
ok "${applied_count} arquivo(s) aplicado(s) com sucesso"
