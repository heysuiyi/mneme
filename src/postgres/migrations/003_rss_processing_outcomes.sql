ALTER TABLE rss_items DROP CONSTRAINT IF EXISTS rss_items_processing_status_check;

-- Records written before this migration used a single indexed state; they came
-- from URL enrichment, so retain that provenance as indexed_fulltext.
UPDATE rss_items SET processing_status = 'indexed_fulltext' WHERE processing_status = 'indexed';

ALTER TABLE rss_items ADD CONSTRAINT rss_items_processing_status_check
  CHECK (processing_status IN ('pending', 'processing', 'indexed_rss', 'indexed_fulltext', 'skipped', 'failed'));
