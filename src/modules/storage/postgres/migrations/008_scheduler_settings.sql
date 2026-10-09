CREATE TABLE IF NOT EXISTS rss_scheduler_settings (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  enabled BOOLEAN NOT NULL
);
CREATE INDEX IF NOT EXISTS rss_items_status_updated_idx ON rss_items (processing_status, updated_at DESC, id DESC);
