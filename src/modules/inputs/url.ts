import type { KnowledgeInput } from '../../core/contracts.js';
import { sha256 } from '../../shared/hash.js';
import { normalizedUrl, prepareInput } from './prepare.js';
import { parseUrl } from './url.parser.js';

/** URL and RSS full-text fallback share the same extraction and normalization. */
export async function prepareUrl(url: string, metadata: {
  sourceKey?: string; title?: string; publishedAt?: string; updatedAt?: string;
} = {}): Promise<KnowledgeInput> {
  const canonical = normalizedUrl(url);
  const parsed = await parseUrl(canonical);
  return prepareInput({
    sourceType: metadata.sourceKey ? 'rss' : 'url',
    source: metadata.sourceKey ?? canonical, sourceKey: metadata.sourceKey,
    documentId: metadata.sourceKey ? undefined : sha256(canonical),
    url: canonical, title: parsed.title ?? metadata.title,
    publishedAt: metadata.publishedAt, updatedAt: metadata.updatedAt, content: parsed.content,
  });
}
