import { measured, type BoundaryDecision, type BoundaryScorer, type BoundarySignal, type BoundaryWindow, type BudgetConfig, type Unit } from './types.js';

/** Adapters should score this exact input and budget their own prompt overhead separately. */
export function renderWindow(window: BoundaryWindow): string {
  return [window.title ?? '', window.headingPath.join(' > '), '<LEFT>', window.left, '<BOUNDARY>', window.right, '<RIGHT>'].join('\n');
}

export function makeWindow(content: string, units: Unit[], boundary: number, config: BudgetConfig, title?: string): BoundaryWindow {
  const position = units[boundary].end;
  const left = Array.from(content.slice(units[Math.max(0, boundary - config.windowUnits + 1)].start, position));
  const right = Array.from(content.slice(position, units[Math.min(units.length - 1, boundary + config.windowUnits)].end));
  const base = { boundary, title, headingPath: units[boundary].headingPath };
  const windowAt = (length: number): BoundaryWindow => ({ ...base,
    left: left.slice(Math.max(0, left.length - length)).join(''), right: right.slice(0, length).join('') });
  let low = 1; let high = Math.max(left.length, right.length); let best: BoundaryWindow | undefined;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2); const window = windowAt(mid);
    if (measured(renderWindow(window), config.measure) <= config.windowSize) { best = window; low = mid + 1; } else high = mid - 1;
  }
  if (!best) throw new Error('Boundary window budget cannot contain context and both sides');
  return best;
}

export function structuralSignal(content: string, units: Unit[], boundary: number): BoundaryDecision {
  const left = units[boundary]; const right = units[boundary + 1];
  const next = content.slice(right.start, right.end).trimStart();
  const continuation = /^(?:但|不过|然而|因此|所以|其中|上述|这(?:个|种|些)|however\b|but\b|therefore\b|this\b|these\b)/i.test(next);
  const newHeading = /^#{1,6}\s/.test(next);
  return { boundary, dependency: continuation ? .9 : left.block === right.block ? .7 : newHeading ? .05 : .25,
    separation: continuation ? 0 : newHeading ? .9 : .05, confidence: 1, source: 'structure' };
}

export async function scoreBoundaries(content: string, units: Unit[], config: BudgetConfig, scorer?: BoundaryScorer, title?: string): Promise<BoundaryDecision[]> {
  const decisions = units.slice(0, -1).map((_, i) => structuralSignal(content, units, i));
  if (!scorer) return decisions;
  for (let start = 0; start < decisions.length; start += config.batchSize) {
    const windows = decisions.slice(start, start + config.batchSize).map((d) => makeWindow(content, units, d.boundary, config, title));
    const signals = await scorer.score(windows);
    if (signals.length !== windows.length) throw new Error('Incomplete boundary scores');
    const expected = new Set(windows.map((w) => w.boundary));
    for (const signal of signals) {
      validate(signal);
      if (!expected.delete(signal.boundary)) throw new Error('Unexpected or duplicate boundary score');
      if (signal.confidence >= config.minConfidence) decisions[signal.boundary] = { ...signal, source: 'scorer' };
    }
  }
  return decisions;
}

export function validate(signal: BoundarySignal): void {
  if (!Number.isSafeInteger(signal.boundary) || signal.boundary < 0 ||
      [signal.dependency, signal.separation, signal.confidence].some((v) => !Number.isFinite(v) || v < 0 || v > 1)) throw new Error('Invalid boundary score');
}
