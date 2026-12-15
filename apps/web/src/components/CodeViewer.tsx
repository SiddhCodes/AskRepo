import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileCode2, Loader2, X } from 'lucide-react';
import type { ThemedToken } from 'shiki';
import { fetchRepoFile, type ReconstructedFileResponse } from '../lib/api';
import { tokenizeCodeLines } from '../lib/shiki';
import { useTheme } from '../lib/theme';

export interface LineRange {
  startLine: number;
  endLine: number;
}

interface CodeViewerProps {
  repoId: string;
  filePath: string;
  highlightRange: LineRange | null;
  onClose: () => void;
}

export function CodeViewer({
  repoId,
  filePath,
  highlightRange,
  onClose,
}: CodeViewerProps) {
  const { theme } = useTheme();
  const [fileData, setFileData] = useState<ReconstructedFileResponse | null>(
    null,
  );
  const [tokens, setTokens] = useState<ThemedToken[][]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    fetchRepoFile(repoId, filePath)
      .then((data) => {
        if (cancelled) return;
        setFileData(data);
      })
      .catch((err) => {
        if (cancelled) return;
        setFileData(null);
        setError(
          err instanceof Error ? err.message : 'Unable to load file contents.',
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repoId, filePath]);

  useEffect(() => {
    if (!fileData) return;
    let cancelled = false;

    tokenizeCodeLines(fileData.content, fileData.language, theme)
      .then((tokenized) => {
        if (cancelled) return;
        setTokens(tokenized);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setTokens([]);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fileData, theme]);

  useEffect(() => {
    if (loading || !highlightRange || !scrollContainerRef.current) {
      return;
    }

    const targetRow = scrollContainerRef.current.querySelector<HTMLElement>(
      `[data-line="${highlightRange.startLine}"]`,
    );
    if (targetRow) {
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [loading, filePath, highlightRange, tokens]);

  const handleCopy = async () => {
    if (!fileData) return;
    try {
      await navigator.clipboard.writeText(fileData.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard write errors
    }
  };

  return (
    <section className="flex h-full min-w-0 flex-1 flex-col bg-[var(--bg-100)]">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--gray-200)] bg-[var(--bg-200)] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <FileCode2 className="h-4 w-4 shrink-0 text-[var(--blue-500)]" />
          <span
            title={filePath}
            className="truncate font-mono text-xs font-medium text-[var(--gray-1000)]"
          >
            {filePath}
          </span>
          {fileData && (
            <span className="hidden rounded bg-[var(--gray-100)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--gray-900)] sm:inline">
              {fileData.language} · {fileData.totalLines}L
            </span>
          )}
          {highlightRange && (
            <span className="rounded bg-blue-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--blue-500)]">
              L{highlightRange.startLine}
              {highlightRange.endLine > highlightRange.startLine
                ? `–L${highlightRange.endLine}`
                : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {fileData && (
            <button
              type="button"
              onClick={() => void handleCopy()}
              title="Copy file contents"
              className="inline-flex cursor-pointer items-center gap-1 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-2 py-1 text-[11px] font-medium text-[var(--gray-1000)] transition hover:bg-[var(--gray-100)]"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-emerald-500" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  Copy
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Close code viewer"
            className="cursor-pointer rounded-md p-1 text-[var(--gray-900)] transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div ref={scrollContainerRef} className="flex-1 overflow-auto font-mono text-xs">
        {loading && (
          <div className="flex h-full items-center justify-center gap-2 text-[var(--gray-900)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading {filePath}...</span>
          </div>
        )}

        {!loading && error && (
          <div className="m-4 rounded-[8px] border border-rose-300 bg-rose-50 p-4 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200">
            {error}
          </div>
        )}

        {!loading && !error && fileData && (
          <table className="w-full border-collapse">
            <tbody>
              {fileData.lines.map((line, idx) => {
                const isHighlighted =
                  highlightRange !== null &&
                  line.lineNumber >= highlightRange.startLine &&
                  line.lineNumber <= highlightRange.endLine;
                const lineTokens = tokens[idx];

                return (
                  <tr
                    key={line.lineNumber}
                    data-line={line.lineNumber}
                    className={
                      isHighlighted
                        ? 'bg-blue-500/10 dark:bg-blue-500/15'
                        : 'hover:bg-[var(--bg-200)]'
                    }
                  >
                    <td
                      className={`tabular-nums w-12 select-none border-r px-3 py-0.5 text-right align-top text-[11px] ${
                        isHighlighted
                          ? 'border-[var(--blue-500)] font-semibold text-[var(--blue-500)]'
                          : 'border-[var(--gray-200)] text-[var(--gray-700)]'
                      }`}
                    >
                      {line.lineNumber}
                    </td>
                    <td className="px-4 py-0.5 whitespace-pre">
                      {lineTokens && lineTokens.length > 0 ? (
                        lineTokens.map((token, tokenIdx) => (
                          <span
                            key={tokenIdx}
                            style={
                              token.color ? { color: token.color } : undefined
                            }
                          >
                            {token.content}
                          </span>
                        ))
                      ) : (
                        <span className="text-[var(--gray-1000)]">
                          {line.text || ' '}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
