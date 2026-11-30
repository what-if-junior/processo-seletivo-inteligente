# kb-ingest workflow (RAG ingestion)

`kb-ingest.workflow.json` is an export of the **production** workflow that serves
the `kb-ingest` webhook. The backend calls it from two places:
`AssistantService.flushKbIngestItem` (one queued edital item — its metadata
document plus one multipart per PDF of its history) and
`AssistantService.ingestJsonDocument` (a single candidate-app page, hub FAQ item
or curso, sent by the content sweep).

It does double duty: the same workflow also hosts the **chat** flow (Chat
Trigger → AI Agent → PGVector retriever) that answers candidate questions. Both
features share this file, the OpenAI credentials and the Postgres credential —
so a change here is a change to the chatbot as well.

Import it into n8n via **Import from File**, or sync it with
`n8n/n8nac-config.json` (the `n8nac` CLI targets
`https://n8n.incluc0de.com.br/`).

## Nodes and auth

| Concern | Node(s) | Binding |
| --- | --- | --- |
| Ingest entry | `Ingest Webhook` (`POST /webhook/kb-ingest`, Basic Auth, `responseMode: responseNode`) | `Backend Processo Seletivo Credential` — the `N8N_USER` / `N8N_PASSWORD` the backend uses |
| Chat entry | `When chat message received` (Chat Trigger, `public`, Basic Auth, `responseMode: lastNode`) | same Basic Auth credential |
| Embeddings | `Embeddings OpenAI` (v1.2, no `model` set — uses the node default; must be 1536-dim to match `vector(1536)`) | `IFB` (OpenAI) |
| Chat model | `OpenAI Chat Model` (`gpt-4o-mini`) | `IFB` (OpenAI) |
| Application Postgres | `Insert Files to PGVector`, `Insert JSON to PGVector`, `Query Knowledge Base`, `Delete Old Chunks (Files)`, `Delete Old Chunks (JSON)`, `Postgres Chat Memory` | `Personal` (Postgres) — **all six** must point at the application database |

Every Postgres node shares a single credential. That is deliberate: the nodes
read and write the same table, so a credential pointing at a different database
surfaces as `relation "public.psi_knowledge_base" does not exist` in whichever
node runs first, and as silently split-brain data anywhere else. See
[Postgres target](#postgres-target) below.

`Embeddings OpenAI` does not pin a model — it uses the node default, and both
inserts and `Query Knowledge Base` depend on it. The table column is
`vector(1536)`, so pin the model explicitly if a node upgrade ever changes the
default to a model with a different dimension (the insert would fail, and a
mismatch with the retrieval side would silently degrade answers).

## Contract

The backend sends **four kinds of requests** to the same webhook. All are
authenticated with the same Basic Auth pair.

**1. Edital metadata document** — `Content-Type: application/json`:

```json
{
  "source_id": "edital-002-2026",
  "title": "002/2026",
  "source_url": "https://.../edital.pdf",
  "doc_type": "metadata",
  "edital_id": 2,
  "numero_ano": "002/2026",
  "vigente": true,
  "data": {
    "id": 2,
    "numero_ano": "002/2026",
    "metodo_selecao": "ALEATORIO",
    "termos_modo": "TEXTO",
    "termos_valor": "teste",
    "link_oficial": "https://.../edital.pdf",
    "publicado": true,
    "inscricoes_abertas": true
  }
}
```

`data` is the **indexed text** (it answers "are inscriptions open?" without
reading any PDF); the sibling keys are **chunk metadata**. The backend fills it
with the processo's `ofertas` (curso, eixo, área, requisito, campus, turno,
vagas) and `cronograma` (etapas) as nested arrays — `Normalize Inputs`
`JSON.stringify`s `data` as a whole, so it does not need to know their shape, and
the same document answers "how many vagas in 002/2026?" and "when is the
matrícula?".

**2. One multipart per PDF of the edital history** — `multipart/form-data`
(oldest first):

| Field | Meaning |
| --- | --- |
| `source_id` | `edital-<numero_ano>#pdf-<arquivoId>` — unique per PDF version |
| `title` | `numero_ano` of the edital |
| `source_url` | official link (omitted when absent) |
| `doc_type` | `pdf` |
| `edital_id` | `Editais.id` |
| `numero_ano` | display / citation |
| `pdf_id` | `EditalArquivos.id` |
| `pdf_created_at` | ISO 8601 upload timestamp — scopes retrieval by cronograma phase date |
| `vigente` | `"true"` on the newest PDF, `"false"` on superseded versions |
| `file` | the PDF binary |

