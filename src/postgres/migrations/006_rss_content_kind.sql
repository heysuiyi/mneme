ALTER TABLE rss_items
  ADD COLUMN IF NOT EXISTS raw_content_kind TEXT
  CHECK (raw_content_kind IN ('encoded', 'content', 'snippet'));
