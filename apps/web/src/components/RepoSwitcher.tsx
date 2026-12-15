import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Check,
  ChevronDown,
  GitBranch,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react';
import type { Repo, RepoSummary } from '@askrepo/shared';
import { deleteRepo, fetchRepos } from '../lib/api';

interface RepoSwitcherProps {
  currentRepo: Repo;
}

export function RepoSwitcher({ currentRepo }: RepoSwitcherProps) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);

  const loadReadyRepos = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const all = await fetchRepos();
      setRepos(all.filter((r) => r.status === 'READY'));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load repositories',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadReadyRepos();
  }, [open, loadReadyRepos]);

  useEffect(() => {
    if (!open) return;

    const handleClickOutside = (event: globalThis.MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  const handleSelectRepo = (repoId: string) => {
    setOpen(false);
    if (repoId !== currentRepo.id) {
      void navigate(`/repo/${repoId}`);
    }
  };

  const handleDeleteRepo = async (
    event: MouseEvent<HTMLButtonElement>,
    repoId: string,
  ) => {
    event.stopPropagation();
    if (deletingId) return;

    setDeletingId(repoId);
    setError(null);
    try {
      await deleteRepo(repoId);
      const remaining = repos.filter((r) => r.id !== repoId);
      setRepos(remaining);

      if (repoId === currentRepo.id) {
        setOpen(false);
        const nextRepo = remaining[0];
        if (nextRepo) {
          void navigate(`/repo/${nextRepo.id}`);
        } else {
          void navigate('/');
        }
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to delete repository',
      );
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div ref={containerRef} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-[6px] border border-transparent px-2 py-1 font-mono text-[13px] font-medium text-[var(--gray-1000)] transition hover:border-[var(--gray-200)] hover:bg-[var(--gray-100)] sm:text-[14px]"
      >
        <span className="truncate">
          {currentRepo.owner}/{currentRepo.name}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--gray-900)] transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div className="absolute top-full left-0 z-50 mt-2 w-80 overflow-hidden rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] shadow-lg">
          <div className="flex items-center justify-between border-b border-[var(--gray-200)] px-3.5 py-2.5">
            <span className="text-[11px] font-semibold tracking-wider text-[var(--gray-900)] uppercase">
              Indexed Repositories
            </span>
            <span className="tabular-nums rounded-full bg-[var(--gray-100)] px-2 py-0.5 font-mono text-[10px] text-[var(--gray-900)]">
              {repos.length}
            </span>
          </div>

          <div className="max-h-72 overflow-y-auto p-1.5">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--gray-900)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--blue-500)]" />
                Loading repositories...
              </div>
            ) : error ? (
              <p className="px-3 py-4 text-center text-xs text-rose-600 dark:text-rose-400">
                {error}
              </p>
            ) : repos.length === 0 ? (
              <p className="px-3 py-5 text-center text-xs text-[var(--gray-900)]">
                No indexed repositories yet.
              </p>
            ) : (
              repos.map((item) => {
                const isActive = item.id === currentRepo.id;
                const isDeleting = deletingId === item.id;
                return (
                  <div
                    key={item.id}
                    role="option"
                    aria-selected={isActive}
                    onClick={() => handleSelectRepo(item.id)}
                    className={`group flex cursor-pointer items-center justify-between gap-2 rounded-[6px] px-2.5 py-2 transition ${
                      isActive
                        ? 'bg-[var(--gray-100)] text-[var(--gray-1000)]'
                        : 'text-[var(--gray-1000)] hover:bg-[var(--gray-100)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-xs font-semibold">
                          {item.owner}/{item.name}
                        </span>
                        {isActive && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--blue-500)]" />
                        )}
                      </div>
                      <div className="tabular-nums mt-0.5 flex items-center gap-2 font-mono text-[10px] text-[var(--gray-900)]">
                        <span className="inline-flex items-center gap-0.5">
                          <GitBranch className="h-2.5 w-2.5" />
                          {item.branch}
                        </span>
                        <span>·</span>
                        <span>{item.fileCount} files</span>
                        <span>·</span>
                        <span>{item.chunkCount} chunks</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={(e) => void handleDeleteRepo(e, item.id)}
                      title={`Delete ${item.owner}/${item.name}`}
                      aria-label={`Delete ${item.owner}/${item.name}`}
                      className="cursor-pointer rounded-md p-1.5 text-[var(--gray-700)] opacity-70 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 disabled:opacity-40 dark:hover:bg-rose-950/60 dark:hover:text-rose-400"
                    >
                      {isDeleting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="border-t border-[var(--gray-200)] p-1.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void navigate('/');
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-xs font-medium text-[var(--gray-1000)] transition hover:bg-[var(--gray-100)]"
            >
              <Plus className="h-3.5 w-3.5" />
              Index another repository
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
