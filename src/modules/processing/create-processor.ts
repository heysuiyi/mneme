import type { EmbeddingProvider } from './embedding/embedding.service.js';
import { DefaultProcessor } from './default-processor.js';
import { BudgetProcessor } from './budget-processor.js';
import { LayaBoundaryScorer, type LayaOptions } from './budget/laya-scorer.js';

export function createProcessor(embeddings: EmbeddingProvider, strategy = 'legacy', laya?: LayaOptions) {
  if (strategy === 'legacy') return new DefaultProcessor(embeddings);
  if (strategy === 'budget') return new BudgetProcessor(embeddings);
  if (strategy === 'budget-laya') {
    if (!laya?.baseUrl) throw new Error('LAYA_BASE_URL is required for budget-laya');
    return new BudgetProcessor(embeddings, {}, new LayaBoundaryScorer(laya), 4);
  }
  throw new Error(`Unknown CHUNKING_STRATEGY: ${strategy}`);
}
