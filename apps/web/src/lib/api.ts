import {
  AuthMutationResponseSchema,
  AuthSessionResponseSchema,
  ChatMessageSchema,
  ChatSessionSummarySchema,
  ChatSseEventSchema,
  HealthResponseSchema,
  RepoSchema,
  RepoSummarySchema,
  type AuthSessionResponse,
  type ChatMessage,
  type ChatSessionSummary,
  type ChatSseEvent,
  type HealthResponse,
  type Repo,
  type RepoSummary,
  type User,
} from '@askrepo/shared';
import { z } from 'zod';
import { env } from '../config/env';

export class ApiError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${env.VITE_API_URL}${path}`, {
    ...init,
    credentials: 'include',
  });
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const json: unknown = await response.json();
    if (
      json &&
      typeof json === 'object' &&
      'error' in json &&
      typeof (json as Record<string, unknown>)['error'] === 'string'
    ) {
      return (json as Record<string, string>)['error'] ?? response.statusText;
    }
  } catch {
    // Ignore non-JSON error body
  }
  return response.statusText || `Request failed with status ${response.status}`;
}

export async function fetchAuthSession(): Promise<AuthSessionResponse> {
  const response = await apiFetch('/api/auth/me');
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
  const json: unknown = await response.json();
  return AuthSessionResponseSchema.parse(json);
}

export async function registerUser(input: {
  email: string;
  name: string;
  password: string;
}): Promise<User> {
  const response = await apiFetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
  const json: unknown = await response.json();
  return AuthMutationResponseSchema.parse(json).user;
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<User> {
  const response = await apiFetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
  const json: unknown = await response.json();
  return AuthMutationResponseSchema.parse(json).user;
}

export async function logoutUser(): Promise<void> {
  const response = await apiFetch('/api/auth/logout', {
    method: 'POST',
  });
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
}

export function getGitHubAuthUrl(): string {
  return `${env.VITE_API_URL}/api/auth/github`;
}

export async function fetchHealth(): Promise<HealthResponse> {
  const response = await apiFetch('/api/health');
  const json: unknown = await response.json();
  return HealthResponseSchema.parse(json);
}

export type SubmitRepoResult =
  | { kind: 'ready'; repo: Repo }
  | { kind: 'indexing'; repoId: string };

const QueuedResponseSchema = z.object({
  repoId: z.string().min(1),
  status: z.literal('QUEUED'),
});

export async function submitRepo(repoUrl: string): Promise<SubmitRepoResult> {
  const response = await apiFetch('/api/repos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repoUrl }),
  });

  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }

  const json: unknown = await response.json();

  const queued = QueuedResponseSchema.safeParse(json);
  if (queued.success) {
    return { kind: 'indexing', repoId: queued.data.repoId };
  }

  const repo = RepoSchema.parse(json);
  if (repo.status === 'READY') {
    return { kind: 'ready', repo };
  }

  return { kind: 'indexing', repoId: repo.id };
}

export async function fetchRepo(repoId: string): Promise<Repo> {
  const response = await apiFetch(`/api/repos/${encodeURIComponent(repoId)}`);
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
  const json: unknown = await response.json();
  return RepoSchema.parse(json);
}

const ReposListResponseSchema = z.object({
  repos: z.array(RepoSummarySchema),
});

export async function fetchRepos(): Promise<RepoSummary[]> {
  const response = await apiFetch('/api/repos');
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
  const json: unknown = await response.json();
  return ReposListResponseSchema.parse(json).repos;
}

export async function deleteRepo(repoId: string): Promise<void> {
  const response = await apiFetch(`/api/repos/${encodeURIComponent(repoId)}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
}

export type SyncRepoResult =
  | { kind: 'upToDate'; repo: Repo }
  | { kind: 'ready'; repo: Repo }
  | { kind: 'indexing'; repoId: string };

const SyncReadySchema = z.object({
  upToDate: z.boolean(),
  repo: RepoSchema,
});

const SyncQueuedSchema = z.object({
  upToDate: z.boolean(),
  repoId: z.string().min(1),
  status: z.string(),
});

