import { describe, expect, it, vi } from 'vitest';
import { BudgetProcessor } from './budget-processor.js';
import { createProcessor } from './create-processor.js';

describe('budget processor integration', () => {
  it('previews without vectors and processes the same lossless slices as version 3', async () => {
    const embed = vi.fn(async (texts: string[]) => texts.map(() => [1, 2]));
    const processor = new BudgetProcessor({ embed }, { maxSize: 60 });
    const input = { content: '重复正文。'.repeat(40), title: '报告' };
    const preview = await processor.preview(input);
    expect(embed).not.toHaveBeenCalled();
    const result = await processor.process(input);
    expect(result.chunkingVersion).toBe(3);
    expect(result.chunks.map((c) => c.content)).toEqual(preview.map((c) => c.content));
    expect(result.chunks.map((c) => c.content).join('')).toBe(input.content);
    expect(embed).toHaveBeenCalledExactlyOnceWith(preview.map((c) => c.embeddingText), 'document');
  });

  it('fails before embedding when scoring fails', async () => {
    const embed = vi.fn();
    const processor = new BudgetProcessor({ embed }, {}, { score: async () => { throw new Error('offline'); } });
    await expect(processor.process({ content: 'A\n\nB' })).rejects.toThrow('offline');
    expect(embed).not.toHaveBeenCalled();
  });

  it.each([[], [[NaN]], [[Infinity]], [[]]].map((vectors) => ({ vectors })))('rejects unusable embeddings $vectors', async ({ vectors }) => {
    const processor = new BudgetProcessor({ embed: async () => vectors });
    await expect(processor.process({ content: 'body' })).rejects.toMatchObject({ code: 'EMBEDDING_FAILED' });
  });

  it('selects the same processor implementation for every runtime entry point', () => {
    const embeddings = { embed: vi.fn() };
    expect(createProcessor(embeddings).chunkingVersion).toBe(2);
    expect(createProcessor(embeddings, 'budget')).toBeInstanceOf(BudgetProcessor);
    expect(() => createProcessor(embeddings, 'typo')).toThrow('Unknown CHUNKING_STRATEGY');
  });
});
