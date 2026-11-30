# Backend API (`apps/backend`)

API NestJS + TypeORM do Processo Seletivo Inteligente. Expõe Swagger em `/api` e
persiste no Postgres usando o schema SQL de `database/` como fonte da verdade
(`synchronize: false`).

## Docker (recomendado)

O backend é um dos targets do `Dockerfile` multi-stage do monorepo
(`target: backend`) e roda como serviço `backend` no `docker-compose.yaml`.

A partir da raiz do monorepo:

```bash
# 1. Crie o .env a partir do modelo já versionado no projeto
cp .env.sample .env

# 2. Suba o stack (postgres + backend + admin-web + candidate-app)
docker compose up --build
```

- Backend API: http://localhost:5005
- Swagger: http://localhost:5005/api
- Postgres: localhost:5432

> `docker compose up --build` compila as imagens localmente a partir do
> `Dockerfile`. Para usar as imagens pré-construídas do GHCR no servidor, use o
> override `docker-compose.prod.yaml`:
> `docker compose -f docker-compose.yaml -f docker-compose.prod.yaml up -d`
> (veja o `README.md` raiz).

### Variáveis de ambiente

O backend lê as seguintes variáveis (todas já presentes em `.env.sample`):

| Variável | Uso |
| --- | --- |
| `DATABASE_HOST` | host do Postgres (`postgres` no Docker; `localhost` no host) |
| `DATABASE_PORT` | porta do Postgres (5432) |
| `DATABASE_USER` | usuário do banco |
| `DATABASE_PASS` | senha do banco |
| `DATABASE_NAME` | nome do banco |
| `PORT` | porta do Nest (5005) |
| `JWT_SECRET_TO_SIGN` | segredo para assinar o JWT |
| `SECRET_OR_KEY` | segredo para validar o JWT (deve ser igual ao de assinatura) |
| `WEB_ORIGIN` | origens CORS permitidas (separadas por vírgula; ex: `http://localhost:3000,http://localhost:3001`) |
| `N8N_CHAT_URL` | URL **absoluta** do webhook de chat (ex.: `https://n8n.exemplo.com/webhook/chat`) |
| `N8N_KB_INGEST_URL` | URL **absoluta** do webhook kb-ingest (RAG), contrato `{ source_id, title, source_url, doc_type, edital_id, numero_ano, vigente, data }` + multipart por PDF |
| `N8N_BASE_URL` | **depreciado** — só usado pelo contrato legado de ingestão |
| `N8N_INGEST_URL` | **depreciado** — caminho do webhook de ingestão legado (ex.: `/webhook/ingest`) |
| `N8N_USER` | usuário Basic Auth configurado nos webhooks n8n (compartilhado) |
| `N8N_PASSWORD` | senha Basic Auth; mantenha apenas no `.env` |
| `N8N_EMAIL_ENDPOINT` | URL absoluta do webhook de entrega de e-mail, independente do assistente (W31) |
| `N8N_PPI_ANALYSIS_URL` | URL absoluta do webhook n8n de análise PPI (heteroidentificação); reutiliza `N8N_USER`/`N8N_PASSWORD` |

## Desenvolvimento local (npm workspaces)

Sem Docker, a partir da raiz do monorepo:

```bash
# instala dependências de todos os workspaces
npm install

# backend em modo watch (porta 5005)
npm run start:dev --workspace=backend

# build de produção
npm run build --workspace=backend

# testes
npm run test --workspace=backend
```

Requer Postgres acessível com as variáveis de `.env`
(`DATABASE_HOST=localhost` se o banco estiver no host).

## Swagger

- UI interativa em `GET /api` (rota pública).
- Todos os controllers são anotados com `@ApiTags` / `@ApiOperation`.
- Botão **Authorize** para autenticar com `Authorization: Bearer <access_token>`.
- Exemplos de uso no Next.js disponíveis na própria UI do Swagger.

