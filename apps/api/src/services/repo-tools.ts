import type { FileTreeEntry } from '@askrepo/shared';
import { CodeChunkModel, mongoose } from '@askrepo/shared/db';

export const DEFAULT_MAX_READ_FILE_LINES = 250;
const MAX_LIST_FILES_RESULTS = 300;

export interface ReconstructedFile {
  filePath: string;
  language: string;
  totalLines: number;
  content: string;
  lines: Array<{ lineNumber: number; text: string }>;
}

interface ChunkLineRow {
  language: string;
  startLine: number;
  endLine: number;
  content: string;
}

export async function reconstructFileFromChunks(
  repoId: string,
  filePath: string,
): Promise<ReconstructedFile | null> {
  const repoObjectId = new mongoose.Types.ObjectId(repoId);
  const chunks = await CodeChunkModel.find(
    { repoId: repoObjectId, filePath },
    { language: 1, startLine: 1, endLine: 1, content: 1 },
  )
    .sort({ startLine: 1, endLine: 1 })
    .lean<ChunkLineRow[]>();

  if (chunks.length === 0) {
    return null;
  }

  const lineMap = new Map<number, string>();
  let maxLine = 0;

  for (const chunk of chunks) {
    const chunkLines = chunk.content.split(/\r?\n/);
    for (let i = 0; i < chunkLines.length; i++) {
      const lineNum = chunk.startLine + i;
      if (!lineMap.has(lineNum)) {
        lineMap.set(lineNum, chunkLines[i] ?? '');
      }
      if (lineNum > maxLine) {
        maxLine = lineNum;
      }
    }
    if (chunk.endLine > maxLine) {
      maxLine = chunk.endLine;
    }
  }

  const lines: Array<{ lineNumber: number; text: string }> = [];
  for (let lineNumber = 1; lineNumber <= maxLine; lineNumber++) {
    lines.push({
      lineNumber,
      text: lineMap.get(lineNumber) ?? '',
    });
  }

  return {
    filePath,
    language: chunks[0]?.language ?? 'text',
    totalLines: maxLine,
    content: lines.map((l) => l.text).join('\n'),
    lines,
  };
}

export async function executeReadFileTool(
  repoId: string,
  fileTree: readonly FileTreeEntry[],
  rawArgs: Record<string, unknown>,
  maxLines = DEFAULT_MAX_READ_FILE_LINES,
): Promise<Record<string, unknown>> {
  const rawFilePath = rawArgs['filePath'];
  if (typeof rawFilePath !== 'string' || rawFilePath.trim().length === 0) {
    return { error: 'filePath must be a non-empty string' };
  }

  const normalizedPath = rawFilePath.trim().replace(/^\/+/, '');
  const reconstructed = await reconstructFileFromChunks(repoId, normalizedPath);

  if (!reconstructed) {
    const baseName = normalizedPath.split('/').pop() ?? normalizedPath;
    const suggestions = fileTree
      .filter((entry) => entry.path.endsWith(baseName))
      .slice(0, 5)
      .map((entry) => entry.path);

    return {
      error: `File "${normalizedPath}" was not found in indexed repository chunks.`,
      ...(suggestions.length > 0 ? { similarFiles: suggestions } : {}),
    };
  }

  const rawStart = rawArgs['startLine'];
  const rawEnd = rawArgs['endLine'];
  const requestedStart =
    typeof rawStart === 'number' && Number.isFinite(rawStart)
      ? Math.max(1, Math.floor(rawStart))
      : 1;

  if (requestedStart > reconstructed.totalLines) {
    return {
      filePath: normalizedPath,
      language: reconstructed.language,
      totalLines: reconstructed.totalLines,
      error: `startLine (${requestedStart}) exceeds file length (${reconstructed.totalLines} lines).`,
    };
  }

  const requestedEnd =
    typeof rawEnd === 'number' && Number.isFinite(rawEnd)
      ? Math.min(reconstructed.totalLines, Math.max(requestedStart, Math.floor(rawEnd)))
      : reconstructed.totalLines;

  const effectiveEnd = Math.min(
    requestedEnd,
    requestedStart + maxLines - 1,
  );
  const truncated = requestedEnd > effectiveEnd;

  const maxLineNumWidth = String(effectiveEnd).length;
  const slicedLines = reconstructed.lines
    .slice(requestedStart - 1, effectiveEnd)
    .map((l) => `${String(l.lineNumber).padStart(maxLineNumWidth, ' ')} | ${l.text}`)
    .join('\n');

  return {
    filePath: normalizedPath,
    language: reconstructed.language,
    startLine: requestedStart,
    endLine: effectiveEnd,
    totalLines: reconstructed.totalLines,
    truncated,
    content: slicedLines,
  };
}

export function executeListFilesTool(
  fileTree: readonly FileTreeEntry[],
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  const rawDir = rawArgs['directory'];
  const normalizedDir =
    typeof rawDir === 'string'
      ? rawDir.trim().replace(/^\.\/?/, '').replace(/^\/+|\/+$/g, '')
      : '';

  const matching = normalizedDir
    ? fileTree.filter(
        (entry) =>
          entry.path === normalizedDir ||
          entry.path.startsWith(`${normalizedDir}/`),
      )
    : fileTree;

  const limited = matching.slice(0, MAX_LIST_FILES_RESULTS);

  return {
    directory: normalizedDir || '/',
    totalMatching: matching.length,
    truncated: matching.length > MAX_LIST_FILES_RESULTS,
    files: limited.map((entry) => ({
      path: entry.path,
      language: entry.language,
      size: entry.size,
    })),
  };
}
