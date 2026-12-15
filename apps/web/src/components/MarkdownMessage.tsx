import { useEffect, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, FileCode2 } from 'lucide-react';
import type { ThemedToken } from 'shiki';
import type { Citation } from '@askrepo/shared';
import { tokenizeCodeLines } from '../lib/shiki';
import { useTheme } from '../lib/theme';

const CITATION_LINK_PREFIX = '#cite:';
const CITATION_INLINE_REGEX = /\[([^\[\]\s:]+):L(\d+)(?:-L(\d+))?\]/g;
const SINGLE_CITATION_EXACT = /^\[([^\[\]\s:]+):L(\d+)(?:-L(\d+))?\]$/;

function transformCitationsToLinks(markdown: string): string {
  // Split on fenced code blocks and inline code so code samples remain untouched
  const segments = markdown.split(/(```[\s\S]*?```|`[^`\n]+`)/g);

  return segments
    .map((segment, index) => {
      if (index % 2 === 1) {
        return segment;
      }

      return segment.replace(
        CITATION_INLINE_REGEX,
        (_full, filePath: string, startStr: string, endStr?: string) => {
          const startLine = Number.parseInt(startStr, 10);
          const parsedEnd = endStr ? Number.parseInt(endStr, 10) : startLine;
          const endLine = parsedEnd >= startLine ? parsedEnd : startLine;
          const display =
            endLine > startLine
              ? `${filePath}:L${startLine}-L${endLine}`
              : `${filePath}:L${startLine}`;
          return `[${display}](${CITATION_LINK_PREFIX}${encodeURIComponent(filePath)}:${startLine}:${endLine})`;
        },
      );
    })
    .join('');
}

function parseCitationHref(href: string): Citation | null {
  if (!href.startsWith(CITATION_LINK_PREFIX)) {
    return null;
  }
  const rest = href.slice(CITATION_LINK_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    return null;
  }
  const [encodedPath, startStr, endStr] = parts;
  if (!encodedPath || !startStr || !endStr) {
    return null;
  }
  const startLine = Number.parseInt(startStr, 10);
  const endLine = Number.parseInt(endStr, 10);
  if (!Number.isFinite(startLine) || startLine < 1) {
    return null;
  }
  return {
    filePath: decodeURIComponent(encodedPath),
    startLine,
    endLine: Number.isFinite(endLine) && endLine >= startLine ? endLine : startLine,
  };
}

function CodeBlock({
  language,
  code,
}: {
  language: string;
  code: string;
}) {
  const { theme } = useTheme();
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    tokenizeCodeLines(code, language || 'text', theme)
      .then((result) => {
        if (!cancelled) setTokens(result);
      })
      .catch(() => {
        if (!cancelled) setTokens(null);
      });
    return () => {
      cancelled = true;
    };
  }, [code, language, theme]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard write errors
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-200)]">
      <div className="flex items-center justify-between border-b border-[var(--gray-200)] bg-[var(--bg-100)] px-3 py-1.5">
        <span className="font-mono text-[11px] font-medium text-[var(--gray-900)] uppercase">
          {language || 'code'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--gray-900)] transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)]"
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
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">
        <code>
          {tokens
            ? tokens.map((line, lineIdx) => (
                <div key={lineIdx}>
                  {line.length > 0 ? (
                    line.map((tok, tokIdx) => (
                      <span
                        key={tokIdx}
                        style={tok.color ? { color: tok.color } : undefined}
                      >
                        {tok.content}
                      </span>
                    ))
                  ) : (
                    ' '
                  )}
                </div>
              ))
            : code}
        </code>
      </pre>
    </div>
  );
}

function CitationBadge({
  citation,
  onSelectCitation,
}: {
  citation: Citation;
  onSelectCitation: (citation: Citation) => void;
}) {
  const fileName = citation.filePath.split('/').pop() ?? citation.filePath;
  const lineLabel =
    citation.endLine > citation.startLine
      ? `L${citation.startLine}-L${citation.endLine}`
      : `L${citation.startLine}`;

  return (
    <button
      type="button"
      onClick={() => onSelectCitation(citation)}
      title={`Open ${citation.filePath} (${lineLabel})`}
      className="mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-200)] px-1.5 py-0.5 align-baseline font-mono text-[11px] font-medium text-[var(--gray-1000)] transition hover:border-[var(--blue-500)] hover:text-[var(--blue-500)]"
    >
      <FileCode2 className="h-3 w-3 shrink-0 text-[var(--blue-500)]" />
      <span>
        {fileName}:{lineLabel}
      </span>
    </button>
  );
}

interface MarkdownMessageProps {
  content: string;
  onSelectCitation: (citation: Citation) => void;
}

export function MarkdownMessage({
  content,
  onSelectCitation,
}: MarkdownMessageProps) {
  const processedMarkdown = useMemo(
    () => transformCitationsToLinks(content),
    [content],
  );

  return (
    <div className="space-y-2.5 text-[14px] leading-relaxed text-[var(--gray-1000)]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc space-y-1 pl-5">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal space-y-1 pl-5">{children}</ol>
          ),
          h1: ({ children }) => (
            <h1 className="mt-3 text-base font-semibold text-[var(--gray-1000)]">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-3 text-[15px] font-semibold text-[var(--gray-1000)]">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-2 text-sm font-semibold text-[var(--gray-1000)]">
              {children}
            </h3>
          ),
          a: ({ href, children }) => {
            if (href) {
              const citation = parseCitationHref(href);
              if (citation) {
                return (
                  <CitationBadge
                    citation={citation}
                    onSelectCitation={onSelectCitation}
                  />
                );
              }
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--blue-500)] underline"
              >
                {children}
              </a>
            );
          },
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => {
            const rawText = extractText(children).replace(/\n$/, '');
            const langMatch = /language-([A-Za-z0-9_+-]+)/.exec(className ?? '');

            if (langMatch || rawText.includes('\n')) {
              return (
                <CodeBlock
                  language={langMatch?.[1] ?? 'text'}
                  code={rawText}
                />
              );
            }

            const inlineCitationMatch = SINGLE_CITATION_EXACT.exec(rawText.trim());
            if (inlineCitationMatch && inlineCitationMatch[1] && inlineCitationMatch[2]) {
              const startLine = Number.parseInt(inlineCitationMatch[2], 10);
              const parsedEnd = inlineCitationMatch[3]
                ? Number.parseInt(inlineCitationMatch[3], 10)
                : startLine;
              if (Number.isFinite(startLine) && startLine >= 1) {
                return (
                  <CitationBadge
                    citation={{
                      filePath: inlineCitationMatch[1],
                      startLine,
                      endLine: parsedEnd >= startLine ? parsedEnd : startLine,
                    }}
                    onSelectCitation={onSelectCitation}
                  />
                );
              }
            }

            return (
              <code className="rounded bg-[var(--gray-100)] px-1.5 py-0.5 font-mono text-[12px] text-[var(--gray-1000)]">
                {children}
              </code>
            );
          },
        }}
      >
        {processedMarkdown}
      </ReactMarkdown>
    </div>
  );
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('');
  }
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return extractText(props?.children);
  }
  return '';
}
