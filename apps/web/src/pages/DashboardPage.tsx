import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Code2,
  FolderGit2,
  GitBranch,
  GitCommit,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  GitHubRepoUrlSchema,
  type RepoSummary,
} from '@askrepo/shared';
import { IngestionStepper } from '../components/IngestionStepper';
import { ThemeToggle } from '../components/ThemeToggle';
import { GitHubMark } from '../components/icons/GitHubMark';
import { Kbd } from '../components/ui/Kbd';
import { exampleRepos } from '../config/env';
import {
  ApiError,
  deleteRepo,
  fetchRepos,
  submitRepo,
  syncRepo,
} from '../lib/api';
import { useAuth } from '../lib/auth';

function formatShortDate(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

export function DashboardPage() {
  const navigate = useNavigate();
  const { user, logout, refreshSession } = useAuth();

  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(true);
  const [reposError, setReposError] = useState<string | null>(null);

  const [repoUrl, setRepoUrl] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [indexingRepoId, setIndexingRepoId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  const loadRepos = useCallback(async () => {
    try {
      setReposError(null);
      const repoList = await fetchRepos();
      setRepos(repoList);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await refreshSession();
        return;
      }
      setReposError(
        err instanceof Error ? err.message : 'Unable to load repositories.',
      );
    } finally {
      setLoadingRepos(false);
    }
  }, [refreshSession]);

  useEffect(() => {
    void loadRepos();
  }, [loadRepos]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      if (isTyping || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      if (event.key === '/') {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const validationError = useMemo(() => {
    const trimmed = repoUrl.trim();
    if (!trimmed) {
      return touched ? 'Please enter a GitHub repository URL.' : null;
    }
    const parsed = GitHubRepoUrlSchema.safeParse(trimmed);
    return parsed.success
      ? null
      : (parsed.error.issues[0]?.message ?? 'Invalid GitHub URL');
  }, [repoUrl, touched]);

  const startIndexing = useCallback(
    async (rawUrl: string) => {
      const trimmed = rawUrl.trim();
      setTouched(true);
      setSubmitError(null);

      const parsed = GitHubRepoUrlSchema.safeParse(trimmed);
      if (!parsed.success) {
        return;
      }

      setSubmitting(true);
      try {
        const result = await submitRepo(parsed.data);
        if (result.kind === 'ready') {
          void navigate(`/repo/${result.repo.id}`);
          return;
        }
        setIndexingRepoId(result.repoId);
        void loadRepos();
      } catch (err) {
        setSubmitError(
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Unable to submit repository for indexing.',
        );
      } finally {
        setSubmitting(false);
      }
    },
    [loadRepos, navigate],
  );

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void startIndexing(repoUrl);
  };

  const handleExampleClick = (url: string) => {
    setRepoUrl(url);
    setTouched(true);
    setIndexingRepoId(null);
    void startIndexing(url);
  };

  const handleDeleteRepo = async (
    event: MouseEvent<HTMLButtonElement>,
    repoId: string,
  ) => {
    event.stopPropagation();
    if (deletingId) return;

    setDeletingId(repoId);
    setReposError(null);
    try {
      await deleteRepo(repoId);
      setRepos((prev) => prev.filter((r) => r.id !== repoId));
      if (indexingRepoId === repoId) {
        setIndexingRepoId(null);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await refreshSession();
        return;
      }
      setReposError(
        err instanceof Error ? err.message : 'Failed to delete repository.',
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleSyncRepo = async (
    event: MouseEvent<HTMLButtonElement>,
    repo: RepoSummary,
  ) => {
    event.stopPropagation();
    if (syncingId || deletingId) return;

    setSyncingId(repo.id);
    setReposError(null);
    setSyncMessage(null);
    try {
      const result = await syncRepo(repo.id);
      if (result.kind === 'upToDate') {
        setSyncMessage(
          `${repo.owner}/${repo.name} is already up to date (${result.repo.commitSha.slice(0, 7)}).`,
        );
      } else if (result.kind === 'ready') {
        setSyncMessage(
          `${repo.owner}/${repo.name} updated to ${result.repo.commitSha.slice(0, 7)}.`,
        );
        await loadRepos();
      } else {
        setIndexingRepoId(result.repoId);
        await loadRepos();
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await refreshSession();
        return;
      }
      setReposError(
        err instanceof Error ? err.message : 'Failed to sync repository.',
      );
    } finally {
      setSyncingId(null);
    }
  };

  const filteredRepos = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return repos;
    return repos.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        item.owner.toLowerCase().includes(query) ||
        item.repoUrl.toLowerCase().includes(query) ||
        item.branch.toLowerCase().includes(query),
    );
  }, [repos, searchQuery]);

  return (
    <div className="min-h-screen bg-[var(--bg-200)] text-[var(--gray-1000)]">
      <main className="mx-auto max-w-5xl px-6 py-6">
        {/* Compact Header */}
        <header className="mb-6 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--gray-1000)] text-[var(--bg-100)]">
              <Code2 className="h-4 w-4" />
            </span>
            <span className="text-[14px] font-semibold tracking-tight text-[var(--gray-1000)]">
              AskRepo
            </span>
          </Link>

          <div className="flex items-center gap-2">
            {user && (
              <div className="hidden items-center gap-2 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-2.5 py-1 text-xs sm:flex">
                {user.avatarUrl && (
                  <img
                    src={user.avatarUrl}
                    alt={user.name}
                    className="h-4 w-4 rounded-full"
                  />
                )}
                <span className="max-w-[160px] truncate font-medium text-[var(--gray-1000)]">
                  {user.githubUsername ? `@${user.githubUsername}` : user.name}
                </span>
              </div>
            )}

            <ThemeToggle />

            <button
              type="button"
              onClick={() => void logout()}
              title="Sign out"
              aria-label="Sign out"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-2.5 text-xs font-medium text-[var(--gray-1000)] transition hover:bg-[var(--gray-100)]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        {/* Paste & Index Repository Card */}
        <section className="rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-5">
          <div className="mb-3">
            <h1 className="text-[16px] font-semibold tracking-tight text-[var(--gray-1000)]">
              Index a Repository
            </h1>
            <p className="mt-0.5 text-[13px] text-[var(--gray-900)]">
              Paste a public GitHub repository URL, then click any indexed repository below to chat with its codebase.
            </p>
          </div>

          <form onSubmit={handleSubmit}>
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <div className="flex h-[38px] flex-1 items-center gap-2.5 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-3 transition focus-within:border-[var(--gray-1000)]">
                <GitHubMark className="h-4 w-4 shrink-0 text-[var(--gray-900)]" />
                <input
                  ref={urlInputRef}
                  type="url"
                  value={repoUrl}
                  onChange={(e) => {
                    setRepoUrl(e.target.value);
                    if (!touched) setTouched(true);
                    if (submitError) setSubmitError(null);
                  }}
                  placeholder="https://github.com/owner/repo"
                  disabled={submitting || indexingRepoId !== null}
                  aria-label="GitHub Repository URL"
                  className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-[var(--gray-1000)] outline-none placeholder:text-[var(--gray-700)] disabled:opacity-60"
                />
              </div>

              <button
                type="submit"
                disabled={
                  submitting ||
                  indexingRepoId !== null ||
                  !repoUrl.trim() ||
                  Boolean(validationError)
                }
                className="inline-flex h-[38px] shrink-0 cursor-pointer items-center justify-center gap-2 rounded-[6px] bg-[var(--gray-1000)] px-4 text-[13px] font-medium text-[var(--bg-100)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Checking...
                  </>
                ) : (
                  <>
                    Index Repository
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </div>

            {validationError && (
              <p className="mt-2 text-xs font-medium text-rose-600 dark:text-rose-400">
                {validationError}
              </p>
            )}

            {submitError && (
              <div className="mt-3 rounded-[6px] border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200">
                {submitError}
              </div>
            )}

            {indexingRepoId ? (
              <IngestionStepper
                repoId={indexingRepoId}
                onReady={(id) => {
                  void loadRepos();
                  void navigate(`/repo/${id}`);
                }}
                onReset={() => {
                  setIndexingRepoId(null);
                  setSubmitError(null);
                  void loadRepos();
                }}
              />
            ) : (
              exampleRepos.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-[12px] text-[var(--gray-900)]">
                    Examples:
                  </span>
                  {exampleRepos.map((example) => (
                    <button
                      key={example.url}
                      type="button"
                      disabled={submitting}
                      onClick={() => handleExampleClick(example.url)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--gray-200)] bg-[var(--bg-200)] px-2.5 py-1 font-mono text-[12px] text-[var(--gray-1000)] transition hover:bg-[var(--gray-100)] disabled:opacity-50"
                    >
                      <GitHubMark className="h-3 w-3 text-[var(--gray-900)]" />
                      {example.label}
                    </button>
                  ))}
                </div>
              )
            )}
          </form>
        </section>

        {/* Repositories Section */}
        <section className="mt-8">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[14px] font-semibold text-[var(--gray-1000)]">
              Repositories ({repos.length})
            </h2>

            {repos.length > 0 && (
              <div className="flex h-9 w-full items-center gap-2 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-3 focus-within:border-[var(--gray-1000)] sm:w-72">
                <Search className="h-3.5 w-3.5 shrink-0 text-[var(--gray-700)]" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search repositories..."
                  aria-label="Search repositories"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--gray-1000)] outline-none placeholder:text-[var(--gray-700)]"
                />
                <Kbd>/</Kbd>
              </div>
            )}
          </div>

          {reposError && (
            <div className="mb-4 rounded-[6px] border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200">
              {reposError}
            </div>
          )}

          {syncMessage && (
            <div className="mb-4 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-3 py-2 text-xs text-[var(--gray-1000)]">
              {syncMessage}
            </div>
          )}

          {loadingRepos ? (
            <div className="flex h-40 items-center justify-center gap-2 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] text-[13px] text-[var(--gray-900)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading repositories...
            </div>
          ) : filteredRepos.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center gap-2 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-6 text-center">
              <FolderGit2 className="h-5 w-5 text-[var(--gray-700)]" />
              <p className="text-[13px] text-[var(--gray-900)]">
                {repos.length === 0
                  ? 'No repositories indexed yet. Paste a GitHub URL above to begin.'
                  : 'No repositories match your search.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {filteredRepos.map((repo) => {
                const isReady = repo.status === 'READY';
                const isFailed = repo.status === 'FAILED';
                const isDeleting = deletingId === repo.id;

                const openRepo = () => {
                  if (isReady) {
                    void navigate(`/repo/${repo.id}`);
                  } else if (isFailed) {
                    setRepoUrl(repo.repoUrl);
                    setTouched(true);
                    urlInputRef.current?.focus();
                  } else {
                    setIndexingRepoId(repo.id);
                  }
                };

                return (
                  <div
                    key={repo.id}
                    role="button"
                    tabIndex={0}
                    onClick={openRepo}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openRepo();
                      }
                    }}
                    className="group flex cursor-pointer flex-col justify-between gap-4 rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-4 transition duration-150 hover:border-[var(--gray-500)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--gray-200)] bg-[var(--bg-200)] text-[var(--gray-1000)]">
                          <GitHubMark className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-[14px] font-semibold text-[var(--gray-1000)]">
                            {repo.name}
                          </p>
                          <p className="truncate font-mono text-[12px] text-[var(--gray-900)]">
                            {repo.owner}/{repo.name}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            isReady
                              ? 'border-[var(--gray-200)] bg-[var(--bg-200)] text-[var(--gray-1000)]'
                              : isFailed
                                ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-300'
                                : 'border-blue-200 bg-blue-50 text-[var(--blue-500)] dark:border-blue-500/30 dark:bg-blue-950/40'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              isReady
                                ? 'bg-emerald-500'
                                : isFailed
                                  ? 'bg-rose-500'
                                  : 'animate-pulse bg-[var(--blue-500)]'
                            }`}
                          />
                          {isReady ? 'Ready' : isFailed ? 'Failed' : repo.status}
                        </span>

                        {(isReady || isFailed) && (
                          <button
                            type="button"
                            disabled={syncingId === repo.id || isDeleting}
                            onClick={(e) => void handleSyncRepo(e, repo)}
                            title={`Sync latest commit for ${repo.owner}/${repo.name}`}
                            aria-label={`Sync latest commit for ${repo.owner}/${repo.name}`}
                            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] text-[var(--gray-700)] opacity-70 transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)] group-hover:opacity-100 disabled:opacity-40"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${syncingId === repo.id ? 'animate-spin' : ''}`}
                            />
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={(e) => void handleDeleteRepo(e, repo.id)}
                          title={`Delete ${repo.owner}/${repo.name}`}
                          aria-label={`Delete ${repo.owner}/${repo.name}`}
                          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] text-[var(--gray-700)] opacity-70 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                        >
                          {isDeleting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1 border-t border-[var(--gray-200)] pt-3 text-[12px] text-[var(--gray-900)]">
                      <div className="flex items-center gap-2 font-mono">
                        <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--gray-700)]" />
                        <span className="truncate">{repo.branch}</span>
                        <span className="text-[var(--gray-600)]">·</span>
                        <GitCommit className="h-3.5 w-3.5 shrink-0 text-[var(--gray-700)]" />
                        <span>{repo.commitSha.slice(0, 7)}</span>
                      </div>
                      <div className="tabular-nums flex items-center justify-between">
                        <span>
                          {repo.fileCount} files · {repo.chunkCount} chunks
                        </span>
                        <span>{formatShortDate(repo.updatedAt)}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
