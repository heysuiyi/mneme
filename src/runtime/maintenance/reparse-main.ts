import { KnowledgeCore } from '../../core/knowledge.js';
import { SearchService } from '../../modules/retrieval/search.service.js';
import { config } from '../config.js';
import { DashScopeEmbeddingProvider, OpenAICompatibleEmbeddingProvider } from '../../modules/processing/embedding/embedding.service.js';
import { ElasticsearchService } from '../../modules/storage/elasticsearch/elasticsearch.service.js';
import { createProcessor } from '../../modules/processing/create-processor.js';
import { prepareInput } from '../../modules/inputs/prepare.js';
import { PgEsKnowledgeStore } from '../../modules/storage/knowledge-store.js';

import { parseHtml, requestHeaders } from '../../modules/inputs/url.parser.js';
import { closePostgres, postgres } from '../../modules/storage/postgres/postgres.service.js';
import type { KnowledgeChunk, SourceType } from '../../modules/storage/types.js';
import { DocumentsRepository } from '../../modules/storage/documents.repository.js';

type Row = {
  documentId: string; version: number; sourceType: SourceType; sourceKey: string;
  canonicalUrl: string; title?: string; publishedAt?: Date; updatedAt?: Date;
};

const apply = process.argv.includes('--apply');
const rssMetadata = process.argv.includes('--rss-metadata');
const quarantineFailed = process.argv.includes('--quarantine-failed');
const hostArgument = process.argv.find((argument) => argument.startsWith('--host='));
const host = hostArgument?.slice('--host='.length) || 'huggingface.co';
const numberArgument = (name: string, fallback: number) => {
  const raw = process.argv.find((argument) => argument.startsWith(`--${name}=`))?.split('=')[1];
  const value = Number(raw ?? fallback);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};
const limit = Math.floor(numberArgument('limit', 20));
const delayMs = Math.floor(numberArgument('delay-ms', 2000));
const es = new ElasticsearchService();

function polluted(chunks: Array<Pick<KnowledgeChunk, 'content'>>): boolean {
  const content = chunks.map((chunk) => chunk.content).join('\n');
  return chunks.some((chunk) => chunk.content.length > 1000)
    || chunks.some((chunk, index) => index > 0 && chunk.content.length <= 120 && chunks[index - 1].content.endsWith(chunk.content))
    || /Back to Articles|Tap or paste here to upload|Sign up or log in to comment|Models mentioned in this article|Article URL:.*Comments URL:.*Points:.*# Comments:|appeared first on|<\/?(?:html|body|p|div|li|ul|h[1-6])\b/is.test(content);
}

function clean(chunks: Array<Pick<KnowledgeChunk, 'content'>>): boolean {
  const content = chunks.map((chunk) => chunk.content).join('\n');
  return chunks.length > 0 && chunks.every((chunk) => chunk.content.length <= 1000)
    && !chunks.some((chunk, index) => index > 0 && chunk.content.length <= 120 && chunks[index - 1].content.endsWith(chunk.content))
    && !/Back to Articles|Tap or paste here to upload|Sign up or log in to comment|Models mentioned in this article|Article URL:.*Comments URL:.*Points:.*# Comments:|appeared first on|<\/?(?:html|body|p|div|li|ul|h[1-6])\b/is.test(content);
}

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function fetchForRepair(url: string): Promise<ReturnType<typeof parseHtml>> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(url, { redirect: 'follow', headers: requestHeaders() });
    if (response.ok) return parseHtml(await response.text(), response.url || url);
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === 2) throw new Error(`HTTP ${response.status}`);
    const retryAfter = Number(response.headers.get('retry-after'));
    await wait(Number.isFinite(retryAfter) ? Math.min(retryAfter * 1000, 30_000) : 2_000 * 2 ** attempt);
  }
  throw new Error('Fetch retry exhausted');
}

