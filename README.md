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

#### Deploy automático (GitHub Actions)

O deploy de produção é feito por `.github/workflows/docker-publish.yml` **no
branch `db/extra-schemas`**. Um push nesse branch constrói as três imagens,
publica `:latest` no GHCR e então, via SSH, sincroniza `docker-compose.yaml`,
`docker-compose.prod.yaml`, `database/` e `scripts/` para o VPS, faz backup,
aplica as migrações pendentes e recria os containers com health gate.

Regras que esse fluxo garante — não as quebre:

- **Um único publicador de `:latest` — neste branch.** `docker-publish.yml` é o
  único workflow que publica `:latest` e o único que faz deploy. **Mas o `main`
  ainda tem `vultr-deploy.yml` armado em `push: [main]`, e `main` está 427
  arquivos atrás deste branch** (3 arquivos em `database/` contra 29, sem
  `docker-compose.prod.yaml`, sem `scripts/`): qualquer push ao `main` publica
  `:latest` a partir daquele código antigo e derruba a produção. Foi exatamente
  essa a causa da queda. Antes de voltar a commitar em `main`, aposente também
  esse workflow (`workflow_dispatch` apenas).
- **O Postgres nunca é recriado pelo deploy.** O script só toca em `backend`,
  `admin-web` e `candidate-app` (`--no-deps`), nunca roda `down`, e muito menos
  `down -v`.
