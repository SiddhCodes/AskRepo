import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import {
  ArrowUp,
  Check,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  Square,
  Trash2,
  Wrench,
} from 'lucide-react';
import type {
  ChatMessage,
  ChatSessionSummary,
  Citation,
  Repo,
} from '@askrepo/shared';
import {
  deleteChatSession,
  fetchRepoChats,
  fetchSessionMessages,
  streamRepoChat,
} from '../lib/api';
import { MarkdownMessage } from './MarkdownMessage';

const STARTER_QUESTIONS = [
  'Summarize the overall architecture and entry points.',
  'Where are the core routes, handlers, or APIs defined?',
  'How are configuration, validation, and errors handled?',
] as const;

function getSessionStorageKey(repoId: string): string {
  return `askrepo:session:${repoId}`;
}

function getOrCreateSessionId(repoId: string): string {
  const key = getSessionStorageKey(repoId);
  try {
    const existing = localStorage.getItem(key);
    if (existing && existing.trim().length > 0) {
      return existing;
    }
    const created = crypto.randomUUID();
    localStorage.setItem(key, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

function persistSessionId(repoId: string, sessionId: string): void {
  try {
    localStorage.setItem(getSessionStorageKey(repoId), sessionId);
  } catch {
    // Ignore storage errors
  }
}

function createFreshSessionId(repoId: string): string {
  const created = crypto.randomUUID();
  persistSessionId(repoId, created);
  return created;
}

function formatRelativeTime(isoDate: string): string {
  const timestamp = Date.parse(isoDate);
  if (Number.isNaN(timestamp)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(timestamp).toLocaleDateString();
}

function formatToolActivity(
  toolName: 'readFile' | 'listFiles',
  args: Record<string, unknown>,
): string {
  if (toolName === 'readFile') {
    const filePath =
      typeof args['filePath'] === 'string' ? args['filePath'] : 'file';
    return `Reading ${filePath}...`;
  }
  const directory =
    typeof args['directory'] === 'string' && args['directory'].trim().length > 0
      ? args['directory']
      : '/';
  return `Listing files in ${directory}...`;
}

interface ChatPanelProps {
  repo: Repo;
  maximized?: boolean;
  wideLayout?: boolean;
  onToggleMaximize?: () => void;
  onSelectCitation: (citation: Citation) => void;
  composerInputRef?: RefObject<HTMLTextAreaElement | null>;
}

export function ChatPanel({
  repo,
  maximized = false,
  wideLayout = false,
  onToggleMaximize,
  onSelectCitation,
  composerInputRef,
}: ChatPanelProps) {
  const isWide = maximized || wideLayout;
  const [sessionId, setSessionId] = useState<string>(() =>
    getOrCreateSessionId(repo.id),
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [activeToolStatus, setActiveToolStatus] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [chatSessions, setChatSessions] = useState<ChatSessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(
    null,
  );

  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const historyRef = useRef<HTMLDivElement | null>(null);
  const localTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const setTextareaRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      localTextareaRef.current = el;
      if (composerInputRef) {
        composerInputRef.current = el;
      }
    },
    [composerInputRef],
  );

  useEffect(() => {
    abortRef.current?.abort();
    const sid = getOrCreateSessionId(repo.id);
    setSessionId(sid);
    setHistoryOpen(false);
    setActiveToolStatus(null);
    setChatError(null);
  }, [repo.id]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadingHistory(true);
    setChatError(null);

    fetchSessionMessages(repo.id, sessionId)
      .then((history) => {
        if (!cancelled) {
          setMessages(history);
          setLoadingHistory(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMessages([]);
          setLoadingHistory(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [repo.id, sessionId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, activeToolStatus]);

  useEffect(() => {
    if (!historyOpen) return;

    let cancelled = false;
    setLoadingSessions(true);
    fetchRepoChats(repo.id)
      .then((chats) => {
        if (!cancelled) {
          setChatSessions(chats);
          setLoadingSessions(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setChatSessions([]);
          setLoadingSessions(false);
        }
      });

    const handleClickOutside = (event: MouseEvent) => {
      if (
        historyRef.current &&
        !historyRef.current.contains(event.target as Node)
      ) {
        setHistoryOpen(false);
      }
    };

    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setHistoryOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      cancelled = true;
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [historyOpen, repo.id]);

  const sendMessage = useCallback(
    async (questionText: string) => {
      const trimmed = questionText.trim();
      if (!trimmed || streaming || streamingRef.current) {
        return;
      }

      streamingRef.current = true;
      setInput('');
      setChatError(null);
      setStreaming(true);
      setActiveToolStatus(null);

      const tempUserId = `user-${Date.now()}`;
      const tempAssistantId = `assistant-${Date.now()}`;
      const nowIso = new Date().toISOString();

      setMessages((prev) => [
        ...prev,
        {
          id: tempUserId,
          repoId: repo.id,
          sessionId,
          role: 'user',
          content: trimmed,
          citations: [],
          createdAt: nowIso,
        },
        {
          id: tempAssistantId,
          repoId: repo.id,
          sessionId,
          role: 'assistant',
          content: '',
          citations: [],
          createdAt: nowIso,
        },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;
      let receivedDone = false;
      let receivedError = false;

      const dropEmptyAssistantPlaceholder = (): void => {
        setMessages((prev) =>
          prev.filter(
            (msg) => !(msg.id === tempAssistantId && msg.content.length === 0),
          ),
        );
      };

      try {
        await streamRepoChat({
          repoId: repo.id,
          sessionId,
          message: trimmed,
          signal: controller.signal,
          onEvent: (event) => {
            switch (event.type) {
              case 'token':
                setMessages((prev) =>
                  prev.map((msg) =>
                    msg.id === tempAssistantId
                      ? { ...msg, content: msg.content + event.token }
                      : msg,
                  ),
                );
                break;

              case 'tool_call':
                if (event.status === 'started') {
                  setActiveToolStatus(
                    formatToolActivity(event.toolName, event.args),
                  );
                } else {
                  setActiveToolStatus(null);
                }
                break;

              case 'citation':
                setMessages((prev) =>
                  prev.map((msg) =>
                    msg.id === tempAssistantId
                      ? { ...msg, citations: event.citations }
                      : msg,
                  ),
                );
                break;

              case 'done':
                receivedDone = true;
                setActiveToolStatus(null);
                if (event.content.length === 0) {
                  dropEmptyAssistantPlaceholder();
                } else {
                  setMessages((prev) =>
                    prev.map((msg) =>
                      msg.id === tempAssistantId
                        ? {
                            ...msg,
                            id: event.messageId,
                            content: event.content,
                            citations: event.citations,
                          }
                        : msg,
                    ),
                  );
                }
                break;

              case 'error':
                receivedError = true;
                setActiveToolStatus(null);
                setChatError(event.error);
                dropEmptyAssistantPlaceholder();
                break;
            }
          },
        });

        if (!receivedDone && !controller.signal.aborted) {
          dropEmptyAssistantPlaceholder();
          if (!receivedError) {
            setChatError(
              'Response stream ended unexpectedly before completion. Please try again.',
            );
          }
        }
      } catch (err) {
        dropEmptyAssistantPlaceholder();
        if (controller.signal.aborted) {
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Failed to stream response.';
        setChatError(message);
      } finally {
        if (controller.signal.aborted) {
          dropEmptyAssistantPlaceholder();
        }
        abortRef.current = null;
        streamingRef.current = false;
        setActiveToolStatus(null);
        setStreaming(false);
      }
    },
    [repo.id, sessionId, streaming],
  );

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (streaming || streamingRef.current) {
      return;
    }
    void sendMessage(input);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (streaming || streamingRef.current) {
        return;
      }
      void sendMessage(input);
    }
  };

  const handleNewChat = () => {
    if (streaming) {
      abortRef.current?.abort();
    }
    const nextSessionId = createFreshSessionId(repo.id);
    setSessionId(nextSessionId);
    setMessages([]);
    setChatError(null);
    setActiveToolStatus(null);
    setHistoryOpen(false);
    localTextareaRef.current?.focus();
  };

  const handleSelectSession = (targetSessionId: string) => {
    setHistoryOpen(false);
    if (targetSessionId === sessionId) {
      return;
    }
    if (streaming) {
      abortRef.current?.abort();
    }
    persistSessionId(repo.id, targetSessionId);
    setSessionId(targetSessionId);
    setChatError(null);
    setActiveToolStatus(null);
  };

  const handleDeleteSession = async (
    event: ReactMouseEvent<HTMLButtonElement>,
    targetSessionId: string,
  ) => {
    event.stopPropagation();
    if (deletingSessionId) return;

    setDeletingSessionId(targetSessionId);
    try {
      await deleteChatSession(repo.id, targetSessionId);
      const remaining = chatSessions.filter(
        (c) => c.sessionId !== targetSessionId,
      );
      setChatSessions(remaining);

      if (targetSessionId === sessionId) {
        if (streaming) {
          abortRef.current?.abort();
        }
        const nextSession = remaining[0];
        if (nextSession) {
          persistSessionId(repo.id, nextSession.sessionId);
          setSessionId(nextSession.sessionId);
        } else {
          const freshId = createFreshSessionId(repo.id);
          setSessionId(freshId);
          setMessages([]);
        }
        setChatError(null);
        setActiveToolStatus(null);
      }
    } catch (err) {
      setChatError(
        err instanceof Error ? err.message : 'Failed to delete chat session.',
      );
    } finally {
      setDeletingSessionId(null);
    }
  };

  const firstUserMsg = messages.find((m) => m.role === 'user')?.content.trim();
  const activeTabTitle = firstUserMsg
    ? firstUserMsg.length > 26
      ? `${firstUserMsg.slice(0, 24)}...`
      : firstUserMsg
    : 'New Chat';

  const renderComposer = (emptyMode: boolean) => (
    <form
      onSubmit={handleSubmit}
      className={isWide && !emptyMode ? 'mx-auto w-full max-w-3xl' : 'w-full'}
    >
      <div className="rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-2.5 transition focus-within:border-[var(--gray-500)]">
        <textarea
          ref={setTextareaRef}
          rows={emptyMode ? 3 : 2}
          autoFocus
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={`Ask about ${repo.owner}/${repo.name}...`}
          disabled={streaming}
          className="max-h-40 min-h-[44px] w-full resize-none bg-transparent px-1 py-0.5 text-[13px] leading-relaxed text-[var(--gray-1000)] outline-none placeholder:text-[var(--gray-700)] disabled:opacity-60"
        />

        <div className="mt-2 flex items-center justify-between gap-2 pt-1">
          <span className="font-mono text-[11px] text-[var(--gray-700)]">
            {streaming ? 'Generating answer...' : 'Enter to send · Shift+Enter newline'}
          </span>

          {streaming ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              aria-label="Stop response"
              className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] bg-rose-600 text-white transition hover:bg-rose-500"
            >
              <Square className="h-3 w-3 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              aria-label="Send message"
              className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] bg-[var(--gray-1000)] text-[var(--bg-100)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:bg-[var(--gray-200)] disabled:text-[var(--gray-600)]"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </form>
  );

  return (
    <section className="flex h-full min-w-0 flex-1 flex-col bg-[var(--bg-200)]">
      {/* Compact IDE Chat Header */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--gray-200)] bg-[var(--bg-100)] px-3">
        <span className="max-w-[190px] truncate rounded-[6px] bg-[var(--gray-100)] px-2.5 py-1 text-xs font-medium text-[var(--gray-1000)]">
          {activeTabTitle}
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleNewChat}
            title="New Chat"
            aria-label="New Chat"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] text-[var(--gray-900)] transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)]"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          <div ref={historyRef} className="relative">
            <button
              type="button"
              onClick={() => setHistoryOpen((prev) => !prev)}
              title="Chat History"
              aria-label="Chat History"
              aria-expanded={historyOpen}
              className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] transition ${
                historyOpen
                  ? 'bg-[var(--gray-100)] text-[var(--gray-1000)]'
                  : 'text-[var(--gray-900)] hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)]'
              }`}
            >
              <History className="h-3.5 w-3.5" />
            </button>

            {historyOpen && (
              <div className="absolute top-full right-0 z-50 mt-1.5 w-72 overflow-hidden rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] shadow-lg">
                <div className="flex items-center justify-between border-b border-[var(--gray-200)] px-3 py-2">
                  <span className="text-[11px] font-semibold tracking-wider text-[var(--gray-900)] uppercase">
                    Chat History
                  </span>
                  <span className="tabular-nums rounded-full bg-[var(--gray-100)] px-2 py-0.5 font-mono text-[10px] text-[var(--gray-900)]">
                    {chatSessions.length}
                  </span>
                </div>

                <div className="max-h-72 overflow-y-auto p-1.5">
                  {loadingSessions ? (
                    <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--gray-900)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--blue-500)]" />
                      Loading chats...
                    </div>
                  ) : chatSessions.length === 0 ? (
                    <p className="px-3 py-5 text-center text-xs text-[var(--gray-900)]">
                      No saved chats for this repository yet.
                    </p>
                  ) : (
                    chatSessions.map((chat) => {
                      const isActive = chat.sessionId === sessionId;
                      const isDeleting = deletingSessionId === chat.sessionId;
                      return (
                        <div
                          key={chat.sessionId}
                          role="button"
                          tabIndex={0}
                          onClick={() => handleSelectSession(chat.sessionId)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleSelectSession(chat.sessionId);
                            }
                          }}
                          className={`group flex w-full cursor-pointer items-center justify-between gap-2 rounded-[6px] px-2.5 py-2 text-left transition ${
                            isActive
                              ? 'bg-[var(--gray-100)] text-[var(--gray-1000)]'
                              : 'text-[var(--gray-1000)] hover:bg-[var(--gray-100)]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-medium">
                              {chat.title}
                            </p>
                            <p className="tabular-nums mt-0.5 font-mono text-[10px] text-[var(--gray-900)]">
                              {chat.messageCount} msgs ·{' '}
                              {formatRelativeTime(chat.updatedAt)}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {isActive && (
                              <Check className="h-3.5 w-3.5 text-[var(--blue-500)]" />
                            )}
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={(e) =>
                                void handleDeleteSession(e, chat.sessionId)
                              }
                              title={`Delete "${chat.title}"`}
                              aria-label={`Delete "${chat.title}"`}
                              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[5px] text-[var(--gray-700)] opacity-70 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 disabled:opacity-40 dark:hover:bg-rose-950/60 dark:hover:text-rose-400"
                            >
                              {isDeleting ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Trash2 className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {onToggleMaximize && (
            <button
              type="button"
              onClick={onToggleMaximize}
              title={maximized ? 'Restore split layout' : 'Maximize Chat'}
              aria-label={maximized ? 'Restore split layout' : 'Maximize Chat'}
              className="hidden h-7 w-7 cursor-pointer items-center justify-center rounded-[6px] text-[var(--gray-900)] transition hover:bg-[var(--gray-100)] hover:text-[var(--gray-1000)] lg:inline-flex"
            >
              {maximized ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      {loadingHistory ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[var(--gray-900)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading conversation...
        </div>
      ) : messages.length === 0 ? (
        <div className="flex-1 overflow-y-auto p-3">
          <div className={isWide ? 'mx-auto max-w-2xl pt-6' : ''}>
            {renderComposer(true)}

            <div className="mt-4 space-y-1.5">
              <p className="px-1 text-[11px] font-medium tracking-wider text-[var(--gray-700)] uppercase">
                Suggested
              </p>
              {STARTER_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={streaming}
                  onClick={() => void sendMessage(q)}
                  className="w-full cursor-pointer rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-3 py-2 text-left text-[12px] leading-snug text-[var(--gray-900)] transition hover:border-[var(--gray-500)] hover:text-[var(--gray-1000)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto p-3.5">
            <div
              className={`flex flex-col gap-4 ${
                isWide ? 'mx-auto max-w-3xl' : ''
              }`}
            >
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`min-w-0 ${
                        isUser
                          ? 'max-w-[88%] rounded-[8px] bg-[var(--gray-1000)] px-3 py-2 text-[13px] text-[var(--bg-100)]'
                          : 'w-full rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-3.5 py-2.5'
                      }`}
                    >
                      {isUser ? (
                        <p className="whitespace-pre-wrap">{msg.content}</p>
                      ) : msg.content.length > 0 ? (
                        <MarkdownMessage
                          content={msg.content}
                          onSelectCitation={onSelectCitation}
                        />
                      ) : (
                        <span className="inline-flex items-center gap-2 text-xs text-[var(--gray-900)]">
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--blue-500)]" />
                          Searching codebase...
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}

              {activeToolStatus && (
                <div className="inline-flex w-fit items-center gap-2 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-2.5 py-1 font-mono text-[11px] text-[var(--gray-900)]">
                  <Wrench className="h-3 w-3 animate-pulse text-[var(--blue-500)]" />
                  <span>{activeToolStatus}</span>
                </div>
              )}

              {chatError && (
                <div className="rounded-[8px] border border-rose-300 bg-rose-50 px-3 py-2.5 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200">
                  {chatError}
                </div>
              )}

              <div ref={bottomRef} />
            </div>
          </div>

          <div className="border-t border-[var(--gray-200)] bg-[var(--bg-100)] p-3">
            {renderComposer(false)}
          </div>
        </>
      )}
    </section>
  );
}
