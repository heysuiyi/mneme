import { buildUnits } from './units.js';
import { scoreBoundaries } from './boundaries.js';
import { partition } from './partition.js';
import { configure, type BoundaryScorer, type BudgetOptions } from './types.js';

/** Version 3 uses contiguous, non-overlapping source spans, unlike v1/v2. */
export const BUDGET_CHUNKING_VERSION = 3;
export async function chunkWithBudget(content: string, title?: string, options: BudgetOptions = {}, scorer?: BoundaryScorer) {
  const config = configure(options);
  const units = buildUnits(content, config, title);
  const boundaries = await scoreBoundaries(content, units, config, scorer, title);
  return { ...partition(content, units, boundaries, config, title), units, boundaries, budgetUnit: config.measure.unit };
}
