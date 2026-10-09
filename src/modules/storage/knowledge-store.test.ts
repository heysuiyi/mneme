import { describe, expect, it, vi } from 'vitest';
import { KnowledgeCore } from '../../core/knowledge.js';
import { DefaultProcessor } from '../processing/default-processor.js';
import { prepareInput, type RawInput } from '../inputs/prepare.js';
import { PgEsKnowledgeStore } from './knowledge-store.js';
import type { DocumentVersion, DocumentsRepository } from './documents.repository.js';
import type { ElasticsearchService } from './elasticsearch/elasticsearch.service.js';
import type { KnowledgeChunk } from './types.js';

function fixture() {
  const rows: DocumentVersion[] = [];
  const chunks = new Map<string, KnowledgeChunk>();
  const repo = {
    latestBySourceKey: async (key: string) => rows.filter((r) => r.sourceKey === key).at(-1),
    latest: async (id: string) => rows.filter((r) => r.documentId === id).at(-1),
    current: async (id: string) => rows.find((r) => r.documentId === id && r.current && !r.deleted),
    published: async (id: string, version: number) => rows.find((r) => r.documentId === id && r.version === version && !r.deleted),
    publish: vi.fn(async (next: Omit<DocumentVersion, 'current'>) => {
      if (rows.some((r) => r.documentId === next.documentId && r.version === next.version)) throw new Error('duplicate version');
      rows.filter((r) => r.documentId === next.documentId).forEach((r) => { r.current = false; });
      rows.push({ ...next, current: true });
    }),
    updateMetadata: vi.fn(async (row: DocumentVersion) => { Object.assign(rows.find((r) => r.documentId === row.documentId && r.version === row.version)!, row); }),
    remove: async (id: string) => { rows.filter((r) => r.documentId === id).forEach((r) => { r.current = false; r.deleted = true; }); },
    recent: async (limit: number) => rows.filter((r) => r.current && !r.deleted).slice(-limit),
  };
  const es = {
    indexChunks: vi.fn(async (next: KnowledgeChunk[]) => { next.forEach((c) => chunks.set(c.id, c)); }),
    deleteVersion: async (id: string, version: number) => { for (const [key,c] of chunks) if (c.documentId === id && c.version === version) chunks.delete(key); },
    deleteDocument: vi.fn(async (id: string) => { let count = 0; for (const [key,c] of chunks) if (c.documentId === id) { chunks.delete(key); count++; } return count; }),
    getDocument: vi.fn(async (id: string, version?: number) => [...chunks.values()].filter((c) => c.documentId === id && (version === undefined || c.version === version))),
    getWindow: async (id: string, version: number, from: number, to: number) => [...chunks.values()].filter((c) => c.documentId === id && c.version === version && c.chunkIndex >= from && c.chunkIndex <= to),
    updateMetadata: vi.fn(async (row: DocumentVersion) => { for (const c of chunks.values()) if (c.documentId === row.documentId && c.version === row.version) Object.assign(c, { title: row.title, url: row.canonicalUrl, publishedAt: row.publishedAt, updatedAt: row.updatedAt }); }),
  };
  const embeddings = { embed: vi.fn(async (texts: string[]) => texts.map(() => [1])) };
  const docs = new PgEsKnowledgeStore(es as unknown as ElasticsearchService, repo as unknown as DocumentsRepository);
  const processor = new DefaultProcessor(embeddings);
  const core = new KnowledgeCore(processor, docs, { search: async () => [] });
  // This helper represents input adaptation, never part of the core.
  const ingest = { ingest: (raw: RawInput) => core.ingest(prepareInput(raw)) };
  return { rows, chunks, es, repo, embeddings, processor, core, ingest, docs };
}
const input = (content: string) => ({ sourceType: 'url' as const, source: 'https://example.com', content });