export async function syncRepo(repoId: string): Promise<SyncRepoResult> {
  const response = await apiFetch(
    `/api/repos/${encodeURIComponent(repoId)}/sync`,
    { method: 'POST' },
  );
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
  const json: unknown = await response.json();

  const readyParsed = SyncReadySchema.safeParse(json);
  if (readyParsed.success) {
    return readyParsed.data.upToDate
      ? { kind: 'upToDate', repo: readyParsed.data.repo }
      : { kind: 'ready', repo: readyParsed.data.repo };
  }

  const queued = SyncQueuedSchema.parse(json);
  return { kind: 'indexing', repoId: queued.repoId };
}

const RepoChatsResponseSchema = z.object({
  repoId: z.string(),
  chats: z.array(ChatSessionSummarySchema),
});

export async function fetchRepoChats(
  repoId: string,
): Promise<ChatSessionSummary[]> {
  const response = await apiFetch(
    `/api/repos/${encodeURIComponent(repoId)}/chats`,
  );
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
  const json: unknown = await response.json();
  return RepoChatsResponseSchema.parse(json).chats;
}

const ReconstructedFileSchema = z.object({
  repoId: z.string(),
  filePath: z.string(),
  language: z.string(),
  totalLines: z.number().int().nonnegative(),
  content: z.string(),
  lines: z.array(
    z.object({
      lineNumber: z.number().int().positive(),
      text: z.string(),
    }),
  ),
});
export type ReconstructedFileResponse = z.infer<typeof ReconstructedFileSchema>;

export async function fetchRepoFile(
  repoId: string,
  filePath: string,
): Promise<ReconstructedFileResponse> {
  const encodedPath = filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  const response = await apiFetch(
    `/api/repos/${encodeURIComponent(repoId)}/files/${encodedPath}`,
  );
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
  const json: unknown = await response.json();
  return ReconstructedFileSchema.parse(json);
}

const SessionMessagesResponseSchema = z.object({
  repoId: z.string(),
  sessionId: z.string(),
  messages: z.array(ChatMessageSchema),
});

export async function fetchSessionMessages(
  repoId: string,
  sessionId: string,
): Promise<ChatMessage[]> {
  const response = await apiFetch(
    `/api/repos/${encodeURIComponent(repoId)}/sessions/${encodeURIComponent(sessionId)}`,
  );
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
  const json: unknown = await response.json();
  return SessionMessagesResponseSchema.parse(json).messages;
}

export async function deleteChatSession(
  repoId: string,
  sessionId: string,
): Promise<void> {
  const response = await apiFetch(
    `/api/repos/${encodeURIComponent(repoId)}/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' },
  );
  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }
}

export function getRepoEventsUrl(repoId: string): string {
  return `${env.VITE_API_URL}/api/repos/${encodeURIComponent(repoId)}/events`;
}

export async function streamRepoChat(params: {
  repoId: string;
  sessionId: string;
  message: string;
  signal?: AbortSignal;
  onEvent: (event: ChatSseEvent) => void;
}): Promise<void> {
  const response = await apiFetch(
    `/api/repos/${encodeURIComponent(params.repoId)}/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: params.sessionId,
        message: params.message,
      }),
      signal: params.signal,
    },
  );

  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }

  if (!response.body) {
    throw new Error('Streaming response body is not available');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const processFrame = (frame: string): void => {
    const lines = frame.split(/\r?\n/);
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) {
      return;
    }

    const rawData = dataLines.join('\n');
    try {
      const parsedJson: unknown = JSON.parse(rawData);
      const parsedEvent = ChatSseEventSchema.safeParse(parsedJson);
      if (parsedEvent.success) {
        params.onEvent(parsedEvent.data);
      }
    } catch {
      // Ignore malformed SSE JSON frames so valid subsequent frames still stream.
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });

    let separatorIndex = buffer.indexOf('\n\n');
    while (separatorIndex !== -1) {
      const frame = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);
      if (frame.trim().length > 0) {
        processFrame(frame);
      }
      separatorIndex = buffer.indexOf('\n\n');
    }
  }

  buffer += decoder.decode();
  if (buffer.trim().length > 0) {
    processFrame(buffer);
  }
}
