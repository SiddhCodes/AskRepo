import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { FileTreeEntry, RepoStatus } from '../schemas.js';
import type { RepoRecord, RepoSummaryRecord } from './types.js';

/**
 * Redis key helpers for repository metadata.
 *
 * Layout in Redis:
 * - `askrepo:repos:index` (Sorted Set): repoId -> updatedAt timestamp (for newest-first listing)
 * - `askrepo:repos:by_commit` (Hash): `${repoUrl}#${commitSha}` -> repoId (for deduplication)
 * - `askrepo:repo:${id}` (String/JSON): lightweight repo summary without `fileTree`
 * - `askrepo:repo:${id}:file_tree` (String/JSON): full `FileTreeEntry[]` list
 */
const REPOS_INDEX_KEY = 'askrepo:repos:index';
const REPOS_BY_COMMIT_KEY = 'askrepo:repos:by_commit';

function repoSummaryKey(repoId: string): string {
  return `askrepo:repo:${repoId}`;
}

function repoFileTreeKey(repoId: string): string {
  return `askrepo:repo:${repoId}:file_tree`;
}

function repoUsersKey(repoId: string): string {
  return `askrepo:repo:${repoId}:users`;
}

function userReposKey(userId: string): string {
  return `askrepo:user:${userId}:repos`;
}