describe('document lifecycle regressions', () => {
  it('deduplicates normalized input before processing and persists the exact prepared body', async () => {
    const f = fixture();
    const process = vi.spyOn(f.processor, 'process');
    await f.ingest.ingest(input('  First.  \r\n\r\n\r\nSecond.  '));
    const duplicate = await f.ingest.ingest(input('First.\n\nSecond.'));
    expect(duplicate.status).toBe('duplicate');
    expect(process).toHaveBeenCalledTimes(1);
    expect(f.repo.publish).toHaveBeenCalledWith(expect.objectContaining({ normalizedContent: 'First.\n\nSecond.' }));
    expect(f.embeddings.embed).toHaveBeenCalledTimes(1);
  });

  it('resolves inherited title before invoking a replacement processor', async () => {
    const f = fixture();
    const first = await f.ingest.ingest({ ...input('A'), title: 'Original title' });
    const process = vi.spyOn(f.processor, 'process');
    await f.ingest.ingest(input('B'));
    await f.ingest.ingest(input('A'));
    expect(process).toHaveBeenCalledWith(expect.objectContaining({ content: 'B', title: 'Original title' }));
    expect(f.rows.map((row) => row.version)).toEqual([1, 2, 3]);
    expect((await f.docs.get(first.documentId))[0]).toMatchObject({ content: 'A', version: 3 });
    expect(f.embeddings.embed).toHaveBeenLastCalledWith(['Original title\n\nA'], 'document');
  });

  it('keeps the published version after processing fails, without touching ES', async () => {
    const f = fixture();
    const first = await f.ingest.ingest(input('A'));
    f.embeddings.embed.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(f.ingest.ingest(input('B'))).rejects.toThrow('provider unavailable');
    expect(f.es.indexChunks).toHaveBeenCalledTimes(1);
    expect(f.repo.publish).toHaveBeenCalledTimes(1);
    expect((await f.docs.get(first.documentId))[0].content).toBe('A');
  });

  it('serializes deletion with in-flight publication using the shared document lock', async () => {
    const f = fixture();
    const first = await f.ingest.ingest(input('A'));
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const processing = new Promise<void>((resolve) => { entered = resolve; });
    f.embeddings.embed.mockImplementationOnce(async () => { entered(); await blocked; return [[1]]; });
    const write = f.ingest.ingest(input('B'));
    await processing;
    const deletion = f.core.delete(first.documentId);
    release();
    await Promise.all([write, deletion]);
    expect(await f.core.get(first.documentId)).toEqual([]);
    expect(await f.core.get(first.documentId, 2)).toEqual([]);
    expect(f.chunks.size).toBe(0);
  });

  it('serializes concurrent updates before assigning versions and writing chunks', async () => {
    const f = fixture();
    const { documentId } = await f.ingest.ingest(input('old'));
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    f.embeddings.embed.mockImplementationOnce(async () => { started(); await blocked; return [[1]]; });
    const a = f.ingest.ingest(input('A')); await entered;
    const b = f.ingest.ingest(input('B')); release();
    await Promise.all([a, b]);
    expect(f.rows.map((r) => r.version)).toEqual([1, 2, 3]);
    expect((await f.docs.get(documentId)).map((c) => c.content)).toEqual(['B']);
    expect((await f.docs.get(documentId, 2)).map((c) => c.content)).toEqual(['A']);
  });

  it('keeps the old version on partial writes or publish failure and cleans orphan tails on retry', async () => {
    const f = fixture();
    const { documentId } = await f.ingest.ingest(input('old'));
    f.es.indexChunks.mockImplementationOnce(async (next) => {
      f.chunks.set(next[0].id, next[0]);
      f.chunks.set(`${documentId}:2:99`, { ...next[0], id: `${documentId}:2:99`, chunkIndex: 99 });
      throw new Error('bulk failed');
    });
    await expect(f.ingest.ingest(input('new'))).rejects.toThrow('bulk failed');
    expect((await f.docs.get(documentId))[0].content).toBe('old');
    expect(await f.docs.get(documentId, 2)).toEqual([]);
    expect((await f.docs.recent(5)).map((c) => c.version)).toEqual([1]);
    f.repo.publish.mockRejectedValueOnce(new Error('PG failed'));
    await expect(f.ingest.ingest(input('new'))).rejects.toThrow('PG failed');
    expect((await f.docs.get(documentId))[0].content).toBe('old');
    await f.ingest.ingest(input('retry'));
    expect((await f.docs.get(documentId)).map((c) => c.content)).toEqual(['retry']);
    expect(f.chunks.has(`${documentId}:2:99`)).toBe(false);
  });

  it('hides deleted history and allows identical source content to be reingested', async () => {
    const f = fixture();
    const { documentId } = await f.ingest.ingest(input('same'));
    f.es.deleteDocument.mockRejectedValueOnce(new Error('ES unavailable'));
    await expect(f.docs.delete(documentId)).rejects.toThrow();
    expect(await f.docs.get(documentId, 1)).toEqual([]);
    expect(await f.docs.recent(5)).toEqual([]);
    await f.docs.delete(documentId);
    expect((await f.ingest.ingest(input('same'))).status).toBe('indexed');
    expect((await f.docs.get(documentId))[0]).toMatchObject({ content: 'same', version: 2 });
    expect((await f.docs.get(documentId))[0]).not.toHaveProperty('vector');
  });

  it('does not expose an orphan document without a published catalog entry', async () => {
    const f = fixture();
    f.repo.publish.mockRejectedValueOnce(new Error('publish failed'));
    await expect(f.ingest.ingest(input('orphan'))).rejects.toThrow();
    const id = [...f.chunks.values()][0].documentId;
    expect(await f.docs.get(id)).toEqual([]);
    expect(f.es.getDocument).not.toHaveBeenCalled();
  });

  it('updates metadata without reembedding or changing version, and preserves distinct sources', async () => {
    const f = fixture();
    const { documentId } = await f.ingest.ingest(input('same'));
    const result = await f.ingest.ingest({ ...input('same'), publishedAt: '2026-09-01T00:00:00Z', title: 'new title' });
    expect(result.status).toBe('duplicate');
    expect(f.embeddings.embed).toHaveBeenCalledTimes(1);
    expect(f.rows).toHaveLength(1);
    expect((await f.docs.get(documentId))[0]).toMatchObject({ title: 'new title', publishedAt: '2026-09-01T00:00:00.000Z' });
    const other = await f.ingest.ingest({ ...input('same'), source: 'https://other.example' });
    expect(other.documentId).not.toBe(documentId);
  });

  it('can force a new version when maintenance changes chunking but not content', async () => {
    const f = fixture();
    const { documentId } = await f.ingest.ingest(input('same'));
    const result = await f.ingest.ingest({ ...input('same'), force: true });
    expect(result.status).toBe('indexed');
    expect(f.embeddings.embed).toHaveBeenCalledTimes(2);
    expect((await f.docs.get(documentId))[0]).toMatchObject({ version: 2, content: 'same' });
  });
});