## Assistente e contrato n8n (W34)

O backend chama os webhooks n8n de forma server-to-server e autentica com
Basic Auth (`N8N_USER` / `N8N_PASSWORD`, compartilhado por todos os webhooks).
Cada webhook é configurado com uma **URL absoluta** — não há concatenação com
uma base. Não grave credenciais reais no repositório.

### Como alterar o path do webhook de chat

1. No n8n, abra o workflow do assistente e selecione o nó **Webhook**.
2. Copie a **Production URL** (ex.: `https://n8n.exemplo.com/webhook/chat`).
3. Cole em `N8N_CHAT_URL`. Se o path atual for um UUID
   (`/webhook/4091fa09-.../chat`), renomeie o campo **Path** do nó para `chat`
   e atualize o `.env` — a URL fica legível e estável entre reimportações.
4. Reinicie o backend: `docker compose up -d --build backend`.

### Timeouts e log de chamadas

Todas as chamadas passam por `N8nWebhookClient`, que aplica
`AbortSignal.timeout` e registra cada tentativa em `AssistantWebhookLogs`:

| Webhook | Timeout |
| --- | --- |
| `chat` | 30s |
| `kb-ingest` | 120s por PDF |
| `ingest-legado` | 30s |
| `email` | 30s |

Um n8n travado não bloqueia a thread: a chamada falha com
`timeout após <N>ms` e o item da fila registra o erro. A escrita do log é
best-effort — falha de banco nunca quebra a chamada.

### Diagnóstico

`GET /assistant/status` (JWT de gestor) retorna, por webhook: se está
configurado, se a URL é válida, o host (sem path nem credenciais) e a última
chamada registrada (`ok`, `http_code`, `duracao_ms`, `erro`, `criado_em`).
Não faz chamadas de rede. No boot, `N8nConfigCheckService` loga um aviso único
listando variáveis ausentes ou inválidas — nunca impede a aplicação de subir.

### Chat

`POST /assistant/chat` é público; o JWT do candidato é opcional. O backend envia
ao webhook configurado em `N8N_CHAT_URL` um JSON com estes campos:

```json
{
  "sessionId": "uuid-da-conversa",
  "pageId": "/inscricoes",
  "chatInput": "Como faço minha inscrição?",
  "audio": "base64-opcional",
  "email": null,
  "cidade": null,
  "candidaturasAtivas": []
}
```

> **Contrato do nó de chat.** O backend fala um JSON simples, nos dois sentidos:
> request `{ chatInput, sessionId, ... }` → response `{ output }`. O workflow em
> produção (`n8n/examples/kb-ingest.workflow.json`) usa o nó **Chat Trigger**
> (`When chat message received`), que é compatível porque lê exatamente
> `chatInput` e `sessionId` do corpo. Um nó **Webhook** comum também serve — o
> que não serve é trocar o formato do corpo ou encapsular a resposta. O
> `N8N_CHAT_URL` deve apontar para o caminho do nó (ex.: `/webhook/<id>/chat`
> para o Chat Trigger, `/webhook/chat` para um Webhook), com Basic Auth
> habilitado (`N8N_USER` / `N8N_PASSWORD`).

`sessionId` é **sempre** enviado: quando o cliente não informa um, o backend
gera um UUID e passa a usá-lo no payload, na auditoria e na resposta — o
workflow do n8n depende dele para manter a conversa, e `JSON.stringify`
descartaria um valor `undefined`. Sem ele o `Postgres Chat Memory` falha com
`NodeOperationError: No session ID found`. O widget guarda o id devolvido em
`sessionStorage` para reenviá-lo nas mensagens seguintes.

`pageId` e `audio` são omitidos quando não foram informados.
`audio`, quando presente, é base64 e tem limite de 25 MiB. Com JWT válido, o
backend acrescenta `email`, `cidade` e `candidaturasAtivas` com o contexto do
candidato; sem usuário autenticado, os campos são nulos ou lista vazia.

