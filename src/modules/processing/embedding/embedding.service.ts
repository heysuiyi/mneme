import { AppError } from '../../../shared/errors.js';
import OpenAI from 'openai';
import { config } from '../../../runtime/config.js';

export interface EmbeddingProvider {
  embed(texts: string[], textType?: 'document' | 'query'): Promise<number[][]>;
}

export class OpenAICompatibleEmbeddingProvider implements EmbeddingProvider {
  private readonly client = new OpenAI({ baseURL: config.embeddingBaseUrl, apiKey: config.embeddingApiKey });

  async embed(texts: string[], textType: 'document' | 'query' = 'document'): Promise<number[][]> {
    try { return await this.embedUnchecked(texts, textType); }
    catch (cause) { throw new AppError('EMBEDDING_FAILED', { cause }); }
  }

  private async embedUnchecked(texts: string[], _textType: 'document' | 'query'): Promise<number[][]> {
    if (texts.length === 0) return [];
    const response = await this.client.embeddings.create({
      model: config.embeddingModel,
      input: texts,
      dimensions: config.embeddingDimensions,
    });
    const vectors = response.data.sort((a, b) => a.index - b.index).map((item) => item.embedding);
    if (vectors.some((vector) => vector.length !== config.embeddingDimensions)) {
      throw new Error(`Embedding dimensions do not match EMBEDDING_DIMENSIONS=${config.embeddingDimensions}`);
    }
    return vectors;
  }
}

interface DashScopeResponse {
  code?: string;
  message?: string;
  output?: { embeddings?: Array<{ embedding: number[]; text_index: number }> };
}

/** Native DashScope API adapter; supports Qwen query/document embedding modes. */
export class DashScopeEmbeddingProvider implements EmbeddingProvider {
  async embed(texts: string[], textType: 'document' | 'query' = 'document'): Promise<number[][]> {
    try { return await this.embedUnchecked(texts, textType); }
    catch (cause) { throw new AppError('EMBEDDING_FAILED', { cause }); }
  }

  private async embedUnchecked(texts: string[], textType: 'document' | 'query'): Promise<number[][]> {
    const batches: string[][] = [];
    for (let index = 0; index < texts.length; index += 20) batches.push(texts.slice(index, index + 20));
    const vectors: number[][] = [];
    for (const batch of batches) {
      const response = await fetch(config.dashscopeEmbeddingUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.dashscopeApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: config.embeddingModel,
          input: { texts: batch },
          parameters: { dimension: config.embeddingDimensions, output_type: 'dense', text_type: textType },
        }),
      });
      const body = await response.json() as DashScopeResponse;
      if (!response.ok || body.code) throw new Error(`DashScope embedding failed: ${body.code ?? response.status} ${body.message ?? ''}`.trim());
      const embeddings = body.output?.embeddings?.sort((a, b) => a.text_index - b.text_index) ?? [];
      if (embeddings.length !== batch.length) throw new Error('DashScope returned an incomplete embedding batch');
      for (const item of embeddings) {
        if (item.embedding.length !== config.embeddingDimensions) throw new Error(`DashScope vector dimensions do not match EMBEDDING_DIMENSIONS=${config.embeddingDimensions}`);
        vectors.push(item.embedding);
      }
    }
    return vectors;
  }
}
