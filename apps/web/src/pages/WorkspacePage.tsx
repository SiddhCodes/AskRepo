import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Code2,
  FileCode2,
  GitBranch,
  GitCommit,
  Loader2,
  LogOut,
  MessageSquare,
  PanelLeft,
  RefreshCw,
} from 'lucide-react';
import type { Citation, Repo } from '@askrepo/shared';
import { ChatPanel } from '../components/ChatPanel';
import { CodeViewer, type LineRange } from '../components/CodeViewer';
import { FileExplorer } from '../components/FileExplorer';
import { IngestionStepper } from '../components/IngestionStepper';
import { RepoSwitcher } from '../components/RepoSwitcher';
import { ThemeToggle } from '../components/ThemeToggle';
import { Kbd } from '../components/ui/Kbd';
import { fetchRepo, syncRepo } from '../lib/api';
import { useAuth } from '../lib/auth';

type MobileTab = 'files' | 'code' | 'chat';

export function WorkspacePage() {
  const { repoId } = useParams<{ repoId: string }>();
  const navigate = useNavigate();
  const { logout } = useAuth();

  const [repo, setRepo] = useState<Repo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [filesOpen, setFilesOpen] = useState(true);
  const [codeOpen, setCodeOpen] = useState(true);
  const [chatOpen, setChatOpen] = useState(true);
  const [mobileTab, setMobileTab] = useState<MobileTab>('chat');

  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [highlightRange, setHighlightRange] = useState<LineRange | null>(null);
  const [syncing, setSyncing] = useState(false);

  const fileFilterRef = useRef<HTMLInputElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);

  const isChatMaximized = chatOpen && !filesOpen && !codeOpen;
  const chatFillsSpace = chatOpen && !codeOpen;

  const loadRepo = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchRepo(id);
      setRepo(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load repository.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const handleSyncLatest = useCallback(async () => {
    if (!repo || syncing) return;
    setSyncing(true);
    try {
      const result = await syncRepo(repo.id);
      if (result.kind === 'upToDate') {
        return;
      }
      if (result.kind === 'ready') {
        if (result.repo.id !== repo.id) {
          void navigate(`/repo/${result.repo.id}`, { replace: true });
        } else {
          setRepo(result.repo);
        }
        return;
      }
      if (result.repoId !== repo.id) {
        void navigate(`/repo/${result.repoId}`, { replace: true });
      } else {
        void loadRepo(result.repoId);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to sync latest commit.',
      );
    } finally {
      setSyncing(false);
    }
  }, [repo, syncing, navigate, loadRepo]);

  useEffect(() => {
    if (!repoId) {
      void navigate('/');
      return;
    }
    setActiveFilePath(null);
    setHighlightRange(null);
    setFilesOpen(true);
    setCodeOpen(true);
    setChatOpen(true);
    setMobileTab('chat');
    void loadRepo(repoId);
  }, [repoId, loadRepo, navigate]);

  const openFirstFile = useCallback(() => {
    if (!repo || repo.fileTree.length === 0) return;
    const preferred =
      repo.fileTree.find((f) => /^readme(\.md)?$/i.test(f.path)) ??
      repo.fileTree[0];
    if (preferred) {
      setActiveFilePath(preferred.path);
      setHighlightRange(null);
      setCodeOpen(true);
      setMobileTab('code');
    }
  }, [repo]);

  const handleSelectFile = useCallback((filePath: string) => {
    setActiveFilePath(filePath);
    setHighlightRange(null);
    setCodeOpen(true);
    setMobileTab('code');
  }, []);

  const handleSelectCitation = useCallback((citation: Citation) => {
    setActiveFilePath(citation.filePath);
    setHighlightRange({
      startLine: citation.startLine,
      endLine: citation.endLine,
    });
    setCodeOpen(true);
    setMobileTab('code');
  }, []);

  const handleToggleFiles = useCallback(() => {
    setFilesOpen((prev) => !prev);
  }, []);

  const handleToggleCode = useCallback(() => {
    if (!codeOpen) {
      setCodeOpen(true);
      if (!activeFilePath) {
        openFirstFile();
      }
      return;
    }
    if (!chatOpen) {
      setChatOpen(true);
    }
    setCodeOpen(false);
  }, [codeOpen, chatOpen, activeFilePath, openFirstFile]);

  const handleToggleChat = useCallback(() => {
    if (!chatOpen) {
      setChatOpen(true);
      window.setTimeout(() => chatInputRef.current?.focus(), 20);
      return;
    }
    if (!codeOpen) {
      setCodeOpen(true);
    }
    setChatOpen(false);
  }, [chatOpen, codeOpen]);

  const handleToggleChatMaximize = useCallback(() => {
    if (isChatMaximized) {
      setFilesOpen(true);
      setCodeOpen(true);
      setChatOpen(true);
    } else {
      setFilesOpen(false);
      setCodeOpen(false);
      setChatOpen(true);
    }
  }, [isChatMaximized]);

  const focusFileSearch = useCallback(() => {
    setFilesOpen(true);
    setMobileTab('files');
    window.setTimeout(() => {
      fileFilterRef.current?.focus();
    }, 20);
  }, []);

  const focusChat = useCallback(() => {
    setChatOpen(true);
    setMobileTab('chat');
    window.setTimeout(() => {
      chatInputRef.current?.focus();
    }, 20);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 'b') {
        event.preventDefault();
        handleToggleFiles();
      } else if (key === 'p') {
        event.preventDefault();
        focusFileSearch();
      } else if (key === 'l') {
        event.preventDefault();
        focusChat();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusChat, focusFileSearch, handleToggleFiles]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-100)] text-sm text-[var(--gray-900)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--blue-500)]" />
        Loading repository...
      </div>
    );
  }

  if (error || !repo) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-100)] px-6 text-center">
        <p className="text-base font-semibold text-rose-600 dark:text-rose-400">
          {error ?? 'Repository not found'}
        </p>
        <Link
          to="/"
          className="mt-4 inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-4 py-2 text-sm font-medium text-[var(--gray-1000)] transition hover:bg-[var(--gray-100)]"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Dashboard
        </Link>
      </div>
    );
  }

  if (repo.status !== 'READY') {
    return (
      <div className="min-h-screen bg-[var(--bg-200)] px-6 py-12 text-[var(--gray-1000)]">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-center justify-between">
            <Link
              to="/"
              className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--gray-1000)]"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--gray-1000)] text-[var(--bg-100)]">
                <Code2 className="h-4 w-4" />
              </span>
              AskRepo
            </Link>
            <ThemeToggle />
          </div>
          <h1 className="mt-8 text-2xl font-semibold">
            Indexing {repo.owner}/{repo.name}
          </h1>
          <IngestionStepper
            repoId={repo.id}
            onReady={(id) => void loadRepo(id)}
            onReset={() => void navigate('/')}
          />
        </div>
      </div>
    );
  }

  const centerEmptyState = (
    <div className="flex flex-1 flex-col items-center justify-center bg-[var(--bg-100)] px-6 text-center">
      <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-[10px] border border-[var(--gray-200)] bg-[var(--bg-200)] text-[var(--gray-600)]">
        <Code2 className="h-6 w-6" />
      </div>

      <div className="w-full max-w-[260px] space-y-1">
        <button
          type="button"
          onClick={openFirstFile}
          disabled={repo.fileTree.length === 0}
          className="flex w-full cursor-pointer items-center justify-between rounded-[6px] px-2.5 py-1.5 text-xs text-[var(--gray-900)] transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <span>Open Entry File</span>
          <span className="font-mono text-[11px] text-[var(--gray-700)]">
            {repo.totalFiles} files
          </span>
        </button>

        <button
          type="button"
          onClick={focusFileSearch}
          className="flex w-full cursor-pointer items-center justify-between rounded-[6px] px-2.5 py-1.5 text-xs text-[var(--gray-900)] transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)]"
        >
          <span>Search Files</span>
          <span className="flex items-center gap-1">
            <Kbd>⌘</Kbd>
            <Kbd>P</Kbd>
          </span>
        </button>

        <button
          type="button"
          onClick={handleToggleFiles}
          className="flex w-full cursor-pointer items-center justify-between rounded-[6px] px-2.5 py-1.5 text-xs text-[var(--gray-900)] transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)]"
        >
          <span>{filesOpen ? 'Hide Files' : 'Show Files'}</span>
          <span className="flex items-center gap-1">
            <Kbd>⌘</Kbd>
            <Kbd>B</Kbd>
          </span>
        </button>

        <button
          type="button"
          onClick={focusChat}
          className="flex w-full cursor-pointer items-center justify-between rounded-[6px] px-2.5 py-1.5 text-xs text-[var(--gray-900)] transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)]"
        >
          <span>Focus Chat</span>
          <span className="flex items-center gap-1">
            <Kbd>⌘</Kbd>
            <Kbd>L</Kbd>
          </span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-100)] text-[var(--gray-1000)]">
      {/* Top IDE Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--gray-200)] bg-[var(--bg-100)] px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            to="/"
            className="flex shrink-0 items-center gap-2 font-semibold tracking-tight text-[var(--gray-1000)]"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--gray-1000)] text-[var(--bg-100)]">
              <Code2 className="h-4 w-4" />
            </span>
            <span className="hidden text-[14px] sm:inline">AskRepo</span>
          </Link>

          <span className="text-[var(--gray-500)]">/</span>

          <RepoSwitcher currentRepo={repo} />

          <span className="hidden items-center gap-1 rounded-full border border-[var(--gray-200)] bg-[var(--bg-200)] px-2 py-0.5 font-mono text-[11px] text-[var(--gray-900)] md:inline-flex">
            <GitBranch className="h-3 w-3 text-[var(--blue-500)]" />
            {repo.defaultBranch}
          </span>

          <span className="hidden items-center gap-1 rounded-full border border-[var(--gray-200)] bg-[var(--bg-200)] px-2 py-0.5 font-mono text-[11px] text-[var(--gray-900)] xl:inline-flex">
            <GitCommit className="h-3 w-3" />
            {repo.commitSha.slice(0, 7)}
          </span>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncLatest()}
            title="Check for newer commits on GitHub"
            aria-label="Check for newer commits on GitHub"
            className="hidden h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] text-[var(--gray-900)] transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)] disabled:opacity-45 md:inline-flex"
          >
            <RefreshCw className={`h-3 w-3 ${syncing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Mobile Tab Switcher */}
          <div
            role="tablist"
            aria-label="Mobile workspace view"
            className="inline-flex h-8 items-center rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-200)] p-0.5 lg:hidden"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === 'files'}
              onClick={() => setMobileTab('files')}
              className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-[5px] px-2 text-xs font-medium transition ${
                mobileTab === 'files'
                  ? 'bg-[var(--bg-100)] text-[var(--gray-1000)]'
                  : 'text-[var(--gray-900)]'
              }`}
            >
              <PanelLeft className="h-3.5 w-3.5" />
              Files
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === 'code'}
              onClick={() => {
                if (!activeFilePath) {
                  openFirstFile();
                } else {
                  setMobileTab('code');
                }
              }}
              className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-[5px] px-2 text-xs font-medium transition ${
                mobileTab === 'code'
                  ? 'bg-[var(--bg-100)] text-[var(--gray-1000)]'
                  : 'text-[var(--gray-900)]'
              }`}
            >
              <FileCode2 className="h-3.5 w-3.5" />
              Code
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === 'chat'}
              onClick={() => setMobileTab('chat')}
              className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-[5px] px-2 text-xs font-medium transition ${
                mobileTab === 'chat'
                  ? 'bg-[var(--bg-100)] text-[var(--gray-1000)]'
                  : 'text-[var(--gray-900)]'
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Chat
            </button>
          </div>

          {/* Desktop Independent Pane Toggles */}
          <div className="hidden items-center gap-1 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-200)] p-0.5 lg:inline-flex">
            <button
              type="button"
              onClick={handleToggleFiles}
              aria-pressed={filesOpen}
              title="Toggle Files pane (⌘B)"
              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium transition ${
                filesOpen
                  ? 'bg-[var(--bg-100)] text-[var(--gray-1000)] shadow-xs'
                  : 'text-[var(--gray-900)] hover:text-[var(--gray-1000)]'
              }`}
            >
              <PanelLeft className="h-3.5 w-3.5" />
              Files
            </button>
            <button
              type="button"
              onClick={handleToggleCode}
              aria-pressed={codeOpen}
              title="Toggle Code pane"
              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium transition ${
                codeOpen
                  ? 'bg-[var(--bg-100)] text-[var(--gray-1000)] shadow-xs'
                  : 'text-[var(--gray-900)] hover:text-[var(--gray-1000)]'
              }`}
            >
              <FileCode2 className="h-3.5 w-3.5" />
              Code
            </button>
            <button
              type="button"
              onClick={handleToggleChat}
              aria-pressed={chatOpen}
              title="Toggle Chat pane (⌘L)"
              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium transition ${
                chatOpen
                  ? 'bg-[var(--bg-100)] text-[var(--gray-1000)] shadow-xs'
                  : 'text-[var(--gray-900)] hover:text-[var(--gray-1000)]'
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Chat
            </button>
          </div>

          <ThemeToggle />

          <Link
            to="/"
            className="hidden h-8 items-center rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-3 text-xs font-medium text-[var(--gray-1000)] transition hover:bg-[var(--gray-100)] sm:inline-flex"
          >
            Dashboard
          </Link>

          <button
            type="button"
            onClick={() => void logout()}
            title="Sign out"
            aria-label="Sign out"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] text-[var(--gray-1000)] transition hover:bg-[var(--gray-100)]"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* 3-Pane IDE Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Pane: File Explorer */}
        <div
          className={`${
            mobileTab === 'files' ? 'flex w-full' : 'hidden'
          } ${filesOpen ? 'lg:flex lg:w-auto' : 'lg:hidden'}`}
        >
          <FileExplorer
            repoName={repo.name}
            fileTree={repo.fileTree}
            selectedFilePath={activeFilePath}
            onSelectFile={handleSelectFile}
            filterInputRef={fileFilterRef}
          />
        </div>

        {/* Center Pane: Code Viewer or Minimal Empty Editor */}
        <div
          className={`${
            mobileTab === 'code' ? 'flex' : 'hidden'
          } min-w-0 flex-1 ${codeOpen ? 'lg:flex' : 'lg:hidden'}`}
        >
          {activeFilePath ? (
            <CodeViewer
              repoId={repo.id}
              filePath={activeFilePath}
              highlightRange={highlightRange}
              onClose={() => {
                setActiveFilePath(null);
                setHighlightRange(null);
                setMobileTab('chat');
              }}
            />
          ) : (
            centerEmptyState
          )}
        </div>

        {/* Right Pane: Docked Chat Panel */}
        <div
          className={`${
            mobileTab === 'chat' ? 'flex w-full' : 'hidden'
          } min-w-0 ${
            chatOpen
              ? chatFillsSpace
                ? 'lg:flex lg:flex-1'
                : 'lg:flex lg:w-[380px] lg:shrink-0 lg:border-l lg:border-[var(--gray-200)] xl:w-[420px]'
              : 'lg:hidden'
          }`}
        >
          <ChatPanel
            repo={repo}
            maximized={isChatMaximized}
            wideLayout={chatFillsSpace}
            onToggleMaximize={handleToggleChatMaximize}
            onSelectCitation={handleSelectCitation}
            composerInputRef={chatInputRef}
          />
        </div>
      </div>
    </div>
  );
}
