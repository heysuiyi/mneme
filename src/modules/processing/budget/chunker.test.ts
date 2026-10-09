import { describe, expect, it, vi } from 'vitest';
import { chunkWithBudget } from './chunker.js';
import { makeWindow, renderWindow } from './boundaries.js';
import { buildUnits } from './units.js';
import { partition } from './partition.js';
import { configure, type BoundaryDecision, type BoundaryScorer, type Unit } from './types.js';

describe('budget segmentation', () => {
  it('ends a chunk early to keep a conclusion with its qualification', async () => {
    const content = ['A'.repeat(30), 'B'.repeat(30), 'C'.repeat(30), 'D'.repeat(20)].join('\n\n');
    const scorer: BoundaryScorer = { score: async (windows) => windows.map(({ boundary }) => ({ boundary,
      dependency: boundary === 1 ? 1 : 0, separation: boundary === 1 ? 0 : 1, confidence: 1 })) };
    const plan = await chunkWithBudget(content, undefined, { maxSize: 80, targetMin: 20, targetMax: 70 }, scorer);
    expect(plan.chunks.map((c) => c.content)).toEqual(['A'.repeat(30) + '\n\n', 'B'.repeat(30) + '\n\n' + 'C'.repeat(30) + '\n\n', 'D'.repeat(20)]);
    expect(plan.chunks.map((c) => c.content).join('')).toBe(content);
  });

  it.each([
    '  # Intro\n\nFirst paragraph.\n\n## Details\n\n第二段，包含条件。\n\n# Tail\n\n',
    '# Code\n\n```ts\nconst value = 1;\n\n# not a heading\n' + 'call();\n'.repeat(30) + '```\n\nAfter code.',
    '# Table\n\n| Model | Score |\n| --- | --- |\n' + '| Example | 88% |\n'.repeat(25),
    '- First\n  continuation\n- Second\n\n' + '长段落😀'.repeat(60),
    '零'.repeat(70) + '\n\n' + '零'.repeat(70),
    '# Only heading\n\n',
  ])('preserves every source character and ordered spans: %s', async (content) => {
    const plan = await chunkWithBudget(content, 'Document', { maxSize: 100 });
    expect(plan.chunks.map((c) => c.content).join('')).toBe(content);
    expect(plan.units.map((u) => content.slice(u.start, u.end)).join('')).toBe(content);
    let end = 0;
    for (const chunk of plan.chunks) {
      expect(chunk.start).toBe(end);
      expect(chunk.content).toBe(content.slice(chunk.start, chunk.end));
      expect(chunk.embeddingText.length).toBeLessThanOrEqual(100);
      expect(chunk.content).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
      end = chunk.end;
    }
    expect(end).toBe(content.length);
  });

  it('binds headings to following content and ignores headings inside a fence', async () => {
    const content = '# Parent\n## Child\nBody.\n\n```md\n# Not heading\n```\n\nNext paragraph.';
    const { units } = await chunkWithBudget(content, undefined, { maxSize: 200 });
    expect(units[0].headingPath).toEqual(['Parent', 'Child']);
    expect(content.slice(units[0].start, units[0].end)).toContain('Body.');
    expect(units[1].kind).toBe('code');
    expect(units[2].headingPath).toEqual(['Parent', 'Child']);
  });

  it('carries table headers in embedding context without duplicating the stored body', async () => {
    const content = '| Name | Value |\n| --- | --- |\n' + '| Example | 99 |\n'.repeat(12);
    const { chunks } = await chunkWithBudget(content, undefined, { maxSize: 80 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.embeddingText.includes('| Name | Value |'))).toBe(true);
    expect(chunks.map((c) => c.content).join('')).toBe(content);
  });

  it('counts complete rendered inputs with the injected measure', async () => {
    const measure = { unit: 'test-bytes', count: (s: string) => Buffer.byteLength(s) };
    const content = '# 条件\n\n' + '中文😀。'.repeat(40);
    const result = await chunkWithBudget(content, '文档', { measure, maxSize: 100 });
    expect(result.budgetUnit).toBe('test-bytes');
    expect(result.chunks.every((c) => Buffer.byteLength(c.embeddingText) <= 100)).toBe(true);
    expect(result.chunks.map((c) => c.content).join('')).toBe(content);
  });

  it('fails explicitly when context alone makes any source character impossible', async () => {
    await expect(chunkWithBudget('正文', 'x'.repeat(100), { maxSize: 30 })).rejects.toThrow('exceed the budget');
  });

  it('uses bounded overlapping windows and checks the complete window size', async () => {
    const content = ['第一段。'.repeat(6), '第二段。'.repeat(6), '第三段。'.repeat(6), '第四段。'.repeat(6)].join('\n\n');
    const config = configure({ maxSize: 120, windowSize: 90 });
    const units = buildUnits(content, config, '标题');
    const windows = units.slice(0, -1).map((_, i) => makeWindow(content, units, i, config, '标题'));
    expect(windows).toHaveLength(3);
    windows.forEach((window) => {
      expect(renderWindow(window).length).toBeLessThanOrEqual(90);
      expect(window.left.length).toBeGreaterThan(0);
      expect(window.right.length).toBeGreaterThan(0);
      const position = units[window.boundary].end;
      expect(content.slice(0, position).endsWith(window.left)).toBe(true);
      expect(content.slice(position).startsWith(window.right)).toBe(true);
    });
    const score = vi.fn(async (batch: Parameters<BoundaryScorer['score']>[0]) => [...batch].reverse().map((w) => ({
      boundary: w.boundary, dependency: 0, separation: 1, confidence: w.boundary === 1 ? .2 : 1,
    })));
    const plan = await chunkWithBudget(content, '标题', { maxSize: 120, windowSize: 90, batchSize: 2 }, { score });
    expect(score.mock.calls.map(([batch]) => batch.length)).toEqual([2, 1]);
    expect(plan.boundaries.map((b) => b.source)).toEqual(['scorer', 'structure', 'scorer']);
  });

  it('rejects missing, invalid or duplicate scores and propagates provider failure', async () => {
    const content = 'A\n\nB\n\nC';
    await expect(chunkWithBudget(content, undefined, {}, { score: async () => [] })).rejects.toThrow('Incomplete');
    await expect(chunkWithBudget(content, undefined, {}, { score: async (ws) => ws.map((w) => ({ boundary: w.boundary, dependency: NaN, separation: 0, confidence: 1 })) })).rejects.toThrow('Invalid');
    await expect(chunkWithBudget(content, undefined, {}, { score: async (ws) => ws.map(() => ({ boundary: 0, dependency: 0, separation: 0, confidence: 1 })) })).rejects.toThrow('duplicate');
    await expect(chunkWithBudget(content, undefined, {}, { score: async () => { throw new Error('scorer offline'); } })).rejects.toThrow('scorer offline');
  });

  it('keeps whitespace-only inputs empty and validates configuration', async () => {
    expect((await chunkWithBudget(' \n\t')).chunks).toEqual([]);
    await expect(chunkWithBudget('x', undefined, { maxSize: 0 })).rejects.toThrow('Invalid');
    await expect(chunkWithBudget('x', undefined, { targetMin: 800, targetMax: 200 })).rejects.toThrow('Invalid');
  });

  it('matches exhaustive enumeration of all partitions on small inputs', () => {
    // Independent exhaustive oracle exercises both internal keep and end cut costs.
    for (let seed = 1; seed <= 30; seed++) {
      const n = 6;
      const content = 'x'.repeat(n * 5);
      const units: Unit[] = Array.from({ length: n }, (_, i) => ({ start: i * 5, end: (i + 1) * 5, block: i, kind: 'paragraph', headingPath: [], continuation: '' }));
      const boundaries: BoundaryDecision[] = units.slice(1).map((_, i) => ({ boundary: i, dependency: ((seed * (i + 3)) % 11) / 10,
        separation: ((seed + i * 3) % 7) / 6, confidence: 1, source: 'scorer' }));
      const config = configure({ maxSize: 16, targetMin: 7, targetMax: 12, maxUnitsPerChunk: 3 });
      let optimum = Infinity;
      for (let mask = 0; mask < 1 << (n - 1); mask++) {
        const ends = [0, ...Array.from({ length: n - 1 }, (_, i) => i + 1).filter((i) => mask & (1 << (i - 1))), n];
        let cost = 0;
        for (let k = 1; k < ends.length; k++) {
          const from = ends[k - 1]; const to = ends[k]; const size = (to - from) * 5;
          if (size > config.maxSize || to - from > config.maxUnitsPerChunk) { cost = Infinity; break; }
          const deviation = size < 7 ? (7 - size) / 7 : size > 12 ? (size - 12) / 4 : 0;
          cost += .15 + .5 * deviation ** 2;
          for (let b = from; b < to - 1; b++) cost += boundaries[b].separation;
          if (to < n) cost += 2 * boundaries[to - 1].dependency;
        }
        optimum = Math.min(optimum, cost);
      }
      expect(partition(content, units, boundaries, config).cost).toBeCloseTo(optimum, 10);
    }
  });
});
