CREATE TABLE IF NOT EXISTS rss_scheduler_runs (
  id UUID PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  duration_ms DOUBLE PRECISION,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'partial', 'failed', 'interrupted')),
  counters JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS rss_scheduler_runs_started_idx ON rss_scheduler_runs (started_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS documents_ingested_idx ON documents (ingested_at);
CREATE INDEX IF NOT EXISTS rss_items_created_idx ON rss_items (created_at);
