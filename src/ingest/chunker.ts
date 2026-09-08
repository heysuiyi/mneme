export const CURRENT_CHUNKING_VERSION = 2;
export interface TextChunk { index: number; content: string; headingPath: string[]; embeddingText: string; }

const DEFAULT_SIZE = 1000;
const DEFAULT_OVERLAP = 120;

/** Splits first on Markdown headings, then paragraphs, with a safe character fallback. */
export function chunkText(text: string, size = DEFAULT_SIZE, overlap = DEFAULT_OVERLAP, documentTitle?: string): TextChunk[] {
  const blocks = text.split(/\n\s*\n/).map((value) => value.trim()).filter(Boolean);
  const chunks: Array<{ content: string; headingPath: string[] }> = [];
  const headings: string[] = [];
  let pendingHeadings: string[] = [];
  let current: string[] = [];
  let currentPath: string[] = [];
  const flush = () => {
    if (!current.length) return;
    chunks.push({ content: current.join('\n\n').trim(), headingPath: [...currentPath] });
    current = [];
  };
  const addUnits = (units: string[], path: string[]) => {
    for (const unit of units) {
      if (!current.length) { currentPath = [...path]; current.push(unit); continue; }
      const next = `${current.join('\n\n')}\n\n${unit}`;
      if (next.length <= size) current.push(unit);
      else {
        const previous = current.at(-1)!;
        flush(); currentPath = [...path];
        const semanticOverlap = previous.length <= overlap ? previous : '';
        current = semanticOverlap && semanticOverlap !== unit && semanticOverlap.length + unit.length + 2 <= size ? [semanticOverlap, unit] : [unit];
      }
    }
  };
  for (const block of blocks) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(block);
    if (heading) {
      flush();
      const level = heading[1].length;
      headings.length = level - 1;
      headings[level - 1] = heading[2].trim();
      pendingHeadings.push(block);
      continue;
    }
    const path = headings.filter(Boolean);
    let prefix = pendingHeadings.join('\n\n');
    pendingHeadings = [];
    if (prefix.length + 2 >= size) { addUnits(splitSemanticUnits(prefix, size, overlap), path); prefix = ''; }
    const available = prefix ? Math.max(1, size - prefix.length - 2) : size;
    const units = splitSemanticUnits(block, size, overlap, available);
    if (prefix && units.length) units[0] = `${prefix}\n\n${units[0]}`;
    addUnits(units, path);
  }
  if (pendingHeadings.length) addUnits([pendingHeadings.join('\n\n')], headings.filter(Boolean));
  flush();
  return chunks.map(({ content, headingPath }, index) => {
    const context = [documentTitle, ...headingPath].filter(Boolean).join('\n');
    return { index, content, headingPath, embeddingText: context ? `${context}\n\n${content}` : content };
  });
}

function splitSemanticUnits(text: string, size: number, overlap: number, firstSize = size): string[] {
  if (text.length <= firstSize) return [text];
  const sentences = [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)]
    .map(({ segment }) => segment).filter((value) => value.trim());
  const units: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    const limit = units.length === 0 ? firstSize : size;
    if (sentence.trim().length > limit) {
      if (current) { units.push(current); current = ''; }
      let start = 0;
      while (start < sentence.length) {
        const limit = units.length === 0 ? firstSize : size;
        units.push(sentence.slice(start, start + limit).trim());
        const end = Math.min(sentence.length, start + limit);
        if (end === sentence.length) break;
        start = Math.max(start + 1, end - Math.min(overlap, limit - 1));
      }
    } else if (!current || current.length + sentence.length <= limit) current += sentence;
    else { units.push(current.trim()); current = sentence; }
  }
  if (current) units.push(current.trim());
  return units;
}
