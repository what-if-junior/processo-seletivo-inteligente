-- W34 — Assistant RAG: metadata indexes for date-scoped retrieval (REQ-7.x).
--
-- The kb-ingest workflow indexes one metadata document per edital
-- (`source_id = edital-<numero_ano>`) plus one document per PDF of the edital
-- history (`source_id = edital-<numero_ano>#pdf-<arquivoId>`). Each chunk
-- carries the PDF upload date so the chat retriever can scope answers to the
-- cronograma phase that was in force at a given date.
--
-- Next free number after 24_w34_ingestao_source_id.sql.

-- Filter chunks by edital (all versions of one processo).
CREATE INDEX IF NOT EXISTS idx_psi_kb_edital_id
  ON public.psi_knowledge_base ((metadata->>'edital_id'));

-- Scope retrieval to documents published up to a cronograma phase date.
CREATE INDEX IF NOT EXISTS idx_psi_kb_pdf_created_at
  ON public.psi_knowledge_base ((metadata->>'pdf_created_at'));

-- Restrict retrieval to the current version of the edital (skip retificações
-- superseded by a newer PDF).
CREATE INDEX IF NOT EXISTS idx_psi_kb_vigente
  ON public.psi_knowledge_base ((metadata->>'vigente'));

COMMENT ON INDEX public.idx_psi_kb_edital_id IS
  'W34: metadata->>edital_id — group all chunks of one processo seletivo.';
COMMENT ON INDEX public.idx_psi_kb_pdf_created_at IS
  'W34: metadata->>pdf_created_at (ISO 8601) — filter chunks by publication date, e.g. cronograma phases.';
COMMENT ON INDEX public.idx_psi_kb_vigente IS
  'W34: metadata->>vigente (''true''/''false'') — restrict retrieval to the current PDF version.';
