import type { Citation } from '@askrepo/shared';

export const CITATION_REGEX =
  /\[([^\[\]\s:]+):L(\d+)(?:-L(\d+))?\]/g;

export function parseCitations(markdownText: string): Citation[] {
  const citations: Citation[] = [];
  const seen = new Set<string>();

  CITATION_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = CITATION_REGEX.exec(markdownText);

  while (match !== null) {
    const rawPath = match[1];
    const rawStart = match[2];
    const rawEnd = match[3];

    if (rawPath && rawStart) {
      const startLine = Number.parseInt(rawStart, 10);
      const parsedEnd = rawEnd ? Number.parseInt(rawEnd, 10) : startLine;

      if (Number.isFinite(startLine) && startLine >= 1) {
        const endLine =
          Number.isFinite(parsedEnd) && parsedEnd >= startLine
            ? parsedEnd
            : startLine;

        const key = `${rawPath}:${startLine}:${endLine}`;
        if (!seen.has(key)) {
          seen.add(key);
          citations.push({
            filePath: rawPath,
            startLine,
            endLine,
          });
        }
      }
    }

    match = CITATION_REGEX.exec(markdownText);
  }

  return citations;
}