O webhook deve responder com JSON neste formato, com `output` como texto no
nível superior:

```json
{
  "output": "Resposta apresentada ao candidato",
  "sources": [],
  "sentiment": "neutro",
  "audio": null
}
```

`sources`, `sentiment` e `audio` são opcionais. O backend atual não interpreta
`assistant_reply`, `state` ou `cities`. No `pinData` do fluxo em construção, o
texto aparece em `output.assistant_reply`; use um nó de mapeamento antes de
responder ao webhook para expô-lo como `output` textual no nível superior.
Mantenha `sources`, `sentiment` e `audio` também no nível superior, se forem
produzidos. Evite encapsular o objeto numa chave adicional como `reply`: uma
resposta sem `output` faz o backend usar o fallback de FAQ do Hub em vez do
texto do agente.

Se o n8n não estiver configurado, retornar status HTTP não-2xx ou falhar na
requisição, o backend usa a FAQ correspondente do Hub ou uma mensagem genérica.
O retorno de `POST /assistant/chat` inclui `resposta`, `messageId`,
`sessionId`, `precisaLogin`, `sources`, `sentiment` e `audio`. O `sessionId`
vem sempre preenchido (o gerado, quando o cliente não enviou nenhum) — é o
valor que o cliente deve reter. Use o `messageId` em `POST /assistant/feedback`
com `thumbs: "up"` ou `"down"`.

### Ingestão RAG de editais

Quando os termos, flags de publicação/inscrição ou PDFs vigentes de um edital
mudam, o backend enfileira uma operação local em `AssistantIngestoes`.
`POST /assistant/ingestoes/flush` (JWT de gestor) envia cada item pendente ao
n8n. A resposta HTTP 2xx marca a linha como enviada; outros status ou erros de
rede marcam erro. Além do endpoint manual, um flush automático roda a cada
15 minutos (best-effort).

Há dois contratos de envio, escolhidos por configuração:

**kb-ingest (preferencial)** — quando `N8N_KB_INGEST_URL` está definido, cada
item da fila gera **N+1 requisições** ao webhook: um documento de metadados
(JSON) e um multipart por PDF do histórico do edital.

Documento de metadados (`Content-Type: application/json`):

```json
{
  "source_id": "edital-001-2026",
  "title": "001/2026",
  "source_url": "https://example.org/edital.pdf",
  "doc_type": "metadata",
  "edital_id": 123,
  "numero_ano": "001/2026",
  "vigente": true,
  "data": {
    "id": 123,
    "numero_ano": "001/2026",
    "metodo_selecao": "ALEATORIO",
    "termos_modo": "URL",
    "termos_valor": "https://example.org/edital.pdf",
    "link_oficial": "https://example.org/edital.pdf",
    "publicado": true,
    "inscricoes_abertas": true
  }
}
```

`data` é o **texto indexado** (responde "as inscrições estão abertas?" sem ler
nenhum PDF); as chaves irmãs viram **metadados** dos chunks.

Um multipart por PDF (`multipart/form-data`), do mais antigo ao mais recente:

| Campo | Conteúdo |
| --- | --- |
| `source_id` | `edital-<numero_ano>#pdf-<arquivoId>` |
| `title` | `numero_ano` do edital |
| `source_url` | link oficial (omitido quando ausente) |
| `doc_type` | `pdf` |
| `edital_id` | `Editais.id` |
| `numero_ano` | `numero_ano` do edital |
| `pdf_id` | `EditalArquivos.id` |
| `pdf_created_at` | data de upload em ISO 8601 |
| `vigente` | `"true"` no PDF mais recente, `"false"` nas versões antigas |
| `file` | binário do PDF |

