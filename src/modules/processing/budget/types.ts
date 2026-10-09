/** Counts the actual rendered input. Inject a model tokenizer for token budgets. */
export interface TextMeasure { unit: string; count(text: string): number; }
export const characters: TextMeasure = { unit: 'utf16-characters', count: (text) => text.length };

export interface Unit {
  start: number;
  end: number;
  block: number;
  kind: 'paragraph' | 'list' | 'table' | 'code' | 'heading';
  headingPath: string[];
  /** Original table header / opening fence, used only as embedding context. */
  continuation: string;
}
export interface BoundaryWindow {
  boundary: number; // boundary after units[boundary]
  title?: string;
  headingPath: string[];
  left: string;
  right: string;
}
export interface BoundarySignal {
  boundary: number;
  dependency: number;
  separation: number;
  confidence: number;
}
export interface BoundaryScorer {
  score(windows: readonly BoundaryWindow[]): Promise<readonly BoundarySignal[]>;
}
export interface BoundaryDecision extends BoundarySignal { source: 'structure' | 'scorer'; }
export interface BudgetOptions {
  measure?: TextMeasure;
  maxSize?: number;
  targetMin?: number;
  targetMax?: number;
  windowSize?: number;
  windowUnits?: number;
  maxUnitsPerChunk?: number;
  batchSize?: number;
  minConfidence?: number;
  cutWeight?: number;
  keepWeight?: number;
  lengthWeight?: number;
  chunkCost?: number;
}
export interface BudgetConfig {
  measure: TextMeasure;
  maxSize: number;
  targetMin: number;
  targetMax: number;
  windowSize: number;
  windowUnits: number;
  maxUnitsPerChunk: number;
  batchSize: number;
  minConfidence: number;
  cutWeight: number;
  keepWeight: number;
  lengthWeight: number;
  chunkCost: number;
}
export function configure(options: BudgetOptions = {}): BudgetConfig {
  const maxSize = options.maxSize ?? 1000;
  const config: BudgetConfig = {
    measure: options.measure ?? characters, maxSize,
    targetMin: options.targetMin ?? maxSize * .4,
    targetMax: options.targetMax ?? maxSize * .8,
    windowSize: options.windowSize ?? maxSize * 2,
    windowUnits: options.windowUnits ?? 3,
    maxUnitsPerChunk: options.maxUnitsPerChunk ?? 64,
    batchSize: options.batchSize ?? 32,
    minConfidence: options.minConfidence ?? .6,
    cutWeight: options.cutWeight ?? 2,
    keepWeight: options.keepWeight ?? 1,
    lengthWeight: options.lengthWeight ?? .5,
    chunkCost: options.chunkCost ?? .15,
  };
  for (const key of ['maxSize', 'windowSize', 'windowUnits', 'maxUnitsPerChunk', 'batchSize'] as const) {
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw new Error(`Invalid chunk budget: ${key}`);
  }
  for (const key of ['targetMin', 'targetMax', 'minConfidence', 'cutWeight', 'keepWeight', 'lengthWeight', 'chunkCost'] as const) {
    if (!Number.isFinite(config[key]) || config[key] < 0) throw new Error(`Invalid chunk budget: ${key}`);
  }
  if (config.targetMin > config.targetMax || config.targetMax > maxSize || config.minConfidence > 1) throw new Error('Invalid chunk target range');
  return config;
}
export function measured(text: string, measure: TextMeasure): number {
  const size = measure.count(text);
  if (!Number.isFinite(size) || size < 0) throw new Error('Invalid text measurement');
  return size;
}
export function embeddingText(content: string, unit: Unit, title?: string): string {
  const context = [title, ...unit.headingPath, unit.continuation].filter(Boolean).join('\n');
  return context ? `${context}\n\n${content}` : content;
}