try {
  const hostRows = `
    SELECT document_id AS "documentId", version, source_type AS "sourceType", source_key AS "sourceKey",
      canonical_url AS "canonicalUrl", title, published_at AS "publishedAt", source_updated_at AS "updatedAt"
    FROM documents
    WHERE current AND NOT deleted AND canonical_url IS NOT NULL
      AND lower(split_part(split_part(canonical_url, '://', 2), '/', 1)) = lower($1)
    ORDER BY document_id
  `;
  const metadataRows = `
    SELECT DISTINCT d.document_id AS "documentId", d.version, d.source_type AS "sourceType", d.source_key AS "sourceKey",
      d.canonical_url AS "canonicalUrl", d.title, d.published_at AS "publishedAt", d.source_updated_at AS "updatedAt"
    FROM documents d JOIN rss_items i ON i.document_id=d.document_id
    WHERE d.current AND NOT d.deleted AND d.canonical_url IS NOT NULL
      AND i.raw_content ~* 'Article URL:.*Comments URL:.*Points:.*# Comments:'
    ORDER BY d.document_id
  `;
  const rows = (await postgres.query<Row>(rssMetadata ? metadataRows : hostRows, rssMetadata ? [] : [host])).rows;
  const candidates: Row[] = [];
  for (const row of rows) {
    const chunks = (await es.getDocument(row.documentId, row.version)).filter((chunk) => chunk.version === row.version);
    if (polluted(chunks)) candidates.push(row);
  }

  const selected = candidates.slice(0, limit || candidates.length);
  const summary = { mode: apply ? 'apply' : 'dry-run', scope: rssMetadata ? 'rss-metadata' : host, scanned: rows.length, candidates: candidates.length, selected: selected.length, parsed: 0, reparsed: 0, rejected: 0, failed: 0, quarantined: 0 };
  const embeddings = config.embeddingProvider === 'dashscope' ? new DashScopeEmbeddingProvider() : new OpenAICompatibleEmbeddingProvider();
  const processor = createProcessor(embeddings, config.chunkingStrategy, config.laya);
  const documents = new DocumentsRepository();
  const store = new PgEsKnowledgeStore(es, documents);
  const knowledge = new KnowledgeCore(processor, store, new SearchService(embeddings, es, documents));

  for (const [index, row] of selected.entries()) {
    try {
      if (index && delayMs) await wait(delayMs);
      const parsed = await fetchForRepair(row.canonicalUrl);
      const input = prepareInput({
        sourceType: row.sourceType, source: row.sourceKey, sourceKey: row.sourceKey,
        documentId: row.documentId, url: row.canonicalUrl, title: parsed.title ?? row.title,
        publishedAt: row.publishedAt?.toISOString(), updatedAt: row.updatedAt?.toISOString(), content: parsed.content, force: true,
      });
      const chunks = await processor.preview(input);
      if (!clean(chunks)) {
        summary.rejected += 1;
        console.log(JSON.stringify({ event: 'reparse.rejected', current: index + 1, total: selected.length, documentId: row.documentId, url: row.canonicalUrl }));
        continue;
      }
      summary.parsed += 1;
      if (apply) {
        const result = await knowledge.ingest(input);
        if (result.status === 'indexed') summary.reparsed += 1;
      }
      console.log(JSON.stringify({ event: apply ? 'reparse.applied' : 'reparse.validated', current: index + 1, total: selected.length, documentId: row.documentId, chunks: chunks.length, method: parsed.extractionMethod }));
    } catch (error) {
      summary.failed += 1;
      if (apply && quarantineFailed) {
        await documents.remove(row.documentId);
        await postgres.query(`UPDATE rss_items SET processing_status='failed', error_message='Article body could not be recovered', updated_at=NOW() WHERE document_id=$1`, [row.documentId]);
        summary.quarantined += 1;
      }
      console.error(JSON.stringify({ event: 'reparse.failed', current: index + 1, total: selected.length, documentId: row.documentId, url: row.canonicalUrl, error: error instanceof Error ? error.message : 'Unknown error' }));
    }
  }
  console.log(JSON.stringify({ event: 'reparse.completed', ...summary }));
  if (summary.failed || summary.rejected) process.exitCode = 1;
} finally {
  await Promise.all([es.client.close(), closePostgres()]);
}
