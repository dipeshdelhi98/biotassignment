CREATE TABLE IF NOT EXISTS documents (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  format        TEXT NOT NULL CHECK (format IN ('pdf', 'text', 'csv', 'image')),
  size_bytes    INTEGER NOT NULL,
  sha256        TEXT NOT NULL UNIQUE,
  char_count    INTEGER NOT NULL,
  warnings_json TEXT NOT NULL,
  created_at    TEXT NOT NULL
) STRICT;

-- Document boundaries are kept here: text is never stored merged.
CREATE TABLE IF NOT EXISTS segments (
  id          TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  locator     TEXT NOT NULL,
  text        TEXT NOT NULL,
  UNIQUE (document_id, position)
) STRICT;

CREATE TABLE IF NOT EXISTS analyses (
  id                  TEXT PRIMARY KEY,
  instruction         TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  provider            TEXT NOT NULL,
  error               TEXT,
  -- Model interpretation only. Extracted facts live in their own table.
  interpretation_json TEXT,
  created_at          TEXT NOT NULL,
  completed_at        TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS analysis_documents (
  analysis_id TEXT NOT NULL REFERENCES analyses (id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents (id),
  position    INTEGER NOT NULL,
  PRIMARY KEY (analysis_id, document_id)
) STRICT;

CREATE TABLE IF NOT EXISTS facts (
  analysis_id TEXT NOT NULL REFERENCES analyses (id) ON DELETE CASCADE,
  id          TEXT NOT NULL,
  position    INTEGER NOT NULL,
  segment_id  TEXT NOT NULL REFERENCES segments (id),
  -- 'gap' is a field the document leaves blank; it has no value.
  kind        TEXT NOT NULL CHECK (kind IN ('fact', 'gap')),
  key         TEXT,
  label       TEXT NOT NULL,
  value       TEXT,
  category    TEXT,
  period      TEXT,
  quote       TEXT NOT NULL,
  PRIMARY KEY (analysis_id, id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_analysis_documents_document ON analysis_documents (document_id);
CREATE INDEX IF NOT EXISTS idx_facts_segment ON facts (segment_id);