- **Migrações são aditivas.** Mudança de schema = um novo arquivo
  `database/NN_*.sql` com um número ainda livre — hoje o próximo é `27_`. A ordem
  de aplicação é **lexical**, não numérica, e `10_` e `23_` já são compartilhados
  por dois arquivos cada: repetir um número faz o arquivo novo entrar *no meio*
  dos existentes. O ledger aplica apenas o que falta, cada arquivo em transação
  própria, depois de um `pg_dump`. Passo a passo em
  [Adicionar uma migração](#adicionar-uma-migração).
- **Falha faz rollback.** As imagens em execução são registradas antes do
  `pull`; se o health gate falhar, elas voltam para `:latest` e os containers
  são recriados. O `docker image prune` só roda depois do gate passar.
- **`:latest` é mutável.** Não existe tag imutável para voltar, então o rollback
  manual é re-executar o workflow (`workflow_dispatch`) no último commit bom de
  `db/extra-schemas`, que reconstrói `:latest`.

Se o deploy abortar com `FATAL: this database has N tables ... but the migration
ledger is empty`, é um banco com schema mas sem ledger — em geral porque o volume
foi recriado. Rode **uma vez** o baseline descrito em
[Aplicar mudanças de schema](#aplicar-mudanças-de-schema-em-um-banco-existente).

#### Adicionar uma migração

O ciclo completo de uma mudança de schema em produção:

1. Crie `database/<número livre>_<descrição>.sql`. Hoje o próximo é `27`; não
   reutilize um número já existente (ver a nota de colisão acima).
2. Commit e push para `db/extra-schemas`.
3. O deploy faz o resto: backup, aplica os arquivos pendentes (na prática, só o
   novo) na mesma transação do registro no ledger, `pull` das imagens e recriação
   dos containers com health gate. Nada de rodar SQL à mão no servidor.

A etapa `5/8` imprime o estado do ledger a cada execução:

```text
  0 pendente(s) de 23 arquivo(s)
```

`pendente` é o que será aplicado nesta execução. Um arquivo já registrado **nunca
roda de novo** — mesmo que o conteúdo mude, porque o checksum gravado no ledger
não é comparado depois. Por isso a regra é: nunca edite um `NN_*.sql` já
aplicado, corrija com um arquivo novo.

Os seeds (`02_`, `05_`, `07_`, `09_`, `11_`, `99_`) ficam de fora do deploy; para
recriar o usuário de desenvolvimento veja
[Recriar o usuário admin](#recriar-o-usuário-admin-login-401-após-recriar-o-volume).

#### Variáveis obrigatórias no `.env` do servidor

Além das `DATABASE_*`, o `docker-compose.yaml` interpola exatamente estas
(sete) variáveis; qualquer uma vazia quebra o deploy:

`REGISTRY`, `IMAGE_TAG`, `BACKEND_PORT`, `BACKEND_SERVICE_URL`,
`NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `WEB_ORIGIN`.

O deploy faz preflight dessas chaves (exceto a VAPID, cujo push é *fail-closed*)
e aborta antes de puxar imagens se alguma estiver vazia — porque
`WEB_ORIGIN`/`NEXT_PUBLIC_API_URL` vazias geram um container que **sobe, passa
no healthcheck e está quebrado no navegador**.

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

> Scripts em `database/` só rodam em volume **vazio** — por isso o deploy não
> depende deles. Mudança de schema vai para um novo `database/NN_*.sql` e é
> aplicada pelo ledger (abaixo). **Nunca** rode `docker compose down -v`: isso
> apaga o volume `postgres-data`, ou seja, o banco inteiro.

### Aplicar mudanças de schema em um banco existente

`database/` é montado em `/docker-entrypoint-initdb.d`, mas o Postgres só executa
esses arquivos quando o volume está **vazio**. Em um banco já existente, use o
script de migração — ele mantém um ledger em `public.schema_migrations` e aplica
apenas os arquivos pendentes, em ordem lexical:

> **Em produção isso é automático.** O deploy já roda `./scripts/apply-sql.sh`
> (etapa `5/8`). Os comandos abaixo são o caminho **manual**: desenvolvimento
> local, reparo de um banco, ou operação fora do pipeline.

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

> **Banco com tabelas mas sem ledger?** No `--status` todos os arquivos aparecem
> como pendentes, e `01_schemas.sql` **não** é idempotente (`CREATE TYPE` /
> `CREATE TABLE` sem `IF NOT EXISTS`) — reaplicá-lo sobre um schema existente
> falha no meio do arquivo. É o que acontece quando o volume `postgres-data` é
> recriado: os arquivos de `database/` rodam na inicialização e criam o schema,
> mas **não** escrevem no ledger.
>
> Registre o que já existe, sem executar nada:
>
> ```bash
> DATABASE_USER=candidato DATABASE_NAME=processo_seletivo ./scripts/apply-sql.sh --baseline
> ```
>
> Localmente, o equivalente é `npm run db:baseline`. No servidor rode o script
> direto, como acima — é o comando que o próprio deploy imprime no erro, e ele
> não depende do Node, só do `docker compose` para falar com o Postgres.
>
> O baseline marca só os arquivos de schema; os seeds ficam de fora, como no
> deploy. Depois dele o ledger fica correto de forma **permanente**: só é preciso
> refazer se o volume for recriado de novo. O deploy se recusa a continuar nesse
> estado (`FATAL: ... ledger is empty`) justamente para não reaplicar
> `01_schemas.sql` sobre dados vivos — em vez de tentar adivinhar.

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

### How the API URL reaches the browser

There are **two** layers, and the runtime one wins:

| Layer | Variable | When it is read | Can be changed without rebuild? |
| --- | --- | --- | --- |
| Build-time (fallback) | `NEXT_PUBLIC_API_URL` | `next build` — inlined into the JS bundle | ❌ no |
| **Runtime (preferred)** | `API_URL` | every request, via `GET /api/config` | ✅ **yes** |

Both frontends expose `GET /api/config`, which reads `API_URL` (a non-`NEXT_PUBLIC_`
variable, so Next.js does **not** inline it) and returns `{ "apiUrl": "..." }`.
On the first API call the browser fetches that endpoint once and uses the value
for every subsequent request. `docker-compose.yaml` sets `API_URL` from
`NEXT_PUBLIC_API_URL`, so a single `.env` entry drives both layers.

> **Why this matters:** `NEXT_PUBLIC_*` is frozen at build time. If the GHCR
> image was published with a wrong or empty URL, changing `.env` on the VPS used
> to require a full CI rebuild. Now `docker compose up -d admin-web` is enough.

If `NEXT_PUBLIC_API_URL` resolves to empty during the GitHub Actions build, the
inlined value is `""` — and `"" ?? fallback` does **not** fall back (only `null`
and `undefined` do). The code uses `||` so an empty build-arg degrades to
`http://localhost:5005` instead of producing relative requests to `:3000`.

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

> **Shortcut:** if you only need to correct the URL, skip this step entirely and
> set `NEXT_PUBLIC_API_URL` in the VPS `.env` — the runtime layer picks it up.

---

### 3. Pull and Restart Frontends on the VPS (Without Losing DB Data)
Run the following commands in `/processo-seletivo-inteligente` on the VPS. Never run `docker compose down -v`, as that deletes the PostgreSQL volume.

```bash
# 1. Pull the updated frontend images from GHCR
docker compose -f docker-compose.yaml -f docker-compose.prod.yaml pull admin-web candidate-app

# 2. Confirm the runtime config endpoint returns the right URL
curl -s http://localhost:3000/api/config   # → {"apiUrl":"http://<VPS_IP>:5005"}
curl -s http://localhost:3001/api/config

# 3. Recreate only the frontend containers (leaves postgres and backend untouched)
docker compose -f docker-compose.yaml -f docker-compose.prod.yaml up -d --no-deps --force-recreate admin-web candidate-app
```

---

### 4. Clear Browser Cache After Redeploying
Browsers cache hashed Next.js static chunks (`_next/static/chunks/*`). After pulling a rebuilt frontend image, hard-refresh the page (`Ctrl + Shift + R` / `Cmd + Shift + R`) to force the browser to load the updated bundle.

---

### 5. Diagnosing "Não foi possível autenticar"

That message means `fetch()` **rejected** — no HTTP response at all. The login
form now prints the URL it actually called plus the underlying error, e.g.:

```
Não foi possível autenticar. A API respondeu em http://10.0.0.5:5005/auth/login?
Falha de rede: Failed to fetch. Verifique NEXT_PUBLIC_API_URL (inlinada no build),
CORS (WEB_ORIGIN) e se a porta está aberta.
```

| What you see | Cause | Fix |
| --- | --- | --- |
| URL is `http://localhost:5005` | build baked the dev default | set `NEXT_PUBLIC_API_URL` in `.env`, `docker compose up -d admin-web` |
| URL is empty / request goes to `:3000/auth/login` | build-arg was empty | same as above (runtime layer overrides) |
| Correct URL, `Failed to fetch` | CORS or port closed | add origin to `WEB_ORIGIN`, open port 5005 |
| Correct URL, `Mixed Content` | HTTPS page + HTTP API | serve the API over HTTPS |
| `Falha no login (HTTP 401)` | wrong credentials / missing user | `npm run db:seed-admin` |

Verify the backend is reachable from the browser's network:

```bash
curl -i http://<VPS_IP>:5005/api          # expect 200
curl -s http://<VPS_IP>:3000/api/config   # expect the same host:port
```