function commitLookupField(repoUrl: string, commitSha: string): string {
  return `${repoUrl}#${commitSha}`;
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Looks up an already-indexed (or currently indexing) repository by URL and commit SHA.
 */
export async function findRepoByUrlAndCommit(
  redis: Redis,
  repoUrl: string,
  commitSha: string,
): Promise<RepoRecord | null> {
  const repoId = await redis.hget(
    REPOS_BY_COMMIT_KEY,
    commitLookupField(repoUrl, commitSha),
  );
  if (!repoId) {
    return null;
  }
  return getRepoById(redis, repoId);
}

/**
 * Creates a new `QUEUED` repository record or resets an existing failed one for re-indexing.
 */
export async function upsertQueuedRepo(
  redis: Redis,
  input: {
    owner: string;
    name: string;
    repoUrl: string;
    defaultBranch: string;
    commitSha: string;
  },
): Promise<{ repo: RepoRecord; isExisting: boolean }> {
  const field = commitLookupField(input.repoUrl, input.commitSha);
  const existingId = await redis.hget(REPOS_BY_COMMIT_KEY, field);
  const existing = existingId ? await getRepoById(redis, existingId) : null;

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const repoId = existing?.id ?? randomUUID();

  const summary: RepoSummaryRecord = {
    id: repoId,
    owner: input.owner,
    name: input.name,
    repoUrl: input.repoUrl,
    defaultBranch: input.defaultBranch,
    commitSha: input.commitSha,
    status: 'QUEUED',
    totalFiles: 0,
    totalChunks: 0,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };

  await redis
    .multi()
    .set(repoSummaryKey(repoId), JSON.stringify(summary))
    .set(repoFileTreeKey(repoId), '[]')
    .hset(REPOS_BY_COMMIT_KEY, field, repoId)
    .zadd(REPOS_INDEX_KEY, nowMs, repoId)
    .exec();

  return {
    repo: { ...summary, fileTree: [] },
    isExisting: Boolean(existing),
  };
}

/**
 * Reads a single repository record by ID.
 * Pass `includeFileTree: false` when you only need status or counts.
 */
export async function getRepoById(
  redis: Redis,
  repoId: string,
  options?: { includeFileTree?: boolean },
): Promise<RepoRecord | null> {
  const includeFileTree = options?.includeFileTree ?? true;

  if (!includeFileTree) {
    const summaryRaw = await redis.get(repoSummaryKey(repoId));
    const summary = parseJson<RepoSummaryRecord>(summaryRaw);
    return summary ? { ...summary, fileTree: [] } : null;
  }

  const [summaryRaw, treeRaw] = await redis.mget(
    repoSummaryKey(repoId),
    repoFileTreeKey(repoId),
  );
  const summary = parseJson<RepoSummaryRecord>(summaryRaw);
  if (!summary) {
    return null;
  }

  const fileTree = parseJson<FileTreeEntry[]>(treeRaw) ?? [];
  return {
    ...summary,
    fileTree,
  };
}

/**
 * Fast existence check used by API routes before running queries.
 */
export async function repoExists(
  redis: Redis,
  repoId: string,
): Promise<boolean> {
  const count = await redis.exists(repoSummaryKey(repoId));
  return count === 1;
}

/**
 * Returns all repositories sorted by most recently updated first (without `fileTree`).
 */
export async function listRepoSummaries(
  redis: Redis,
): Promise<RepoSummaryRecord[]> {
  const repoIds = await redis.zrevrange(REPOS_INDEX_KEY, 0, -1);
  if (repoIds.length === 0) {
    return [];
  }

  const rawValues = await redis.mget(repoIds.map(repoSummaryKey));
  const summaries: RepoSummaryRecord[] = [];

  for (const raw of rawValues) {
    const parsed = parseJson<RepoSummaryRecord>(raw);
    if (parsed) {
      summaries.push(parsed);
    }
  }

  return summaries;
}

/**
 * Updates repository indexing status (and optional error message) in Redis.
 */
export async function updateRepoStage(
  redis: Redis,
  repoId: string,
  fields: {
    status: RepoStatus;
    errorMessage?: string;
    totalFiles?: number;
    totalChunks?: number;
  },
): Promise<void> {
  const current = await getRepoById(redis, repoId, { includeFileTree: false });
  if (!current) {
    return;
  }

  const nowIso = new Date().toISOString();
  const next: RepoSummaryRecord = {
    id: current.id,
    owner: current.owner,
    name: current.name,
    repoUrl: current.repoUrl,
    defaultBranch: current.defaultBranch,
    commitSha: current.commitSha,
    status: fields.status,
    ...(fields.errorMessage !== undefined
      ? { errorMessage: fields.errorMessage }
      : current.errorMessage
        ? { errorMessage: current.errorMessage }
        : {}),
    totalFiles: fields.totalFiles ?? current.totalFiles,
    totalChunks: fields.totalChunks ?? current.totalChunks,
    createdAt: current.createdAt,
    updatedAt: nowIso,
  };

  await redis
    .multi()
    .set(repoSummaryKey(repoId), JSON.stringify(next))
    .zadd(REPOS_INDEX_KEY, Date.now(), repoId)
    .exec();
}

/**
 * Saves the completed file tree and marks the repository as `READY`.
 */
export async function markRepoReady(
  redis: Redis,
  repoId: string,
  data: {
    fileTree: FileTreeEntry[];
    totalFiles: number;
    totalChunks: number;
  },
): Promise<void> {
  const current = await getRepoById(redis, repoId, { includeFileTree: false });
  if (!current) {
    throw new Error(`Repository not found when marking READY: ${repoId}`);
  }

  const nowIso = new Date().toISOString();
  const next: RepoSummaryRecord = {
    id: current.id,
    owner: current.owner,
    name: current.name,
    repoUrl: current.repoUrl,
    defaultBranch: current.defaultBranch,
    commitSha: current.commitSha,
    status: 'READY',
    totalFiles: data.totalFiles,
    totalChunks: data.totalChunks,
    createdAt: current.createdAt,
    updatedAt: nowIso,
  };

  await redis
    .multi()
    .set(repoSummaryKey(repoId), JSON.stringify(next))
    .set(repoFileTreeKey(repoId), JSON.stringify(data.fileTree))
    .zadd(REPOS_INDEX_KEY, Date.now(), repoId)
    .exec();
}

/**
 * Permanently removes a repository's metadata and index entries from Redis.
 */
export async function deleteRepoRecord(
  redis: Redis,
  repoId: string,
): Promise<void> {
  const current = await getRepoById(redis, repoId, { includeFileTree: false });
  const userIds = await redis.smembers(repoUsersKey(repoId));
  const multi = redis
    .multi()
    .del(repoSummaryKey(repoId), repoFileTreeKey(repoId), repoUsersKey(repoId))
    .zrem(REPOS_INDEX_KEY, repoId);

  for (const userId of userIds) {
    multi.zrem(userReposKey(userId), repoId);
  }

  if (current) {
    multi.hdel(
      REPOS_BY_COMMIT_KEY,
      commitLookupField(current.repoUrl, current.commitSha),
    );
  }

  await multi.exec();
}

/**
 * Links a repository to a user's personal library so multiple users can share
 * the same public Pinecone index without duplicate embeddings.
 */
export async function addRepoToUserLibrary(
  redis: Redis,
  userId: string,
  repoId: string,
): Promise<void> {
  await redis
    .multi()
    .zadd(userReposKey(userId), Date.now(), repoId)
    .sadd(repoUsersKey(repoId), userId)
    .exec();
}

/**
 * Checks whether a repository belongs to the user's library.
 */
export async function userHasRepoAccess(
  redis: Redis,
  userId: string,
  repoId: string,
): Promise<boolean> {
  const score = await redis.zscore(userReposKey(userId), repoId);
  return score !== null;
}

/**
 * Lists all repositories in a specific user's library, sorted by most recently added/updated.
 */
export async function listUserRepoSummaries(
  redis: Redis,
  userId: string,
): Promise<RepoSummaryRecord[]> {
  const repoIds = await redis.zrevrange(userReposKey(userId), 0, -1);
  if (repoIds.length === 0) {
    return [];
  }

  const rawValues = await redis.mget(repoIds.map(repoSummaryKey));
  const summaries: RepoSummaryRecord[] = [];
  const staleIds: string[] = [];

  for (let i = 0; i < repoIds.length; i++) {
    const repoId = repoIds[i]!;
    const parsed = parseJson<RepoSummaryRecord>(rawValues[i]);
    if (parsed) {
      summaries.push(parsed);
    } else {
      staleIds.push(repoId);
    }
  }

  if (staleIds.length > 0) {
    await redis.zrem(userReposKey(userId), ...staleIds);
  }

  summaries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return summaries;
}

/**
 * Removes a repository from a user's library and reports how many users still reference it.
 */
export async function removeRepoFromUserLibrary(
  redis: Redis,
  userId: string,
  repoId: string,
): Promise<{ removed: boolean; remainingUsersCount: number }> {
  const results = await redis
    .multi()
    .zrem(userReposKey(userId), repoId)
    .srem(repoUsersKey(repoId), userId)
    .scard(repoUsersKey(repoId))
    .exec();

  const zremCount = results?.[0]?.[1];
  const remainingUsers = results?.[2]?.[1];

  return {
    removed: typeof zremCount === 'number' && zremCount > 0,
    remainingUsersCount: typeof remainingUsers === 'number' ? remainingUsers : 0,
  };
}
