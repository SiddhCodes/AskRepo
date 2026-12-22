import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  Loader2,
  RotateCcw,
  Wifi,
  XCircle,
} from 'lucide-react';
import {
  RepoProgressEventSchema,
  type Repo,
  type RepoProgressEvent,
  type RepoStatus,
} from '@askrepo/shared';
import { fetchRepo, getRepoEventsUrl } from '../lib/api';

interface IngestionStepperProps {
  repoId: string;
  onReady: (repoId: string) => void;
  onReset: () => void;
}

const POLL_INTERVAL_MS = 3_000;
const RECONNECT_DELAY_MS = 3_000;

const STEPS: ReadonlyArray<{
  status: Exclude<RepoStatus, 'FAILED'>;
  label: string;
  description: string;
}> = [
  {
    status: 'QUEUED',
    label: 'Queued',
    description: 'Waiting for available worker',
  },
  {
    status: 'CLONING',
    label: 'Cloning Repo',
    description: 'Shallow-cloning repository branch',
  },
  {
    status: 'PARSING',
    label: 'Parsing AST',
    description: 'Extracting functions, classes & blocks',
  },
  {
    status: 'EMBEDDING',
    label: 'Generating Embeddings',
    description: 'Vectorizing chunks with Gemini',
  },
  {
    status: 'READY',
    label: 'Ready',
    description: 'Indexed in Pinecone Vector Search',
  },
];

function getStepOrder(status: RepoStatus): number {
  const index = STEPS.findIndex((s) => s.status === status);
  return index === -1 ? 0 : index;
}

function defaultSnapshotFromRepo(repo: Repo): RepoProgressEvent {
  const statusMap: Record<
    RepoStatus,
    { stageMessage: string; progressPercent: number }
  > = {
    QUEUED: { stageMessage: 'Queued for indexing...', progressPercent: 5 },
    CLONING: { stageMessage: 'Cloning repository...', progressPercent: 15 },
    PARSING: {
      stageMessage: 'Scanning repository files and parsing AST...',
      progressPercent: 35,
    },
    EMBEDDING: {
      stageMessage: 'Generating embeddings...',
      progressPercent: 65,
    },
    READY: {
      stageMessage: `Indexed ${repo.totalFiles} files into ${repo.totalChunks} code chunks`,
      progressPercent: 100,
    },
    FAILED: {
      stageMessage: 'Repository indexing failed',
      progressPercent: 0,
    },
  };

  const info = statusMap[repo.status];
  return {
    repoId: repo.id,
    status: repo.status,
    stageMessage: info.stageMessage,
    progressPercent: info.progressPercent,
    ...(repo.errorMessage ? { errorMessage: repo.errorMessage } : {}),
    totalFiles: repo.totalFiles,
    totalChunks: repo.totalChunks,
    timestamp: new Date().toISOString(),
  };
}

function formatIndexingErrorMessage(rawMessage?: string | null): string {
  if (!rawMessage || !rawMessage.trim()) {
    return 'An unexpected error occurred while indexing this repository.';
  }

  const trimmed = rawMessage.trim();
  const lower = trimmed.toLowerCase();

  if (
    trimmed.includes('429') ||
    trimmed.includes('RESOURCE_EXHAUSTED') ||
    trimmed.includes('embed_content_free_tier_tokens') ||
    lower.includes('quota exceeded') ||
    lower.includes('rate limit')
  ) {
    return 'Gemini API embedding quota exceeded. Please try again in a minute or use a smaller repository.';
  }

  const jsonStart = trimmed.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed: unknown = JSON.parse(trimmed.slice(jsonStart));
      if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        const inner =
          record['error'] && typeof record['error'] === 'object'
            ? (record['error'] as Record<string, unknown>)
            : record;

        const code = inner['code'];
        const status = inner['status'];
        const message =
          typeof inner['message'] === 'string' ? inner['message'].trim() : '';

        if (code === 429 || status === 'RESOURCE_EXHAUSTED') {
          return 'Gemini API embedding quota exceeded. Please try again in a minute or use a smaller repository.';
        }
        if (
          code === 401 ||
          code === 403 ||
          status === 'PERMISSION_DENIED' ||
          status === 'UNAUTHENTICATED' ||
          message.includes('API_KEY_INVALID')
        ) {
          return 'Gemini API authentication failed. Please check your GEMINI_API_KEY configuration.';
        }
        if (message.length > 0) {
          return message;
        }
      }
    } catch {
      // Fall back to raw text when not valid JSON
    }
  }

  return trimmed;
}

