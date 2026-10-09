ALTER TABLE documents ADD COLUMN IF NOT EXISTS active_chunking_version INTEGER NOT NULL DEFAULT 1 CHECK (active_chunking_version > 0);
ALTER TABLE documents ADD COLUMN IF NOT EXISTS normalized_content TEXT;

CREATE TABLE IF NOT EXISTS document_chunk_upgrades (
  document_id TEXT NOT NULL,
  document_version INTEGER NOT NULL,
  target_chunking_version INTEGER NOT NULL CHECK (target_chunking_version > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (document_id, document_version, target_chunking_version),
  FOREIGN KEY (document_id, document_version) REFERENCES documents(document_id, version) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS document_chunk_upgrades_pending_idx
  ON document_chunk_upgrades (updated_at, document_id)
  WHERE status = 'pending';
