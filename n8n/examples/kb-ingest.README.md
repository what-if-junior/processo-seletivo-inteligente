# kb-ingest workflow (RAG ingestion)

`kb-ingest.workflow.json` is a reference n8n workflow for the `kb-ingest`
webhook that the backend calls from `AssistantService.flushKbIngestItem`.
Import it into n8n and replace the placeholder credential IDs
(`REPLACE_WITH_POSTGRES_CREDENTIAL_ID`, `REPLACE_WITH_OPENAI_CREDENTIAL_ID`).

## Why the previous workflow failed

The production workflow had `responseMode: "responseNode"` but no
**Respond to Webhook** node and an empty `connections` object. n8n had nothing
to respond with, so the request errored and the backend marked every
`AssistantIngestoes` row as `erro` (`HTTP 500`). It also contained no
extraction, chunking, embedding, or insert, so `psi_knowledge_base` would have
stayed empty even on a 200.

## Contract

The backend sends **two kinds of requests** to the same webhook:

1. **Metadata document** — `Content-Type: application/json`:

```json
{
  "source_id": "edital-002-2026",
  "title": "002/2026",
  "source_url": "https://.../edital.pdf",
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

2. **One multipart per PDF of the edital history** — `multipart/form-data`:

| Field | Meaning |
| --- | --- |
| `source_id` | `edital-<numero_ano>#pdf-<arquivoId>` — unique per PDF version |
| `title` | `numero_ano` of the edital |
| `source_url` | official link (omitted when absent) |
| `pdf_id` | `EditalArquivos.id` |
| `pdf_created_at` | ISO 8601 upload timestamp — used to scope retrieval by cronograma phase date |
| `vigente` | `"true"` on the newest PDF, `"false"` on superseded versions |
| `file` | the PDF binary |

Both are authenticated with the same Basic Auth credential
(`N8N_USER` / `N8N_PASSWORD`).

## Flow

```
Ingest Webhook (respond: Immediately, binaryProperty: file)
  └─ Has PDF?
       ├─ true  → Drop Old Chunks (Postgres DELETE by source_id)
       │            └─ PDF Loader (Default Data Loader, Binary/PDF)
       │                 └─ PGVector Insert ← OpenAI Embeddings (1536d)
       │                      ↑ Text Splitter (1000/200)
       └─ false → Metadata To Text (Code)
                    └─ Metadata Loader (Default Data Loader, JSON)
                         └─ PGVector Insert
```

`Drop Old Chunks` is required: PGVector's **Insert Documents** mode does not
deduplicate, so re-indexing without it duplicates every chunk. The query
removes both the metadata document and all `#pdf-` versions:

```sql
DELETE FROM public.psi_knowledge_base
 WHERE metadata->>'source_id' = $1
    OR metadata->>'source_id' LIKE $1 || '#pdf-%';
```

## Chunk metadata

Every chunk carries:

| Key | Example | Purpose |
| --- | --- | --- |
| `source_id` | `edital-002-2026#pdf-120` | dedup / re-index key |
| `edital_id` | `2` | group all versions of one processo |
| `numero_ano` | `002/2026` | display / citation |
| `title` | `002/2026` | display |
| `source_url` | `https://.../edital.pdf` | citation link |
| `pdf_id` | `120` | `EditalArquivos.id` |
| `pdf_created_at` | `2026-05-15T00:00:00.000Z` | filter by cronograma phase date |
| `vigente` | `true` | skip superseded retificações |
| `doc_type` | `metadata` | metadata docs only |
| `indexed_at` | `2026-11-28T12:00:00.000Z` | audit |

Indexes for these keys live in `database/25_w34_kb_metadata_indexes.sql`.

## Chat-side retrieval

Because every PDF version is indexed, the chat retriever **must** filter to
avoid citing superseded text. Recommended metadata filter:

- `vigente = "true"` for "current rules" questions, or
- `pdf_created_at <= <cronograma phase date>` to answer "what did the edital say
  during the inscription phase?".

## Operational notes

- **Two `.env` files, two owners.** The backend `.env` holds only the webhook
  URLs (`N8N_CHAT_URL`, `N8N_KB_INGEST_URL`, …) and the shared Basic Auth pair
  (`N8N_USER` / `N8N_PASSWORD`). The n8n instance's own `.env` owns its secrets:
  `OPENAI_API_KEY`, the Postgres credentials used by the PGVector node, and the
  SMTP settings. Never copy OpenAI/SMTP secrets into the backend container.
- **Payload size.** The backend accepts PDFs up to 15 MB. n8n's default webhook
  cap is 16 MB, which multipart overhead can exceed — set
  `N8N_PAYLOAD_SIZE_MAX=32` on the n8n host.
- **Postgres reachability.** The PGVector and Postgres nodes need a host
  reachable from the n8n container. Prefer putting n8n on the same Docker
  network as `postgres` (host `postgres`, port `5432`) instead of exposing
  `5432` publicly.
- **`respond: Immediately` returns 200 before ingestion finishes**, so the
  backend marks the queue row `enviado` even if the pipeline later fails. Add an
  n8n **Error Trigger** workflow to report failures back to the backend if you
  need accurate queue status.
- **Diagnostics.** `GET /assistant/status` (gestor JWT) shows whether each
  webhook URL is configured/valid and the last call recorded in
  `AssistantWebhookLogs` — useful when the workflow path changes.
