-- W34 — Assistant RAG: add source_id to the ingestion queue (REQ-7.x).
-- The kb-ingest webhook dedups/re-indexes by source_id; the queue stores it at
-- enqueue time so a `delete` can still target the right vectors after the
-- edital row is gone. Next free number after 23_w34_knowledge_base.sql.

ALTER TABLE "AssistantIngestoes"
  ADD COLUMN IF NOT EXISTS "source_id" VARCHAR(255) NULL;

COMMENT ON COLUMN "AssistantIngestoes"."source_id" IS
  'Stable source_id used by the kb-ingest webhook for dedup/re-index (e.g. edital-001/2026). NULL for legacy rows.';