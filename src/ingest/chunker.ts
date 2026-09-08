export interface TextChunk { index: number; content: string; }

const DEFAULT_SIZE = 1000;
const DEFAULT_OVERLAP = 120;

/** Splits first on Markdown headings, then paragraphs, with a safe character fallback. */
export function chunkText(text: string, size = DEFAULT_SIZE, overlap = DEFAULT_OVERLAP): TextChunk[] {
  const sections = text.split(/(?=^#{1,6}\s+)/m).flatMap((section) => section.split(/\n\s*\n/));
  const chunks: string[] = [];
  let current = '';
  const flush = () => { if (current.trim()) chunks.push(current.trim()); current = ''; };
  for (const section of sections) {
    const part = section.trim();
    if (!part) continue;
    if (part.length > size) {
      let start = 0;
      if (current) {
        const capacity = size - current.length - 2;
        if (capacity > 0) {
          current = `${current}\n\n${part.slice(0, capacity)}`;
          start = Math.max(0, capacity - overlap);
        }
        flush();
      }
      for (; start < part.length && (start === 0 || part.length - start > overlap); start += size - overlap) {
        chunks.push(part.slice(start, start + size).trim());
      }
    } else if (!current || current.length + part.length + 2 <= size) {
      current = current ? `${current}\n\n${part}` : part;
    } else {
      const availableOverlap = Math.max(0, Math.min(overlap, size - part.length - 2));
      const tail = current.slice(Math.max(0, current.length - availableOverlap));
      flush();
      current = tail ? `${tail}\n\n${part}` : part;
    }
  }
  flush();
  return chunks.map((content, index) => ({ index, content }));
}