**3. Content documents** (pages, FAQ, cursos) — `Content-Type:
application/json`, routed by `Normalize Inputs` to the JSON path via its raw
`content` field:

```json
{
  "source_id": "pagina-inscricao",
  "title": "Fazer a inscrição",
  "source_url": "/",
  "doc_type": "pagina",
  "vigente": true,
  "conteudo_hash": "9f2c…",
  "content": "Fazer a inscrição\n\nAbra o curso pretendido e toque em INSCREVER-SE. …"
}
```

These carry no `edital_id` and no `pdf_*` — they do not belong to a processo.
`conteudo_hash` is what makes the sweep cheap: see
[Content documents](#content-documents) below.

**4. Generic payloads** (not used by this backend, kept for reuse):
`file_url` / `file_urls` for public documents.

## Content documents

The candidate-facing half of the index — how to use the app, the hub FAQ, and
what each curso offers — arrives through this same webhook, as plain JSON
documents (`doc_type` `pagina`, `faq` or `curso`). They are sent by the backend's
content sweep, not by the edital queue, and the sweep is the only thing that
reads or deletes them.

`conteudo_hash` is the sha256 of **exactly the indexed text** (`titulo` +
`conteudo`, or `pergunta` + `resposta`, or the rendered curso text) — never of
the request envelope, whose `source_url` and other fields can change without the
text changing. The sweep reads the hashes already stored on the chunks and
re-sends only the documents whose text changed:

```sql
SELECT DISTINCT metadata->>'source_id'     AS source_id,
                metadata->>'doc_type'      AS doc_type,
                metadata->>'conteudo_hash' AS hash
  FROM public.psi_knowledge_base
 WHERE metadata->>'doc_type' IN ('pagina','faq','curso');
```

**This only works if the loaders carry `conteudo_hash` onto the chunks** — which
is why the shipped export maps it in both Data Loaders (see
[Chunk metadata](#chunk-metadata)) and why this file must be re-imported for the
key to reach a running instance. On an instance still running an older export the
chunk has no hash, so the sweep treats every document as stale and re-embeds the
whole set on each cycle. The index stays correct; it just stops being
incremental, and each cycle costs one embedding call per document.

Edital documents deliberately carry **no** `conteudo_hash`: their path is driven
by the `AssistantIngestoes` queue, which already knows when to re-send them, so
the key would be a metadata field nothing reads.

## Flow

```
Ingest Webhook (POST /webhook/kb-ingest, response: Respond to Webhook)
  └─ Normalize Inputs (Code — flattens the 3 payload shapes, carries chunk metadata)
       └─ Route by Input Type (Switch on source_type)
            ├─ URL    → Download File from URL → Attach URL Metadata ┐
            ├─ Binary ──────────────────────────────────────────────┤
            │                                                       └→ Prepare Binary Item
            │                                                            └─ Delete Old Chunks (Files)
            │                                                                 └─ Restore Binary & Metadata
            │                                                                      └─ Insert Files to PGVector
            └─ JSON → Prepare JSON Item → Delete Old Chunks (JSON)
                        └─ Restore JSON Payload → Insert JSON to PGVector
                             (edital metadata documents and the content docs)

Insert Files to PGVector ─┐
Insert JSON to PGVector ──┴→ Build API Response → Respond to Webhook (200)

File Data Loader ─(ai_document)→ Insert Files to PGVector
JSON Data Loader ─(ai_document)→ Insert JSON to PGVector
Embeddings OpenAI ─(ai_embedding)→ both inserts and Query Knowledge Base

When chat message received ─→ AI Agent ─(ai_tool)→ Query Knowledge Base
                                 ├─(ai_languageModel)→ OpenAI Chat Model
                                 └─(ai_memory)→ Postgres Chat Memory
```

Chunking is the Data Loaders' **built-in** splitter (recursive character, 1000
chars / 200 overlap). The two free-standing `File Text Splitter` / `JSON Text
Splitter` nodes are **not connected** — neither is wired into a Data Loader's
`ai_textSplitter` input, so they configure nothing today. Either connect them
(and then they become the real chunking config) or delete them; leaving them
disconnected invites editing a node that has no effect.

The `Prepare *` / `Restore *` pairs exist because the PGVector insert consumes
the binary (or `content`) of its input, while the Postgres node needs the *JSON*
metadata to run its DELETE and returns a count instead of the payload.
`Restore *` re-attaches the original item and reports `deleted_chunks`.
`Build API Response` collapses the N output items of an ingest run into a single
`{ status, table, chunks_indexed }` body.

Both `Delete Old Chunks` nodes run the same statement, with
`queryReplacement: {{ $json.source_id }}`:

```sql
WITH deleted AS (
  DELETE FROM public.psi_knowledge_base
  WHERE metadata->>'source_id' = $1
  RETURNING id
)
SELECT count(*)::int AS deleted_chunks FROM deleted;
```

## Dedup: two owners, on purpose

PGVector's **Insert Documents** mode never deduplicates, so re-indexing without
a delete would double every chunk. Two layers handle that:

1. **The backend owns the broad cleanup.** Before sending anything for an
   `insert`/`update` item, and for every `delete` item,
   `AssistantService.deleteKbChunksBySourceId` removes the base document **and**
   every `<source_id>#pdf-%` row. If that fails the queue item is marked `erro`
   with a `dedup:` prefix and nothing is POSTed. This is what cleans up orphans —
   a deleted retificação, or a PDF re-uploaded under a new `arquivoId`.
2. **These nodes make each request idempotent.** They match `source_id`
   *exactly*, so on the Files path (`source_id` carries `#pdf-<id>`) they clear
   only that one version, just before re-inserting it. Replaying a single
   request therefore cannot duplicate its own chunks. This is also what makes
   the re-send of an unchanged content document (`pagina-<slug>`, `faq-<id>`,
   `curso-<id>`) safe: the JSON path deletes that one `source_id` and rebuilds
   it.

They are therefore complementary, not redundant: the nodes never see the
`#pdf-%` siblings, and the backend's pass is what removes those. Because the
backend's delete always runs **first** and is broader, the overlap is
idempotent — keep that order if you ever reorder the flow.

## Chunk metadata

`Normalize Inputs` copies the optional metadata fields it finds on the request
body (`doc_type`, `edital_id`, `numero_ano`, `pdf_id`, `pdf_created_at`,
`vigente`, `conteudo_hash`) onto the item; both Data Loaders map the same ten
keys into `metadata`. A key that is absent from the payload is omitted from the
chunk rather than written as an empty string — that is why the backend sends
`pdf_*` only on the multipart requests, and `edital_id`/`pdf_*` never on the
content documents.

| Key | Example | Purpose |
| --- | --- | --- |
| `source_id` | `edital-002-2026#pdf-120` | dedup / re-index key |
| `source_name` | `002/2026` | display |
| `source_url` | `https://.../edital.pdf` | citation link |
| `doc_type` | `pdf` \| `metadata` \| `pagina` \| `faq` \| `curso` | tell the indexed kinds apart |
| `edital_id` | `2` | group all versions of one processo |
| `numero_ano` | `002/2026` | display / citation |
| `pdf_id` | `120` | `EditalArquivos.id` |
| `pdf_created_at` | `2026-05-15T00:00:00.000Z` | filter by cronograma phase date |
| `vigente` | `"true"` \| `"false"` | skip superseded retificações |
| `conteudo_hash` | `9f2c…` | sha256 of the indexed text — the content sweep's dirty check |

`vigente` is the string `"true"`/`"false"`, matching
`metadata->>'vigente' = 'true'`. The metadata document is always `vigente:
"true"`: it is rewritten from the current `Editais` row on every ingest, so it
describes the edital as it stands now. The content documents are written with
`vigente: "true"` for the same reason — they are replaced wholesale whenever the
underlying row changes, so what is in the index is by construction the current
version of that page, FAQ item or curso. A retrieval filter of
`vigente = 'true'` is therefore safe for every `doc_type`; a filter on
`edital_id` is not (content documents have none).

Indexes for `edital_id`, `pdf_created_at` and `vigente` live in
`database/25_w34_kb_metadata_indexes.sql`.

## Chat side

`When chat message received` is a **Chat Trigger**, and it is what makes
`sessionId` mandatory. The backend posts `{ sessionId, chatInput, ... }` to it;
`Postgres Chat Memory` then reads `sessionId` off the incoming item to key the
conversation. When the field is missing, n8n's `getSessionId()` throws
`NodeOperationError: No session ID found` and the chat request fails — which is
why `AssistantService.chat` always mints and forwards one.

The memory node is on its defaults: table `n8n_chat_histories` (schema
`public`, created on first message) and `contextWindowLength: 10`, so only the
last 10 messages reach the agent.

`Query Knowledge Base` is wired as the agent's `knowledge_base` tool with
`topK: 8` and `options: {}` — a plain similarity search over the whole table,
with **no metadata filter**. Because every PDF version is indexed, a filter is
what keeps superseded text out of an answer:

- `vigente = "true"` for "what are the current rules?", or
- `pdf_created_at <= <cronograma phase date>` for "what did the edital say
  during the inscription phase?".

Retrieval is **global**: the candidate app posts only `chatInput` and
`sessionId`, so no `pageId` ever reaches the retriever. The `pagina` documents
are therefore retrievable by topic app-wide — they are what answers "how do I
sign up?" — and the agent picks the app screen to mention from the text itself.

Adding it means configuring the retriever's metadata filter (or querying
`psi_knowledge_base` yourself); the three indexes above are what make those
filters cheap. The agent's system message already asks it to cite `source_name`
and `source_url` when the retrieved chunk carries them.

### Personal context (`contextoInscricoes`)

Because retrieval is global, per-candidate facts can never be answered *from the
index* — that is the whole reason they are injected per request instead.
`AssistantService.chat` sends a `contextoInscricoes` array next to `chatInput`
with the canonical facts of the caller's own active candidaturas (status,
cronograma windows, next steps). It is the same read model as
`GET /me/inscricoes/vigentes`, built by the shared
`candidaturas/inscricao-vigente.util`. The agent's system message interpolates it:

