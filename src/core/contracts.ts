/** Business data only: importing the core never loads configuration or clients. */
export interface KnowledgeInput {
  /** Already extracted, cleaned and normalized by the input adapter. */
  content: string;
  sourceType: string;
  source: string;
  sourceKey: string;
  documentId?: string;
  title?: string;
  url?: string;
  publishedAt?: string;
  updatedAt?: string;
  force?: boolean;
}

export interface ProcessedChunk {
  index: number;
  content: string;
  headingPath: string[];
  vector: number[];
}
export interface ProcessedDocument {
  chunkingVersion: number;
  chunks: ProcessedChunk[];
}
export interface Processor {
  readonly chunkingVersion: number;
  process(input: Pick<KnowledgeInput, 'content' | 'title'>): Promise<ProcessedDocument>;
}
export interface SaveResult {
  documentId: string;
  status: 'indexed' | 'duplicate';
  chunks: number;
}

/** Public document data. Vectors are private to the storage implementation. */
export interface DocumentChunk {
  id: string;
  documentId: string;
  version: number;
  chunkingVersion?: number;
  chunkIndex: number;
  sourceType: string;
  source: string;
  title?: string;
  url?: string;
  content: string;
  headingPath?: string[];
  contentHash: string;
  createdAt: string;
  publishedAt?: string;
  updatedAt?: string;
  ingestedAt: string;
}
export interface RecentDocumentsPage {
  items: DocumentChunk[];
  page: number;
  pageSize: number;
  total: number;
}
export interface KnowledgeStore {
  /** Skip materialize for duplicates; await it at most once before publishing. */
  save(input: KnowledgeInput, materialize: (resolved: KnowledgeInput) => Promise<ProcessedDocument>): Promise<SaveResult>;
  get(documentId: string, version?: number): Promise<DocumentChunk[]>;
  recent(limit: number): Promise<DocumentChunk[]>;
  recentPage(page: number, pageSize: number): Promise<RecentDocumentsPage>;
  delete(documentId: string): Promise<number>;
}

export type SearchMode = 'balanced' | 'exact' | 'explore';
export interface SearchTime { from?: string; to?: string; preferRecent?: boolean; }
export interface SearchOptions { mode?: SearchMode; time?: SearchTime; depth?: 'snippet' | 'context'; }
export interface SearchRequest extends SearchOptions { query: string; limit?: number; }
export interface SearchResult {
  title?: string;
  documentId: string;
  version?: number;
  chunkingVersion?: number;
  headingPath?: string[];
  source: string;
  url?: string;
  publishedAt?: string | null;
  updatedAt?: string | null;
  ingestedAt?: string;
  content: string;
  score: number;
  truncated?: boolean;
}
export interface Retriever { search(request: SearchRequest): Promise<SearchResult[]>; }
export interface KnowledgeWriter { ingest(input: KnowledgeInput): Promise<SaveResult>; }
export type KnowledgeReader = Retriever & Pick<KnowledgeStore, 'get' | 'recent'>;
export type KnowledgeApi = KnowledgeWriter & Retriever & Pick<KnowledgeStore, 'get' | 'recent' | 'recentPage' | 'delete'>;
