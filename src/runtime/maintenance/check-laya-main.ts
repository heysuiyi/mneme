import { config } from '../config.js';
import { LayaBoundaryScorer } from '../../modules/processing/budget/laya-scorer.js';
import { chunkWithBudget } from '../../modules/processing/budget/chunker.js';
import type { BoundarySignal } from '../../modules/processing/budget/types.js';

// Synthetic content only; this command never opens PG/ES or calls Embedding.
const samples = [
  { name: 'english-condition', title: 'Performance and backups', content:
    'The benchmark found that implementation A was thirty percent faster than B.\n\n' +
    'However, this advantage holds only when all input data fits in memory. With disk access, A becomes slower.\n\n' +
    '# Backups\nBackups must be stored off-site and checked every week.' },
  { name: 'chinese-condition', title: '性能与备份', content:
    '测试发现，A 方案比 B 方案快约百分之三十。\n\n' +
    '但这个结论只适用于全部数据驻留内存的情况。一旦需要读取磁盘，A 方案反而更慢。\n\n' +
    '# 备份管理\n备份必须存放在异地，并且每周检查一次。' },
];

async function main() {
  const scorer = new LayaBoundaryScorer(config.laya);
  for (const sample of samples) {
    const signals: BoundarySignal[] = [];
    const started = performance.now();
    const plan = await chunkWithBudget(sample.content, sample.title, {}, {
      score: async (windows) => { const values = await scorer.score(windows); signals.push(...values); return values; },
    });
    if (plan.chunks.map((c) => c.content).join('') !== sample.content) throw new Error('Source coverage failed');
    console.log(JSON.stringify({ sample: sample.name, durationMs: Math.round(performance.now() - started),
      boundaryCount: signals.length, scorerUsed: plan.boundaries.filter((b) => b.source === 'scorer').length,
      signals, selected: plan.boundaries.map((b) => ({ boundary: b.boundary, source: b.source })),
      chunks: plan.chunks.map((c) => ({ start: c.start, end: c.end, size: c.size })), coverage: 'exact',
    }));
  }
}
main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Laya check failed'); process.exitCode = 1; });
