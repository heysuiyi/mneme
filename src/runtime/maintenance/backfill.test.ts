import { describe, expect, it, vi } from 'vitest';
import { backfillLegacyDocuments } from './backfill.js';
import type { ElasticsearchService } from '../../modules/storage/elasticsearch/elasticsearch.service.js';
import type { DocumentsRepository } from '../../modules/storage/documents.repository.js';

function fixture() {
  const source = { id: 'old-id:0', documentId: 'old-id', sourceType: 'url', source: 'https://example.com/', content: 'legacy', contentHash: 'hash', chunkIndex: 0, createdAt: '2026-01-01T00:00:00Z', vector: [1] };
  const data = [{ id: 'old-id:0', source: source as any }];
  const catalog = new Map<string, any>();
  const es = {
    scan: async function* (_query: unknown) { yield data.map((x) => ({ id: x.id, source: { ...x.source } })); },
    writeLegacy: vi.fn(async (chunks: typeof data) => { for (const chunk of chunks) data[0] = { ...chunk, source: { ...chunk.source, legacyMigration: true } }; }),
  };
  const repo = {
    latest: async (id: string) => catalog.get(id),
    legacyRss: vi.fn(async () => undefined),
    publish: vi.fn(async (row: any) => { catalog.set(row.documentId, row); }),
  };
  const run = () => backfillLegacyDocuments(es as unknown as ElasticsearchService, repo as unknown as DocumentsRepository);
  return { data, es, repo, catalog, run };
}

describe('legacy backfill', () => {
  it('preserves IDs and unknown publication date, adding version before publication', async () => {
    const f = fixture();
    await f.run();
    expect(f.data[0].id).toBe('old-id:0');
    expect(f.data[0].source).toMatchObject({ version: 1, ingestedAt: '2026-01-01T00:00:00Z' });
    expect(f.catalog.get('old-id')).toMatchObject({ documentId: 'old-id', version: 1, sourceKey: 'https://example.com/' });
    expect(f.catalog.get('old-id').publishedAt).toBeUndefined();
    await f.run();
    expect(f.repo.publish).toHaveBeenCalledTimes(1);
  });
  it('resumes after ES succeeds but PG publication fails', async () => {
    const f = fixture();
    f.repo.publish.mockRejectedValueOnce(new Error('PG unavailable'));
    await expect(f.run()).rejects.toThrow();
    expect(f.data[0].source.legacyMigration).toBe(true);
    expect(f.catalog.size).toBe(0);
    await f.run();
    expect(f.catalog.get('old-id').version).toBe(1);
  });
  it('never promotes an unmarked versioned orphan or resurrects a deleted document', async () => {
    const f = fixture();
    f.data[0].source.version = 1;
    await expect(f.run()).rejects.toThrow('Mixed legacy');
    expect(f.repo.publish).not.toHaveBeenCalled();
    f.catalog.set('old-id', { deleted: true });
    await f.run();
    expect(f.repo.publish).not.toHaveBeenCalled();
  });
});
