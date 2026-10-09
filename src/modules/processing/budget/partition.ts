import { embeddingText, measured, type BoundaryDecision, type BudgetConfig, type Unit } from './types.js';

export interface BudgetChunk {
  index: number;
  start: number;
  end: number;
  content: string;
  headingPath: string[];
  embeddingText: string;
  size: number;
  /** True when the chosen boundary is inside an oversized original block. */
  splitBlock: boolean;
}

/** Minimum cost over all contiguous partitions within the size and unit caps. */
export function partition(content: string, units: Unit[], boundaries: BoundaryDecision[], config: BudgetConfig, title?: string): { chunks: BudgetChunk[]; cost: number } {
  const n = units.length;
  if (boundaries.length !== Math.max(0, n - 1)) throw new Error('Boundary count does not match units');
  const keep = [0];
  boundaries.forEach((b) => keep.push(keep.at(-1)! + b.separation * config.keepWeight));
  const dp = Array<number>(n + 1).fill(Infinity); dp[0] = 0;
  const previous = Array<number>(n + 1).fill(-1);
  for (let end = 1; end <= n; end++) {
    for (let start = Math.max(0, end - config.maxUnitsPerChunk); start < end; start++) {
      if (!Number.isFinite(dp[start])) continue;
      const text = embeddingText(content.slice(units[start].start, units[end - 1].end), units[start], title);
      const size = measured(text, config.measure);
      // Measure every candidate; token counts may change non-monotonically.
      if (size > config.maxSize) continue;
      const deviation = size < config.targetMin ? (config.targetMin - size) / Math.max(1, config.targetMin)
        : size > config.targetMax ? (size - config.targetMax) / Math.max(1, config.maxSize - config.targetMax) : 0;
      const cost = dp[start] + config.chunkCost + config.lengthWeight * deviation ** 2
        + keep[end - 1] - keep[start]
        + (end < n ? boundaries[end - 1].dependency * config.cutWeight : 0);
      if (cost < dp[end]) { dp[end] = cost; previous[end] = start; }
    }
  }
  if (!Number.isFinite(dp[n])) throw new Error('No feasible chunk partition');
  const ranges: Array<[number, number]> = [];
  for (let end = n; end > 0;) { const start = previous[end]; ranges.push([start, end]); end = start; }
  const chunks = ranges.reverse().map(([first, last], index): BudgetChunk => {
    const start = units[first].start; const end = units[last - 1].end;
    const body = content.slice(start, end); const text = embeddingText(body, units[first], title);
    return { index, start, end, content: body, headingPath: units[first].headingPath,
      embeddingText: text, size: measured(text, config.measure),
      splitBlock: last < n && units[last - 1].block === units[last].block };
  });
  return { chunks, cost: dp[n] };
}
