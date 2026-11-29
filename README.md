# Processo Seletivo Inteligente

Monorepo npm workspaces com NestJS (`apps/backend`), painel admin Next.js (`apps/admin-web`), PWA de candidatos Next.js (`apps/candidate-app`) e schema Postgres em `database/`.

## Docker (db + backend + admin-web + candidate-app)

Há **dois fluxos** de deploy, controlados por variáveis de ambiente em `.env`
(que **não** é versionado — apenas `.env.sample` é commitado):

| Fluxo | Arquivo | Comportamento |
| --- | --- | --- |
| **Local** | `docker-compose.yaml` | Compila as imagens a partir do `Dockerfile` (`--build`) |
| **Servidor** | `docker-compose.yaml` + `docker-compose.prod.yaml` | Puxa imagens pré-construídas do GHCR (sem build) |

### Produção / operação de servidor (imagens pré-construídas)

No servidor, use o override `docker-compose.prod.yaml`, que remove a seção
`build:` e faz o compose **puxar as imagens publicadas pelo CI** do GHCR:

```bash
cp .env.sample .env
# Ajuste no .env: NEXT_PUBLIC_API_URL, WEB_ORIGIN, etc. (ver tabela abaixo)

# Puxa as imagens mais recentes do GHCR e reinicia os containers
docker compose -f docker-compose.yaml -f docker-compose.prod.yaml pull
docker compose -f docker-compose.yaml -f docker-compose.prod.yaml up -d
```

### Build local (compilar a partir do Dockerfile)

O `docker-compose.yaml` possui seções `build:` apontando para o `Dockerfile`
multi-stage. `docker compose up --build` compila as imagens **localmente** a
partir do `Dockerfile`:

```bash
cp .env.sample .env
docker compose up --build
```

| Serviço | URL |
| --- | --- |
| Admin web | http://localhost:3000 |
| Candidate PWA | http://localhost:3001 |
| Backend API | http://localhost:5005 |
| Swagger | http://localhost:5005/api |
| Postgres | localhost:5432 |
| pgAdmin | `docker compose --profile tools up` → http://localhost:5050 |

Seed logins (dev):

- `joao@teste.com` / `senha123`
- `admin@teste.com` / `admin123`

### Variáveis de ambiente (`.env`)

Copie `.env.sample` para `.env` e ajuste os valores conforme o ambiente:

