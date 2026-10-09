CREATE TABLE IF NOT EXISTS documents (
  document_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  source_type TEXT NOT NULL CHECK (source_type IN ('rss', 'url', 'text', 'file')),
  source_key TEXT NOT NULL,
  canonical_url TEXT,
  title TEXT,
  published_at TIMESTAMPTZ,
  source_updated_at TIMESTAMPTZ,
  ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  content_hash CHAR(64) NOT NULL,
  current BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (document_id, version),
  UNIQUE (source_key, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS documents_one_current_version_idx ON documents (document_id) WHERE current;
CREATE INDEX IF NOT EXISTS documents_source_key_idx ON documents (source_key);

ALTER TABLE rss_items ADD COLUMN IF NOT EXISTS source_key TEXT;
ALTER TABLE rss_items ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ;
ALTER TABLE rss_items ADD COLUMN IF NOT EXISTS input_hash CHAR(64);
UPDATE rss_items SET input_hash = content_hash WHERE input_hash IS NULL AND content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS rss_items_source_key_idx ON rss_items (source_key) WHERE source_key IS NOT NULL;