`source_id` base é derivado do `numero_ano` (`edital-<numero_ano normalizado>`)
e armazenado na fila no momento do enfileiramento. Cada PDF recebe o sufixo
`#pdf-<arquivoId>`, então todas as versões (edital original + retificações)
coexistem no índice e podem ser filtradas por `pdf_created_at` — útil para
responder perguntas relativas a uma fase do cronograma.

**Metadados dos chunks.** O workflow copia os campos acima (`doc_type`,
`edital_id`, `numero_ano`, `pdf_id`, `pdf_created_at`, `vigente`) para o
`metadata` de cada chunk, junto de `source_id`, `source_name` e `source_url`.
Campo ausente no payload é omitido do chunk, não gravado vazio — por isso os
`pdf_*` só vão no multipart. `vigente` é a string `"true"`/`"false"`, e o
documento de metadados é sempre `vigente: "true"` (é reescrito a partir da linha
atual de `Editais`). Os índices de `edital_id`, `pdf_created_at` e `vigente`
estão em `database/25_w34_kb_metadata_indexes.sql`.

**A dedup tem duas camadas, com papéis diferentes.** O insert do PGVector não
deduplica, então reindexar sem limpeza duplicaria todos os chunks.

1. **O backend é dono da limpeza ampla.** Tanto para `insert`/`update` quanto
   para `delete`, o backend remove do Postgres (`psi_knowledge_base`) os vetores
   do `source_id` base **e** de todos os `<source_id>#pdf-%`. Essa é a limpeza
   que remove órfãos — uma retificação apagada, ou um PDF reenviado com outro
   `arquivoId`. Ela roda **antes** de qualquer requisição ao webhook: se falhar,
   o item é marcado `erro` (com prefixo `dedup:`) sem enviar nada. `delete` não
   faz chamada HTTP.
2. **O workflow mantém cada requisição idempotente.** Os nós
   `Delete Old Chunks (Files)` e `Delete Old Chunks (JSON)` repetem a limpeza
   por requisição, com match **exato** em `source_id` — no caminho de PDF,
   limpam só aquela versão, imediatamente antes de reinseri-la. Como o backend
   já removeu base + `#pdf-%` e roda primeiro, a sobreposição é idempotente;
   eles são complementares, não concorrentes. Detalhes em
   `n8n/examples/kb-ingest.README.md`.

O item da fila só é marcado `enviado` quando **todas** as requisições retornam
2xx; caso contrário `erro` lista quais documentos falharam (ex.:
`pdf 120: HTTP 500`).

> **Limite de payload.** O backend aceita PDFs de até 15 MB. O webhook do n8n
> tem limite padrão de 16 MB, que o overhead do multipart pode estourar —
> configure `N8N_PAYLOAD_SIZE_MAX=32` na instância n8n. Workflow de referência
> em `n8n/examples/kb-ingest.workflow.json`.
>
> **Credencial Postgres do n8n.** Os nós do workflow precisam de uma credencial
> apontando para o banco da **aplicação** (`DATABASE_NAME`), em host e porta
> alcançáveis a partir do container do n8n — dentro do Docker, o host é o nome
> do serviço (`postgres`). Se a credencial apontar para outro banco, os nós
> falham com `relation "public.psi_knowledge_base" does not exist`.

**legado (depreciado)** — sem `N8N_KB_INGEST_URL`, o backend envia a lista
`[{ id, ... }]` para `N8N_BASE_URL + N8N_INGEST_URL`, com `delete` como
`[{ "id": 123 }]`. Esse caminho loga um aviso de depreciação; migre para
`N8N_KB_INGEST_URL`.

Os endpoints de gestão `GET /assistant/auditoria` e
`GET /assistant/ingestoes` exigem JWT de gestor e retornam até 200 registros
recentes. A auditoria armazena mensagem, resposta, sessão, fontes, sentimento e
eventual identificação do candidato.

## Seeds de desenvolvimento

- `joao@teste.com` / `senha123`
- `admin@teste.com` / `admin123`