```
Contexto atual das inscrições: {{ JSON.stringify($json.contextoInscricoes || ($json.body && $json.body.contextoInscricoes) || null) }}
```

`When chat message received` builds its output from known fields (`chatInput`,
`sessionId`, `action`, `files`), so a custom body field is **not guaranteed** to
reach the agent. The expression is written defensively for exactly that case: it
reads both `$json.contextoInscricoes` and `$json.body.contextoInscricoes`, and
falls back to `null` rather than throwing. The feature does not depend on it —
the app's quick action calls `GET /me/inscricoes/vigentes` directly, so the
answer still works if the field is dropped or n8n is down. Document pendencies
appear only in that endpoint's payload; the assistant's copy omits them on
purpose, since importing `DocumentosModule` into `AssistantModule` would close a
module cycle (`Assistant → Candidaturas → Documentos → Cronograma → Assistant`).

The system message is now an n8n **expression** (note the leading `=`), so this
file must be re-imported for it to take effect. On an instance still running the
previous export the agent keeps the static prompt and ignores the field — which
degrades to the general KB answer, not to an error.

The response must reach the backend as `{ "output": "<text>" }` at the top
level. Wrapping the agent's answer under another key (e.g. `assistant_reply`)
makes `AssistantService` fall back to the Hub FAQ instead of the RAG answer.

