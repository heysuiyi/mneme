CREATE TABLE IF NOT EXISTS rss_feeds (
  id UUID PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  title TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_fetched_at TIMESTAMPTZ,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS rss_items (
  id UUID PRIMARY KEY,
  feed_id UUID NOT NULL REFERENCES rss_feeds(id) ON DELETE CASCADE,
  guid TEXT NOT NULL,
  title TEXT,
  url TEXT,
  published_at TIMESTAMPTZ,
  raw_content TEXT,
  raw_payload JSONB,
  content_hash CHAR(64),
  processing_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (processing_status IN ('pending', 'processing', 'indexed', 'skipped', 'failed')),
  document_id TEXT,
  processed_at TIMESTAMPTZ,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(feed_id, guid)
);

CREATE INDEX IF NOT EXISTS rss_items_pending_idx
  ON rss_items (created_at)
  WHERE processing_status = 'pending';

CREATE INDEX IF NOT EXISTS rss_items_document_id_idx
  ON rss_items (document_id)
  WHERE document_id IS NOT NULL;
