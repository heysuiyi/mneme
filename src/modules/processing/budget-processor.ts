import type { KnowledgeInput, ProcessedDocument, Processor } from '../../core/contracts.js';
import { AppError } from '../../shared/errors.js';
import type { EmbeddingProvider } from './embedding/embedding.service.js';
import { BUDGET_CHUNKING_VERSION, chunkWithBudget } from './budget/chunker.js';
import type { BoundaryScorer, BudgetOptions } from './budget/types.js';

export class BudgetProcessor implements Processor {
  constructor(private readonly embeddings: EmbeddingProvider, private readonly options: BudgetOptions = {}, private readonly scorer?: BoundaryScorer,
    readonly chunkingVersion: number = BUDGET_CHUNKING_VERSION) {
    if (!Number.isSafeInteger(chunkingVersion) || chunkingVersion < BUDGET_CHUNKING_VERSION) throw new Error('Invalid budget chunking version');
  }

  /** Exposes source ranges and boundary decisions without generating embeddings. */
  inspect(input: Pick<KnowledgeInput, 'content' | 'title'>) {
    return chunkWithBudget(input.content, input.title, this.options, this.scorer);
  }
  async preview(input: Pick<KnowledgeInput, 'content' | 'title'>) { return (await this.inspect(input)).chunks; }

  async process(input: Pick<KnowledgeInput, 'content' | 'title'>): Promise<ProcessedDocument> {
    const pieces = await this.preview(input);
    if (!pieces.length) throw new AppError('CONTENT_EMPTY');
    const vectors = await this.embeddings.embed(pieces.map((p) => p.embeddingText), 'document');
    if (vectors.length !== pieces.length || vectors.some((v) => !v?.length || v.some((n) => !Number.isFinite(n)))) throw new AppError('EMBEDDING_FAILED');
    return { chunkingVersion: this.chunkingVersion, chunks: pieces.map((piece, index) => ({
      index, content: piece.content, headingPath: piece.headingPath, vector: vectors[index],
    })) };
  }
}
