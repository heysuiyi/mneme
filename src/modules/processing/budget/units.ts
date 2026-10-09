import { embeddingText, measured, type BudgetConfig, type Unit } from './types.js';

const heading = /^ {0,3}(#{1,6})[\t ]+(.+?)(?:[\t ]+#+)?\s*$/;
const fence = /^ {0,3}(`{3,}|~{3,})/;
const list = /^\s*(?:[-+*]|\d+[.)])[\t ]+/;
const tableRule = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

/** Lossless UTF-16 source spans; whitespace is owned by the preceding block. */
export function buildUnits(content: string, config: BudgetConfig, title?: string): Unit[] {
  if (!content.trim()) return [];
  const lines = [...content.matchAll(/[^\n]*(?:\n|$)/g)].filter((match) => match[0].length)
    .map((match) => ({ start: match.index!, text: match[0].replace(/\r?\n$/, '') }));
  const blocks: Array<Unit & { context: string }> = [];
  const path: string[] = [];
  let pendingStart: number | undefined;
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.text.trim()) { i++; continue; }
    const match = heading.exec(line.text);
    if (match) {
      pendingStart ??= line.start;
      path.length = Number(match[1].length) - 1;
      path[match[1].length - 1] = match[2].trim();
      i++;
      if (i < lines.length) continue;
    }
    const start = pendingStart ?? line.start;
    pendingStart = undefined;
    let kind: Unit['kind'] = match ? 'heading' : 'paragraph';
    let context = '';
    if (!match) {
      const opening = fence.exec(line.text);
      if (opening) {
        kind = 'code'; context = line.text;
        i++;
        while (i < lines.length) {
          const closing = lines[i++].text.trim();
          if (new RegExp(`^${opening[1][0]}{${opening[1].length},}\\s*$`).test(closing)) break;
        }
      } else if (line.text.includes('|') && tableRule.test(lines[i + 1]?.text ?? '')) {
        kind = 'table'; context = `${line.text}\n${lines[i + 1].text}`;
        i += 2;
        while (i < lines.length && lines[i].text.includes('|') && lines[i].text.trim()) i++;
      } else {
        if (list.test(line.text)) kind = 'list';
        i++;
        while (i < lines.length && lines[i].text.trim() && !heading.test(lines[i].text) && !fence.test(lines[i].text)) {
          if (lines[i].text.includes('|') && tableRule.test(lines[i + 1]?.text ?? '')) break;
          if (kind === 'paragraph' && list.test(lines[i].text)) break;
          i++;
        }
      }
    }
    blocks.push({ start, end: content.length, kind, block: blocks.length, headingPath: path.filter(Boolean), continuation: '', context });
  }
  // Heading-only tail followed by blank lines also belongs to the source.
  if (pendingStart !== undefined) blocks.push({ start: pendingStart, end: content.length, kind: 'heading', block: blocks.length, headingPath: path.filter(Boolean), continuation: '', context: '' });
  blocks[0].start = 0;
  blocks.forEach((block, i) => { block.end = blocks[i + 1]?.start ?? content.length; });
  return blocks.flatMap((block) => splitBlock(content, block, config, title));
}

function splitBlock(content: string, block: Unit & { context: string }, config: BudgetConfig, title?: string): Unit[] {
  const fits = (unit: Unit) => measured(embeddingText(content.slice(unit.start, unit.end), unit, title), config.measure) <= config.maxSize;
  if (fits(block)) return [block];
  const body = content.slice(block.start, block.end);
  const ends = block.kind === 'paragraph'
    ? [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(body)].map((s) => block.start + s.index + s.segment.length)
    : [...body.matchAll(/[^\n]*(?:\n|$)/g)].filter((m) => m[0].length).map((m) => block.start + m.index! + m[0].length);
  const units: Unit[] = [];
  let start = block.start;
  for (const end of ends) {
    let offsets: number[] | undefined;
    let offsetIndex = 0;
    while (start < end) {
      const unit: Unit = { ...block, start, end, continuation: start > block.start ? block.context : '' };
      if (fits(unit)) { units.push(unit); start = end; continue; }
      // Long indivisible sentences/rows: choose a fitting code-point prefix. The
      // final measurement is authoritative; binary search need not find the
      // largest prefix for a tokenizer with non-monotone prefix counts.
      if (!offsets) {
        offsets = [start];
        for (const char of content.slice(start, end)) offsets.push(offsets.at(-1)! + char.length);
      }
      let low = offsetIndex + 1; let high = offsets.length - 1; let best = offsetIndex;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (fits({ ...unit, end: offsets[mid] })) { best = mid; low = mid + 1; } else high = mid - 1;
      }
      if (best === offsetIndex) throw new Error('Chunk context and one source character exceed the budget');
      unit.end = offsets[best];
      units.push(unit); start = unit.end; offsetIndex = best;
    }
  }
  return units;
}