export function IngestionStepper({
  repoId,
  onReady,
  onReset,
}: IngestionStepperProps) {
  const [progress, setProgress] = useState<RepoProgressEvent>({
    repoId,
    status: 'QUEUED',
    stageMessage: 'Connecting to indexing stream...',
    progressPercent: 5,
    timestamp: new Date().toISOString(),
  });
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    let disposed = false;
    let terminal = false;
    let eventSource: EventSource | null = null;
    let pollTimer: number | null = null;
    let reconnectTimer: number | null = null;

    const clearPolling = (): void => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const clearReconnect = (): void => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const cleanupAll = (): void => {
      clearPolling();
      clearReconnect();
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
    };

    const handleTerminal = (nextEvent: RepoProgressEvent): void => {
      terminal = true;
      setReconnecting(false);
      setProgress(nextEvent);
      cleanupAll();
      if (nextEvent.status === 'READY') {
        onReady(repoId);
      }
    };

    const pollOnce = async (): Promise<void> => {
      if (disposed || terminal) return;
      try {
        const repo = await fetchRepo(repoId);
        if (disposed || terminal) return;

        const snapshot = defaultSnapshotFromRepo(repo);
        if (snapshot.status === 'READY' || snapshot.status === 'FAILED') {
          handleTerminal(snapshot);
          return;
        }

        setProgress((prev) => {
          if (
            prev.status === snapshot.status &&
            prev.progressPercent >= snapshot.progressPercent
          ) {
            return prev;
          }
          return snapshot;
        });
      } catch {
        // Keep polling on transient network errors
      }
    };

    const startFallbackPolling = (): void => {
      if (disposed || terminal) return;
      setReconnecting(true);

      if (pollTimer === null) {
        void pollOnce();
        pollTimer = window.setInterval(() => {
          void pollOnce();
        }, POLL_INTERVAL_MS);
      }

      if (reconnectTimer === null) {
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          connectEventSource();
        }, RECONNECT_DELAY_MS);
      }
    };

    const connectEventSource = (): void => {
      if (disposed || terminal) return;
      if (eventSource) {
        eventSource.close();
      }

      const source = new EventSource(getRepoEventsUrl(repoId), {
        withCredentials: true,
      });
      eventSource = source;

      source.onopen = () => {
        if (disposed || terminal) return;
        setReconnecting(false);
        clearPolling();
        clearReconnect();
      };

      source.onmessage = (messageEvent) => {
        if (disposed || terminal) return;
        try {
          const raw: unknown = JSON.parse(messageEvent.data);
          const parsed = RepoProgressEventSchema.safeParse(raw);
          if (!parsed.success) {
            return;
          }

          if (
            parsed.data.status === 'READY' ||
            parsed.data.status === 'FAILED'
          ) {
            handleTerminal(parsed.data);
            return;
          }

          setProgress(parsed.data);
        } catch {
          // Ignore malformed frame
        }
      };

      source.onerror = () => {
        source.close();
        if (eventSource === source) {
          eventSource = null;
        }
        if (!disposed && !terminal) {
          startFallbackPolling();
        }
      };
    };

    connectEventSource();

    return () => {
      disposed = true;
      cleanupAll();
    };
  }, [repoId, onReady]);

  const isFailed = progress.status === 'FAILED';
  const currentIdx = getStepOrder(progress.status);

  return (
    <div className="mt-5 rounded-lg border border-[var(--gray-200)] bg-[var(--bg-100)] p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <p className="text-xs font-semibold tracking-wider text-[var(--blue-500)] uppercase">
              Indexing Progress
            </p>
            {reconnecting && !isFailed && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--gray-200)] bg-[var(--gray-100)] px-2 py-0.5 text-[11px] font-medium text-[var(--gray-900)]">
                <Wifi className="h-3 w-3 animate-pulse text-[var(--blue-500)]" />
                Polling status...
              </span>
            )}
          </div>
          <p className="mt-1 text-sm font-medium text-[var(--gray-1000)]">
            {progress.stageMessage}
          </p>
        </div>
        <div className="tabular-nums flex items-center gap-2 font-mono text-xs text-[var(--gray-900)]">
          {progress.totalFiles !== undefined && progress.totalFiles > 0 && (
            <span className="rounded-md border border-[var(--gray-200)] bg-[var(--bg-200)] px-2 py-1">
              {progress.totalFiles} files
            </span>
          )}
          {progress.totalChunks !== undefined && progress.totalChunks > 0 && (
            <span className="rounded-md border border-[var(--gray-200)] bg-[var(--bg-200)] px-2 py-1">
              {progress.totalChunks} chunks
            </span>
          )}
          <span className="font-semibold text-[var(--gray-1000)]">
            {progress.progressPercent}%
          </span>
        </div>
      </div>

      <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-[var(--gray-100)]">
        <div
          className={`h-full transition-all duration-500 ${
            isFailed ? 'bg-rose-500' : 'bg-[var(--gray-1000)]'
          }`}
          style={{ width: `${Math.max(4, progress.progressPercent)}%` }}
        />
      </div>

      <ol className="mt-5 grid gap-2.5 sm:grid-cols-5">
        {STEPS.map((step, idx) => {
          const isCompleted =
            !isFailed && (currentIdx > idx || progress.status === 'READY');
          const isCurrent =
            !isFailed && currentIdx === idx && progress.status !== 'READY';

          return (
            <li
              key={step.status}
              className={`rounded-lg border p-3 transition ${
                isCurrent
                  ? 'border-[var(--gray-1000)] bg-[var(--bg-200)]'
                  : isCompleted
                    ? 'border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20'
                    : 'border-[var(--gray-200)] bg-[var(--bg-100)]'
              }`}
            >
              <div className="flex items-center gap-2">
                {isCompleted ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : isCurrent ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--blue-500)]" />
                ) : (
                  <Circle className="h-4 w-4 shrink-0 text-[var(--gray-600)]" />
                )}
                <span className="text-xs font-semibold text-[var(--gray-1000)]">
                  {step.label}
                </span>
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-[var(--gray-900)]">
                {step.description}
              </p>
            </li>
          );
        })}
      </ol>

      {isFailed && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200">
          <div className="flex items-start gap-2.5">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
            <div>
              <p className="font-medium">Repository indexing failed</p>
              <p className="mt-0.5 text-xs opacity-90">
                {formatIndexingErrorMessage(progress.errorMessage)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onReset}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100 dark:border-rose-500/40 dark:bg-rose-900/50 dark:text-rose-100 dark:hover:bg-rose-900"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Try Another Repo
          </button>
        </div>
      )}
    </div>
  );
}
