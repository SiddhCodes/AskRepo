import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { ChatRole, ChatSessionSummary, Citation } from '../schemas.js';
import type { ChatMessageRecord } from './types.js';

/**
 * Redis key helpers for user-scoped chat conversations.
 *
 * Layout in Redis:
 * - `askrepo:chat:sessions:${userId}:${repoId}` (Sorted Set): sessionId -> last message timestamp
 * - `askrepo:chat:messages:${userId}:${repoId}:${sessionId}` (List): JSON-serialized ChatMessageRecord items
 */
function repoSessionsKey(userId: string, repoId: string): string {
  return `askrepo:chat:sessions:${userId}:${repoId}`;
}

function sessionMessagesKey(
  userId: string,
  repoId: string,
  sessionId: string,
): string {
  return `askrepo:chat:messages:${userId}:${repoId}:${sessionId}`;
}

function parseMessage(raw: string): ChatMessageRecord | null {
  try {
    return JSON.parse(raw) as ChatMessageRecord;
  } catch {
    return null;
  }
}

/**
 * Appends a user or assistant message to a user-scoped chat session and updates its activity timestamp.
 */
export async function addChatMessage(
  redis: Redis,
  input: {
    userId: string;
    repoId: string;
    sessionId: string;
    role: ChatRole;
    content: string;
    citations?: Citation[];
    createdAt?: Date;
  },
): Promise<ChatMessageRecord> {
  const createdAt = input.createdAt ?? new Date();
  const record: ChatMessageRecord = {
    id: randomUUID(),
    repoId: input.repoId,
    sessionId: input.sessionId,
    role: input.role,
    content: input.content,
    citations: input.citations ?? [],
    createdAt: createdAt.toISOString(),
  };

  await redis
    .multi()
    .rpush(
      sessionMessagesKey(input.userId, input.repoId, input.sessionId),
      JSON.stringify(record),
    )
    .zadd(
      repoSessionsKey(input.userId, input.repoId),
      createdAt.getTime(),
      input.sessionId,
    )
    .exec();

  return record;
}

/**
 * Fetches the most recent `limit` messages for a user's session, returned oldest-to-newest.
 */
export async function getRecentChatMessages(
  redis: Redis,
  userId: string,
  repoId: string,
  sessionId: string,
  limit: number,
): Promise<ChatMessageRecord[]> {
  if (limit <= 0) {
    return [];
  }

  const rawMessages = await redis.lrange(
    sessionMessagesKey(userId, repoId, sessionId),
    -limit,
    -1,
  );
  return rawMessages
    .map(parseMessage)
    .filter((msg): msg is ChatMessageRecord => msg !== null);
}

/**
 * Fetches all messages for a user's chat session in chronological order.
 */
export async function getSessionMessages(
  redis: Redis,
  userId: string,
  repoId: string,
  sessionId: string,
): Promise<ChatMessageRecord[]> {
  const rawMessages = await redis.lrange(
    sessionMessagesKey(userId, repoId, sessionId),
    0,
    -1,
  );
  return rawMessages
    .map(parseMessage)
    .filter((msg): msg is ChatMessageRecord => msg !== null);
}

/**
 * Lists recent chat sessions for a user and repository with a short title derived from the first prompt.
 */
export async function listRepoChatSessions(
  redis: Redis,
  userId: string,
  repoId: string,
  limit = 50,
): Promise<ChatSessionSummary[]> {
  const entries = await redis.zrevrange(
    repoSessionsKey(userId, repoId),
    0,
    Math.max(0, limit - 1),
    'WITHSCORES',
  );
  if (entries.length === 0) {
    return [];
  }

  const sessions: Array<{ sessionId: string; updatedAtMs: number }> = [];
  for (let i = 0; i < entries.length; i += 2) {
    const sessionId = entries[i];
    const score = entries[i + 1];
    if (sessionId && score) {
      sessions.push({
        sessionId,
        updatedAtMs: Number.parseFloat(score) || Date.now(),
      });
    }
  }

  if (sessions.length === 0) {
    return [];
  }

  const pipeline = redis.pipeline();
  for (const session of sessions) {
    const key = sessionMessagesKey(userId, repoId, session.sessionId);
    pipeline.llen(key);
    pipeline.lrange(key, 0, 5);
  }

  const results = await pipeline.exec();
  const summaries: ChatSessionSummary[] = [];

  for (let i = 0; i < sessions.length; i++) {
    const session = sessions[i]!;
    const countRes = results?.[i * 2]?.[1];
    const previewRes = results?.[i * 2 + 1]?.[1];

    const messageCount = typeof countRes === 'number' ? countRes : 0;
    if (messageCount === 0) {
      continue;
    }

    const previewMessages = Array.isArray(previewRes)
      ? (previewRes as string[])
          .map(parseMessage)
          .filter((m): m is ChatMessageRecord => m !== null)
      : [];

    const firstUserMsg = previewMessages.find((m) => m.role === 'user');
    const rawPreview = (
      firstUserMsg?.content ??
      previewMessages[0]?.content ??
      'New Chat'
    )
      .replace(/\s+/g, ' ')
      .trim();

    const title =
      rawPreview.length > 72 ? `${rawPreview.slice(0, 69)}...` : rawPreview;

    summaries.push({
      sessionId: session.sessionId,
      title: title || 'New Chat',
      messageCount,
      updatedAt: new Date(session.updatedAtMs).toISOString(),
    });
  }

  return summaries;
}

/**
 * Deletes a single user-scoped chat session and returns how many messages were removed.
 */
export async function deleteChatSession(
  redis: Redis,
  userId: string,
  repoId: string,
  sessionId: string,
): Promise<{ deletedCount: number }> {
  const key = sessionMessagesKey(userId, repoId, sessionId);
  const deletedCount = await redis.llen(key);

  await redis
    .multi()
    .del(key)
    .zrem(repoSessionsKey(userId, repoId), sessionId)
    .exec();

  return { deletedCount };
}

/**
 * Deletes all chat sessions and messages belonging to one user for a repository.
 */
export async function deleteAllRepoChats(
  redis: Redis,
  userId: string,
  repoId: string,
): Promise<void> {
  const sessionsKey = repoSessionsKey(userId, repoId);
  const sessionIds = await redis.zrange(sessionsKey, 0, -1);

  const multi = redis.multi().del(sessionsKey);
  for (const sessionId of sessionIds) {
    multi.del(sessionMessagesKey(userId, repoId, sessionId));
  }
  await multi.exec();
}