| Variável | Uso |
| --- | --- |
| `DATABASE_HOST` | host do Postgres (`postgres` no Docker; `localhost` no host) |
| `DATABASE_PORT` | porta do Postgres (5432) |
| `DATABASE_USER` | usuário do banco |
| `DATABASE_PASS` | senha do banco |
| `DATABASE_NAME` | nome do banco |
| `PORT` | porta do backend (5005) |
| `JWT_SECRET_TO_SIGN` | segredo para assinar o JWT |
| `SECRET_OR_KEY` | segredo para validar o JWT (deve ser igual ao de assinatura) |
| `WEB_ORIGIN` | origens CORS permitidas (separadas por vírgula; ex: `http://localhost:3000,http://localhost:3001`) |
| `BACKEND_SERVICE_URL` | URL interna do backend na rede Docker (server-side/SSR; ex: `http://backend:5005`) |
| `NEXT_PUBLIC_API_URL` | URL pública do backend acessível pelo navegador; **inlinada no bundle em build** (ex: `http://localhost:5005` local |
| `REGISTRY` | prefixo das imagens GHCR (ex: `ghcr.io/what-if-junior/processo-seletivo-inteligente`) |
| `IMAGE_TAG` | tag das imagens pré-construídas (ex: `latest`) |
| `BACKEND_PORT` | porta pública do backend no host (5005) |

> **Importante:** `NEXT_PUBLIC_API_URL` é embutida no bundle do navegador
> **em tempo de build**. Por isso, no fluxo de servidor (imagens GHCR) o valor
> correto deve ser definido como **variável de repositório do GitHub Actions**
> (`vars.NEXT_PUBLIC_API_URL`) para o CI publicar a imagem com a URL certa.
> No build local, o valor vem do `build-arg` do `docker-compose.yaml`.

Documentação:

- [docs/architecture.md](docs/architecture.md) — arquitetura, API, Docker, verificação e requisitos
- [docs/er-model.md](docs/er-model.md) — diagrama ER e mapeamento SQL ↔ entities

> Scripts em `database/` só rodam em volume vazio. Após mudar SQL: `docker compose down -v`.

### Aplicar mudanças de schema em um banco existente

`database/` é montado em `/docker-entrypoint-initdb.d`, mas o Postgres só executa
esses arquivos quando o volume está **vazio**. Em um banco já existente, use o
script de migração — ele mantém um ledger em `public.schema_migrations` e aplica
apenas os arquivos pendentes, em ordem lexical:

```bash
npm run db:status      # mostra aplicados e pendentes
npm run db:migrate:dry # lista o que seria aplicado
npm run db:migrate     # aplica os pendentes
```

Cada arquivo roda em uma transação própria junto com o registro no ledger: ou o
schema e o registro entram, ou nada. Se um arquivo falhar, o script para e
informa qual quebrou — os anteriores permanecem aplicados.

Os arquivos de seed (`02_`, `05_`, `07_`, `09_`, `11_`, `99_`) são pulados por
padrão; use `--include-seeds` para incluí-los. Para aplicar um único arquivo:
`./scripts/apply-sql.sh --file 26_w34_webhook_logs.sql`.

> **Banco já populado sem ledger?** Na primeira execução todos os arquivos
> aparecem como pendentes. Se o schema já está completo, rode
> `npm run db:baseline` para marcá-los como aplicados **sem executá-los** — e
> depois `npm run db:migrate` aplica só o que realmente falta.

### Recriar o usuário admin (login 401 após recriar o volume)

`npm run db:migrate` **pula os seeds** — então um banco migrado do zero fica com
o schema completo e **nenhum usuário**, e o login falha com `401`. Para
restaurar apenas o admin/gestor de desenvolvimento, use o seed idempotente:

```bash
npm run db:seed-admin:status   # o admin existe? tem senha? é gestor?
npm run db:seed-admin:dry      # mostra o SQL sem executar
npm run db:seed-admin          # cria/atualiza (padrão: admin@teste.com / admin123)
```

O script pode rodar quantas vezes quiser: ele faz `ON CONFLICT` por e-mail,
reativa a conta (`ativo = true`), regrava a senha e garante a linha em
`Gestores` (sem a qual o JWT sai com `role: "candidato"` e o `/admin` dá 403).
Ele também **adota** um gestor cujo e-mail foi alterado, desde que o CPF já
pertença a alguém que esteja em `Gestores` — nunca sequestra conta de candidato.

Personalização por variáveis de ambiente:

```bash
ADMIN_EMAIL=admin@teste.com \
ADMIN_SENHA=admin123 \
ADMIN_NOME="Maria Gestora" \
ADMIN_CPF=000.000.000-00 \
ADMIN_FUNCAO="Coordenador de Processo Seletivo" \
npm run db:seed-admin
```

> Senhas diferentes de `admin123` exigem o container `backend` no ar (é ele que
> tem o módulo `bcrypt` para gerar o hash). Com o backend parado, o script usa o
> hash pré-calculado de `admin123` e recusa qualquer outra senha.

## Desenvolvimento local (npm workspaces)

Sem Docker, a partir da raiz do monorepo:

```bash
# instala dependências de todos os workspaces
npm install

# backend em modo watch (porta 5005)
npm run dev --workspace=backend

# admin-web (porta 3000)
npm run dev --workspace=admin-web

# candidate-app (porta 3001)
npm run dev --workspace=candidate-app
```

Candidate app tests:

```bash
npm run test -w candidate-app
```

Requer Postgres acessível com as variáveis de `.env` (`DATABASE_HOST=localhost` se o banco estiver no host).



## Production Deployment & Frontend API Configuration

### How `NEXT_PUBLIC_API_URL` Works (Build-Time Inlining)
In Next.js, `NEXT_PUBLIC_*` variables are **inlined into the browser JavaScript bundle at Docker build time (`next build`)**, not read when the container starts. Changing `NEXT_PUBLIC_API_URL` in the VPS `.env` file will **not** update pre-built GHCR images.

If `NEXT_PUBLIC_API_URL` resolves to empty during the GitHub Actions build, both frontends will make relative API requests (`/login`, `/ofertas`, `/carrossel`) to their own ports (`:3000` / `:3001`) instead of the NestJS backend (`:5005`).

---

### 1. Set the GitHub Actions Repository Variable
1. Go to **Settings → Secrets and variables → Actions → Variables** in the GitHub repository.
2. Under **Repository variables** (do **not** use *Secrets* or *Environment variables*, because `.github/workflows/docker-publish.yml` reads `vars.NEXT_PUBLIC_API_URL` at the repository scope without an `environment:` block), click **New repository variable**:
   - **Name:** `NEXT_PUBLIC_API_URL`
   - **Value:** `http://<VPS_IP>:5005` *(or `https://api.<domain>` with HTTPS — do **not** add a trailing slash)*

---

### 2. Rebuild and Push the Frontend Images
1. Open **Actions → Build and Push Docker Images** on GitHub.
2. Click **Run workflow**, choose your target branch, and wait for the build to complete.
   - *Whenever `NEXT_PUBLIC_API_URL` changes (such as switching from HTTP to HTTPS), you must re-run this workflow to bake the new URL into the images.*

---

### 3. Pull and Restart Frontends on the VPS (Without Losing DB Data)
Run the following commands in `/processo-seletivo-inteligente` on the VPS. Never run `docker compose down -v`, as that deletes the PostgreSQL volume.

```bash
# 1. Pull the updated frontend images from GHCR
docker compose -f docker-compose.yaml -f docker-compose.prod.yaml pull admin-web candidate-app

# 2. (Optional) Confirm the backend URL was baked into the bundle
docker run --rm ghcr.io/what-if-junior/processo-seletivo-inteligente-admin-web:latest \
  grep -rn "216.238.111.85:5005" apps/admin-web/.next/ | head -n 3

# 3. Recreate only the frontend containers (leaves postgres and backend untouched)
docker compose -f docker-compose.yaml -f docker-compose.prod.yaml up -d --no-deps --force-recreate admin-web candidate-app
```

---

### 4. Clear Browser Cache After Redeploying
Browsers cache hashed Next.js static chunks (`_next/static/chunks/*`). After pulling a rebuilt frontend image, hard-refresh the page (`Ctrl + Shift + R` / `Cmd + Shift + R`) to force the browser to load the updated bundle.