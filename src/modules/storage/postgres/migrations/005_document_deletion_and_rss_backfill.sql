ALTER TABLE documents ADD COLUMN IF NOT EXISTS deleted BOOLEAN NOT NULL DEFAULT false;
-- Legacy items must be processed again to restore source provenance and metadata.
UPDATE rss_items SET source_key = 'rss:' || feed_id::text || ':' || guid,
  input_hash = COALESCE(input_hash, ''), processing_status = 'pending'
WHERE source_key IS NULL;
UPDATE rss_items SET input_hash = '' WHERE input_hash IS NULL;
