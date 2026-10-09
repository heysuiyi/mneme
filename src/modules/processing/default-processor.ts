import type { KnowledgeInput, ProcessedDocument, Processor } from '../../core/contracts.js';
import type { EmbeddingProvider } from './embedding/embedding.service.js';
import { AppError } from '../../shared/errors.js';
import { chunkText, CURRENT_CHUNKING_VERSION } from './chunker.js';

export class DefaultProcessor implements Processor {
  readonly chunkingVersion = CURRENT_CHUNKING_VERSION;
  constructor(private readonly embeddings: EmbeddingProvider) {}

  /** Used by maintenance dry runs without contacting the embedding provider. */
  preview(input: Pick<KnowledgeInput, 'content' | 'title'>) {
    return chunkText(input.content, undefined, undefined, input.title);
  }

  async process(input: Pick<KnowledgeInput, 'content' | 'title'>): Promise<ProcessedDocument> {
    const pieces = this.preview(input);
    const vectors = await this.embeddings.embed(pieces.map((piece) => piece.embeddingText), 'document');
    if (vectors.length !== pieces.length || vectors.some((vector) => !vector?.length)) throw new AppError('EMBEDDING_FAILED');
    return {
      chunkingVersion: this.chunkingVersion,
      chunks: pieces.map((piece, index) => ({ index: piece.index, content: piece.content, headingPath: piece.headingPath, vector: vectors[index] })),
    };
  }
}
