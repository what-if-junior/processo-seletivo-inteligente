-- W34 — Assistant RAG: pgvector knowledge base shared with n8n (REQ-7.x).
-- Requires the pgvector extension (image `pgvector/pgvector:pg16`, not plain
-- `postgres:*`). Next free number after 22_w34_assistant.sql.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.psi_knowledge_base (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  text text,
  metadata jsonb,
  embedding vector(1536)
);

-- Fast deduplication and re-indexing by source_id
CREATE INDEX IF NOT EXISTS idx_psi_kb_source_id
  ON public.psi_knowledge_base ((metadata->>'source_id'));

-- Fast similarity search for OpenAI 1536-dim embeddings
CREATE INDEX IF NOT EXISTS idx_psi_kb_embedding
  ON public.psi_knowledge_base
  USING hnsw (embedding vector_cosine_ops);

COMMENT ON TABLE public.psi_knowledge_base IS
  'W34 RAG vector store: chunks of editais/docs ingested by n8n (OpenAI text-embedding-3-small, 1536 dims).';
COMMENT ON COLUMN public.psi_knowledge_base."text" IS
  'Chunk text sent to the LLM as context.';
COMMENT ON COLUMN public.psi_knowledge_base."metadata" IS
  'Chunk metadata; metadata->>source_id identifies the source document for dedup/re-index.';
COMMENT ON COLUMN public.psi_knowledge_base."embedding" IS
  '1536-dim vector; cosine distance via hnsw index (idx_psi_kb_embedding).';
