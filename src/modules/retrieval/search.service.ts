import type { EmbeddingProvider } from '../processing/embedding/embedding.service.js';
import type { ElasticsearchService } from '../storage/elasticsearch/elasticsearch.service.js';
import { config } from '../../runtime/config.js';
import type { KnowledgeChunk } from '../storage/types.js';
import type { Retriever, SearchRequest, SearchResult, SearchTime } from '../../core/contracts.js';
import type { DocumentsRepository } from '../storage/documents.repository.js';
import { AppError } from '../../shared/errors.js';
import { z } from 'zod';
import { createLogger } from '../../runtime/logging/logger.js';


interface Scored { source: KnowledgeChunk; score: number; }
const normalise = (items: Scored[]) => {
  const max = Math.max(...items.map((x) => x.score), 0);
  return new Map(items.map((x) => [x.source.id, max ? x.score / max : 0]));
};
export function uniqueDocuments(results: SearchResult[], limit: number): SearchResult[] {
  const seen = new Set<string>();
  return results.filter((result) => {
    if (seen.has(result.documentId)) return false;
    seen.add(result.documentId); return true;
  }).slice(0, limit);
}
const logger = createLogger('retrieval');
export class SearchService implements Retriever {
  constructor(private readonly embeddings: EmbeddingProvider, private readonly elasticsearch: ElasticsearchService,
    private readonly documents: DocumentsRepository, private readonly upgrades?: { request(documentId: string, version: number, chunkingVersion: number): void }) {}

