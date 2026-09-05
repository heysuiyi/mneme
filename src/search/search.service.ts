import type { EmbeddingProvider } from '../embedding/embedding.service.js';
import { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import { config } from '../config.js';
import type { KnowledgeChunk, SearchResult } from '../types.js';
import { DocumentsRepository } from '../documents/documents.repository.js';
import { AppError } from '../http/errors.js';

interface Scored { source: KnowledgeChunk; score: number; }
const normalise = (items: Scored[]) => { const max = Math.max(...items.map((x) => x.score), 0); return new Map(items.map((x) => [x.source.id, max ? x.score / max : 0])); };

/** Keeps the best-matching chunk for each document, preserving ranking order. */
export function uniqueDocuments(results: SearchResult[], limit: number): SearchResult[] {
  const seen = new Set<string>();
  return results.filter((result) => {
    if (seen.has(result.documentId)) return false;
    seen.add(result.documentId);
    return true;
  }).slice(0, limit);
}

export class SearchService {
  constructor(private readonly embeddings: EmbeddingProvider, private readonly elasticsearch: ElasticsearchService, private readonly documents = new DocumentsRepository()) {}

  async search(query: string, limit = 5, options: SearchOptions = {}): Promise<SearchResult[]> {
    const safeLimit = Math.max(1, Math.min(limit, 20));
    const mode = options.mode ?? 'balanced'; const time = validateTime(options.time);
    // Search a broad chunk pool so highly chunked documents do not crowd out related documents after deduplication.
    const candidateSize = Math.max(safeLimit * 20, 100);
    const filters = timeFilters(time);
    const lexicalQuery = mode === 'exact' ? { match_phrase: { content: { query } } } : { match: { content: { query } } };
    const bm25Promise = this.elasticsearch.client.search<KnowledgeChunk>({ index: config.index, size: candidateSize, query: { bool: { must: [lexicalQuery], filter: filters } } });
    if (mode === 'exact') {
      const bm25 = await bm25Promise;
      const lexical = bm25.hits.hits.flatMap((hit) => hit._source ? [{ source: hit._source, score: hit._score ?? 0 }] : []);
      return this.currentAndRank(lexical, new Map(), safeLimit, time.preferRecent);
    }
    const [vector] = await this.embeddings.embed([query], 'query');
    const [bm25, knn] = await Promise.all([bm25Promise,
      this.elasticsearch.client.search<KnowledgeChunk>({ index: config.index, size: candidateSize, knn: { field: 'vector', query_vector: vector, k: candidateSize, num_candidates: candidateSize * 5, filter: filters } }),
    ]);
    const lexical = bm25.hits.hits.flatMap((hit) => hit._source ? [{ source: hit._source, score: hit._score ?? 0 }] : []);
    const semantic = knn.hits.hits.flatMap((hit) => hit._source ? [{ source: hit._source, score: hit._score ?? 0 }] : []);
    return this.currentAndRank([...lexical, ...semantic], normalise(semantic), safeLimit, time.preferRecent, normalise(lexical), mode);
  }

  private async currentAndRank(candidates: Scored[], semanticScores: Map<string, number>, limit: number, preferRecent: boolean, lexicalScores = normalise(candidates), mode: SearchMode = 'exact'): Promise<SearchResult[]> {
    const sources = new Map<string, KnowledgeChunk>();
    candidates.forEach(({ source }) => sources.set(source.id, source));
    const current = await Promise.all([...sources.values()].map(async (source) => (await this.documents.isCurrent(source.documentId, source.version)) ? source : undefined));
    const now = Date.now();
    const rankedChunks = current.flatMap((source) => source ? [{ title: source.title, content: source.content, source: source.source, url: source.url, documentId: source.documentId, version: source.version, score: mode === 'exact' ? (lexicalScores.get(source.id) ?? 0) : (lexicalScores.get(source.id) ?? 0) * .4 + (semanticScores.get(source.id) ?? 0) * .6 + freshnessBonus(source, preferRecent, now) }] : [])
      .sort((a, b) => b.score - a.score);
    return uniqueDocuments(rankedChunks, limit);
  }
}

export type SearchMode = 'balanced' | 'exact' | 'explore';
export interface SearchTime { from?: string; to?: string; preferRecent?: boolean; }
export interface SearchOptions { mode?: SearchMode; time?: SearchTime; depth?: 'snippet' | 'context'; }
interface ValidatedTime { from?: string; to?: string; preferRecent: boolean; }
function validateTime(input?: SearchTime): ValidatedTime {
  const valid = (value: string | undefined) => !value || (/([zZ]|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)));
  if (!valid(input?.from) || !valid(input?.to) || (input?.from && input?.to && Date.parse(input.from) >= Date.parse(input.to))) throw new AppError('SEARCH_TIME_INVALID');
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