## Postgres target

Every Postgres node must point at the **application** database
(`DATABASE_NAME`), on a host and port reachable from the n8n container. Inside
Docker that host is the compose service name `postgres`. Pointing the credential
at any other database on the same server connects fine but fails with
`relation "public.psi_knowledge_base" does not exist`, because that database's
`public` schema has no application tables. The same credential is used for the
chat memory table, so a wrong target breaks the chatbot too.

## Operational notes

- **Payload size.** The backend accepts PDFs up to 15 MB. n8n's default webhook
  cap is 16 MB, which multipart overhead can exceed — set
  `N8N_PAYLOAD_SIZE_MAX=32` on the n8n host.
- **Two `.env` files, two owners.** The backend `.env` holds only the webhook
  URLs (`N8N_CHAT_URL`, `N8N_KB_INGEST_URL`, …) and the shared Basic Auth pair
  (`N8N_USER` / `N8N_PASSWORD`). The n8n instance's own `.env` owns its secrets:
  `OPENAI_API_KEY`, the Postgres credential used by every Postgres node, and the
  SMTP settings. Never copy OpenAI/SMTP secrets into the backend container.
- **The ingest response is real.** `Ingest Webhook` uses
  `responseMode: responseNode`, so the 2xx the backend records is produced by
  `Respond to Webhook` at the end of the pipeline — a failure upstream surfaces
  as a non-2xx and marks the `AssistantIngestoes` row `erro`. (An
  `respond: immediately` mode would return 200 before ingestion ran and hide
  exactly the failures the queue status is supposed to report.)
- **Reachability.** The Postgres nodes need a host reachable from the n8n
  container. Prefer putting n8n on the same Docker network as `postgres` (host
  `postgres`, port `5432`) instead of exposing `5432` publicly.
- **Diagnostics.** `GET /assistant/status` (gestor JWT) shows whether each
  webhook URL is configured/valid and the last call recorded in
  `AssistantWebhookLogs` — useful when the workflow path changes.
- **Leftovers in the export.** Besides the disconnected text splitters above,
  the file carries a `manualTrigger` + `Postgres` scratch node (empty table
  value, used to probe query results) and `pinData` with a sample
  `Authorization` header and the instance id. They are stale placeholders —
  don't treat them as live values, and strip them (along with the scratch node)
  before sharing the file outside the repo.