  async search({ query, limit = 5, ...options }: SearchRequest): Promise<SearchResult[]> {
    const started = performance.now();
    const safeLimit = Math.max(1, Math.min(limit, 20));
    const mode = options.mode ?? 'balanced';
    const depth = options.depth ?? 'snippet';
    const time = validateTime(options.time);
    const filters = timeFilters(time);
    const baseSize = Math.max(safeLimit * 20, 100);
    let vector: number[] | undefined;
    let candidates: Scored[] = [];
    let semanticScores = new Map<string, number>();
    let lexicalScores = new Map<string, number>();
    let eligible: KnowledgeChunk[] = [];
    // Bounded expansion when old versions occupy the initial candidate pool.
    for (const multiplier of [1, 2]) {
      const size = Math.min(baseSize * multiplier * (mode === 'explore' ? 2 : 1), 800);
      const lexicalQuery = mode === 'exact' ? { match_phrase: { content: { query } } } : { match: { content: { query } } };
      const lexicalPromise = this.elasticsearch.client.search<KnowledgeChunk>({ index: config.index, size,
        query: { bool: { must: [lexicalQuery], filter: filters } } });
      // Attach rejection handlers in the same turn, before waiting on embedding.
      const semanticPromise = mode === 'exact' ? Promise.resolve(undefined) : (async () => {
        if (!vector) [vector] = await this.embeddings.embed([query], 'query');
        return this.elasticsearch.client.search<KnowledgeChunk>({ index: config.index, size,
          knn: { field: 'vector', query_vector: vector, k: size, num_candidates: Math.min(size * 5, 4000), filter: filters } });
      })();
      const [bm25, knn] = await Promise.all([lexicalPromise, semanticPromise]);
      const lexical = bm25.hits.hits.flatMap((hit) => hit._source ? [{ source: hit._source, score: hit._score ?? 0 }] : []);
      const semantic = knn?.hits.hits.flatMap((hit) => hit._source ? [{ source: hit._source, score: hit._score ?? 0 }] : []) ?? [];
      lexicalScores = normalise(lexical); semanticScores = normalise(semantic);
      candidates = [...lexical, ...semantic];
      const unique = new Map(candidates.map(({ source }) => [source.id, source]));
      const current = new Map((await this.documents.currents([...new Set([...unique.values()].map((c) => c.documentId))])).map((doc) => [doc.documentId, doc]));
      eligible = [...unique.values()].filter((chunk) => {
        const doc = current.get(chunk.documentId);
        if (!doc || doc.version !== chunk.version || (doc.activeChunkingVersion ?? 1) !== (chunk.chunkingVersion ?? 1)) return false;
        // Metadata may be mid-update in ES; authoritative dates still enforce hard bounds.
        const published = doc.publishedAt ? Date.parse(doc.publishedAt) : NaN;
        if ((time.from || time.to) && (!Number.isFinite(published) || (time.from && published < Date.parse(time.from)) || (time.to && published >= Date.parse(time.to)))) return false;
        return mode !== 'exact' || literal(chunk.content).includes(literal(query));
      }).map((chunk) => {
        const doc = current.get(chunk.documentId)!;
        return { ...chunk, title: doc.title, url: doc.canonicalUrl, publishedAt: doc.publishedAt, updatedAt: doc.updatedAt, ingestedAt: doc.ingestedAt };
      });
      if (new Set(eligible.map((c) => c.documentId)).size >= safeLimit) break;
    }
    const now = Date.now();
    const weights = mode === 'explore' ? [.2, .8] : [.4, .6];
    const ranked = eligible.map((source) => ({ source, score:
      (mode === 'exact' ? lexicalScores.get(source.id) ?? 0 : (lexicalScores.get(source.id) ?? 0) * weights[0] + (semanticScores.get(source.id) ?? 0) * weights[1]) + freshnessBonus(source, time.preferRecent, now),
    })).sort((a, b) => b.score - a.score || a.source.id.localeCompare(b.source.id));
    const selected: typeof ranked = [];
    const seen = new Set<string>();
    for (const hit of ranked) {
      if (seen.has(hit.source.documentId)) continue;
      seen.add(hit.source.documentId); selected.push(hit);
      if (selected.length === safeLimit) break;
    }
    const results: SearchResult[] = [];
    let budget = 24000;
    for (const { source, score } of selected) {
      if (!budget) break;
      const chunkingVersion = source.chunkingVersion ?? 1;
      this.upgrades?.request(source.documentId, source.version, chunkingVersion);
      const chunks = depth === 'context' ? await this.elasticsearch.getWindow(source.documentId, source.version, Math.max(0, source.chunkIndex - 1), source.chunkIndex + 1, chunkingVersion) : [source];
      const text = joinWindows(chunks.length ? chunks : [source]);
      const content = text.slice(0, Math.min(4000, budget));
      budget -= content.length;
      results.push({ documentId: source.documentId, version: source.version, chunkingVersion, title: source.title, headingPath: source.headingPath, source: source.source, url: source.url,
        publishedAt: source.publishedAt ?? null, updatedAt: source.updatedAt ?? null, ingestedAt: source.ingestedAt,
        content, score, truncated: content.length < text.length });
    }
    const finalVersions = new Map((await this.documents.currents(results.map((r) => r.documentId))).map((d) => [d.documentId, d.version]));
    // A concurrent chunking upgrade does not invalidate already-read content; only a
    // document content-version change or deletion must hide this response.
    const visible = results.filter((r) => finalVersions.get(r.documentId) === r.version);
    if (visible.length && results.length < selected.length) visible[visible.length - 1].truncated = true;
    logger.info('retrieval.completed', { mode, depth, durationMs: Math.round(performance.now() - started), candidateCount: candidates.length, returnedCount: visible.length });
    return visible;
  }
}
interface ValidatedTime { from?: string; to?: string; preferRecent: boolean; }
function validateTime(input?: SearchTime): ValidatedTime {
  const date = z.string().datetime({ offset: true });
  if ((input?.from !== undefined && !date.safeParse(input.from).success) || (input?.to !== undefined && !date.safeParse(input.to).success) || (input?.from && input?.to && Date.parse(input.from) >= Date.parse(input.to))) throw new AppError('SEARCH_TIME_INVALID');
  return { from: input?.from, to: input?.to, preferRecent: input?.preferRecent ?? true };
}
function timeFilters(time: ValidatedTime): object[] {
  if (!time.from && !time.to) return [];
  return [{ exists: { field: 'publishedAt' } }, { range: { publishedAt: { ...(time.from ? { gte: time.from } : {}), ...(time.to ? { lt: time.to } : {}) } } }];
}
function freshnessBonus(source: KnowledgeChunk, enabled: boolean, now: number): number {
  if (!enabled) return 0;
  const timestamp = source.updatedAt ?? source.publishedAt; const date = timestamp ? Date.parse(timestamp) : NaN;
  if (!Number.isFinite(date) || date > now) return 0;
  return Math.max(0, .03 * (1 - Math.min(now - date, 180 * 86400000) / (180 * 86400000)));
}
const literal = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
function joinWindows(chunks: KnowledgeChunk[]): string {
  // v3/v4 store exact, disjoint source ranges, including their separators.
  // Repeated text at a boundary is real source content, not overlap.
  if (chunks.every((chunk) => chunk.chunkingVersion === 3 || chunk.chunkingVersion === 4)) return chunks.map((chunk) => chunk.content).join('');
  let text = '';
  for (const chunk of chunks) {
    let overlap = Math.min(text.length, chunk.content.length);
    while (overlap && !text.endsWith(chunk.content.slice(0, overlap))) overlap--;
    text += (text && !overlap ? '\n' : '') + chunk.content.slice(overlap);
  }
  return text;
}
