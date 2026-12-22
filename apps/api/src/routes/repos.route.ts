import { Router, type Response } from 'express';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  INGESTION_JOB_NAME,
  IngestRepoRequestSchema,
  RepoChatRequestBodySchema,
  RepoProgressEventSchema,
  getRepoProgressChannel,
  parseGitHubRepoUrl,
  type ChatSseEvent,
  type RepoIngestionJobData,
  type RepoProgressEvent,
  type RepoStatus,
} from '@askrepo/shared';
import {
  addRepoToUserLibrary,
  deleteAllRepoChats,
  deleteChatSession,
  deleteRepoChunks,
  deleteRepoRecord,
  findRepoByUrlAndCommit,
  getRepoById,
  getSessionMessages,
  isValidRepoId,
  listRepoChatSessions,
  listUserRepoSummaries,
  removeRepoFromUserLibrary,
  upsertQueuedRepo,
  userHasRepoAccess,
  type RepoRecord,
  type RepoSummaryRecord,
} from '@askrepo/shared/db';
import {
  getAuthenticatedUser,
  requireAuth,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { createSlidingWindowRateLimiter } from '../middleware/rate-limit.js';
import { fetchGitHubRepoMetadata } from '../services/github.service.js';
import {
  runChatSseWithGuaranteedTermination,
  streamRepoChatAnswer,
  type RagRuntimeConfig,
} from '../services/qa.service.js';
import { reconstructFileFromChunks } from '../services/repo-tools.js';
import { HttpError } from '../utils/http-error.js';

const IN_PROGRESS_STATUSES: ReadonlySet<RepoStatus> = new Set([
  'QUEUED',
  'CLONING',
  'PARSING',
  'EMBEDDING',
]);

function serializeRepoSummary(repo: RepoSummaryRecord) {
  return {
    id: repo.id,
    _id: repo.id,
    owner: repo.owner,
    name: repo.name,
    repoUrl: repo.repoUrl,
    defaultBranch: repo.defaultBranch,
    branch: repo.defaultBranch,
    commitSha: repo.commitSha,
    status: repo.status,
    ...(repo.errorMessage ? { errorMessage: repo.errorMessage } : {}),
    totalFiles: repo.totalFiles,
    fileCount: repo.totalFiles,
    totalChunks: repo.totalChunks,
    chunkCount: repo.totalChunks,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt,
  };
}

function serializeRepo(repo: RepoRecord) {
  return {
    id: repo.id,
    owner: repo.owner,
    name: repo.name,
    repoUrl: repo.repoUrl,
    defaultBranch: repo.defaultBranch,
    commitSha: repo.commitSha,
    status: repo.status,
    ...(repo.errorMessage ? { errorMessage: repo.errorMessage } : {}),
    fileTree: repo.fileTree,
    totalFiles: repo.totalFiles,
    totalChunks: repo.totalChunks,
    createdAt: repo.createdAt,
    updatedAt: repo.updatedAt,
  };
}

function defaultProgressForStatus(status: RepoStatus): {
  stageMessage: string;
  progressPercent: number;
} {
  switch (status) {
    case 'QUEUED':
      return { stageMessage: 'Queued for indexing...', progressPercent: 5 };
    case 'CLONING':
      return { stageMessage: 'Cloning repository...', progressPercent: 20 };
    case 'PARSING':
      return {
        stageMessage: 'Parsing source files and extracting AST chunks...',
        progressPercent: 50,
      };
    case 'EMBEDDING':
      return {
        stageMessage: 'Generating vector embeddings...',
        progressPercent: 75,
      };
    case 'READY':
      return {
        stageMessage: 'Repository indexed and ready for Q&A',
        progressPercent: 100,
      };
    case 'FAILED':
      return { stageMessage: 'Repository indexing failed', progressPercent: 0 };
  }
}

function buildProgressEventFromRepo(repo: RepoSummaryRecord): RepoProgressEvent {
  const { stageMessage, progressPercent } = defaultProgressForStatus(repo.status);
  return {
    repoId: repo.id,
    status: repo.status,
    stageMessage,
    progressPercent,
    ...(repo.errorMessage ? { errorMessage: repo.errorMessage } : {}),
    totalFiles: repo.totalFiles,
    totalChunks: repo.totalChunks,
    timestamp: new Date().toISOString(),
  };
}

export interface ReposRouterDeps {
  redis: Redis;
  ingestionQueue: Queue<RepoIngestionJobData>;
  ragConfig: RagRuntimeConfig;
  rateLimits: {
    ingestPerHour: number;
    chatPerHour: number;
  };
  githubToken?: string;
}

export function createReposRouter({
  redis,
  ingestionQueue,
  ragConfig,
  rateLimits,
  githubToken,
}: ReposRouterDeps): Router {
  const router = Router();
  const ONE_HOUR_MS = 60 * 60 * 1000;

  // All repository, file, and chat endpoints require an authenticated user.
  router.use(requireAuth);

  const ingestRateLimiter = createSlidingWindowRateLimiter({
    redis,
    prefix: 'repos-ingest',
    windowMs: ONE_HOUR_MS,
    maxRequests: rateLimits.ingestPerHour,
    keyBy: 'userOrIp',
  });

  const chatRateLimiter = createSlidingWindowRateLimiter({
    redis,
    prefix: 'repos-chat',
    windowMs: ONE_HOUR_MS,
    maxRequests: rateLimits.chatPerHour,
    keyBy: 'userOrIp',
  });

  async function assertRepoAccess(userId: string, repoId: unknown): Promise<string> {
    if (!isValidRepoId(repoId)) {
      throw new HttpError(400, 'Invalid repoId parameter');
    }
    const hasAccess = await userHasRepoAccess(redis, userId, repoId);
    if (!hasAccess) {
      throw new HttpError(404, 'Repository not found');
    }
    return repoId;
  }

  router.get('/', async (req: AuthenticatedRequest, res: Response) => {
    const user = getAuthenticatedUser(req);
    const repos = await listUserRepoSummaries(redis, user.id);

    res.status(200).json({
      repos: repos.map(serializeRepoSummary),
    });
  });

  router.post('/', ingestRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
    const user = getAuthenticatedUser(req);
    const parsed = IngestRepoRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(400, 'Invalid request body', parsed.error.flatten());
    }

    const { owner, name, normalizedUrl } = parseGitHubRepoUrl(
      parsed.data.repoUrl,
    );
    const { defaultBranch, commitSha } = await fetchGitHubRepoMetadata(
      owner,
      name,
      githubToken,
    );

    const existing = await findRepoByUrlAndCommit(
      redis,
      normalizedUrl,
      commitSha,
    );

    if (existing) {
      if (existing.status === 'READY') {
        await addRepoToUserLibrary(redis, user.id, existing.id);
        res.status(200).json(serializeRepo(existing));
        return;
      }

      if (IN_PROGRESS_STATUSES.has(existing.status)) {
        await addRepoToUserLibrary(redis, user.id, existing.id);
        res.status(202).json(serializeRepo(existing));
        return;
      }
    }

    const { repo: upserted, isExisting } = await upsertQueuedRepo(redis, {
      owner,
      name,
      repoUrl: normalizedUrl,
      defaultBranch,
      commitSha,
    });

    const repoId = upserted.id;
    await addRepoToUserLibrary(redis, user.id, repoId);

    if (isExisting) {
      await deleteRepoChunks(
        ragConfig.pinecone,
        ragConfig.pineconeIndexName,
        repoId,
      );
    }

    await ingestionQueue.add(INGESTION_JOB_NAME, {
      repoId,
      repoUrl: normalizedUrl,
      defaultBranch,
      commitSha,
    });

    res.status(202).json({
      repoId,
      status: 'QUEUED' as const,
    });
  });

  router.post('/:repoId/sync', ingestRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
    const user = getAuthenticatedUser(req);
    const currentRepoId = await assertRepoAccess(user.id, req.params['repoId']);
    const currentRepo = await getRepoById(redis, currentRepoId);
    if (!currentRepo) {
      throw new HttpError(404, 'Repository not found');
    }

    const { defaultBranch, commitSha } = await fetchGitHubRepoMetadata(
      currentRepo.owner,
      currentRepo.name,
      githubToken,
    );

    if (currentRepo.commitSha === commitSha) {
      if (currentRepo.status === 'READY') {
        res.status(200).json({
          upToDate: true,
          repo: serializeRepo(currentRepo),
        });
        return;
      }
      if (IN_PROGRESS_STATUSES.has(currentRepo.status)) {
        res.status(202).json({
          upToDate: false,
          repoId: currentRepoId,
          status: currentRepo.status,
        });
        return;
      }
    }

    const existingTarget = await findRepoByUrlAndCommit(
      redis,
      currentRepo.repoUrl,
      commitSha,
    );

    let targetRepoId: string;
    if (existingTarget && existingTarget.status === 'READY') {
      targetRepoId = existingTarget.id;
      await addRepoToUserLibrary(redis, user.id, targetRepoId);
      if (targetRepoId !== currentRepoId) {
        await deleteAllRepoChats(redis, user.id, currentRepoId);
        const { remainingUsersCount } = await removeRepoFromUserLibrary(
          redis,
          user.id,
          currentRepoId,
        );
        if (remainingUsersCount === 0) {
          await Promise.all([
            deleteRepoChunks(
              ragConfig.pinecone,
              ragConfig.pineconeIndexName,
              currentRepoId,
            ),
            deleteRepoRecord(redis, currentRepoId),
          ]);
        }
      }
      res.status(200).json({
        upToDate: false,
        repo: serializeRepo(existingTarget),
      });
      return;
    }

    if (existingTarget && IN_PROGRESS_STATUSES.has(existingTarget.status)) {
      targetRepoId = existingTarget.id;
      await addRepoToUserLibrary(redis, user.id, targetRepoId);
      if (targetRepoId !== currentRepoId) {
        await deleteAllRepoChats(redis, user.id, currentRepoId);
        const { remainingUsersCount } = await removeRepoFromUserLibrary(
          redis,
          user.id,
          currentRepoId,
        );
        if (remainingUsersCount === 0) {
          await Promise.all([
            deleteRepoChunks(
              ragConfig.pinecone,
              ragConfig.pineconeIndexName,
              currentRepoId,
            ),
            deleteRepoRecord(redis, currentRepoId),
          ]);
        }
      }
      res.status(202).json({
        upToDate: false,
        repoId: targetRepoId,
        status: existingTarget.status,
      });
      return;
    }

    const { repo: upserted, isExisting } = await upsertQueuedRepo(redis, {
      owner: currentRepo.owner,
      name: currentRepo.name,
      repoUrl: currentRepo.repoUrl,
      defaultBranch,
      commitSha,
    });

    targetRepoId = upserted.id;
    await addRepoToUserLibrary(redis, user.id, targetRepoId);

    if (isExisting) {
      await deleteRepoChunks(
        ragConfig.pinecone,
        ragConfig.pineconeIndexName,
        targetRepoId,
      );
    }

    if (targetRepoId !== currentRepoId) {
      await deleteAllRepoChats(redis, user.id, currentRepoId);
      const { remainingUsersCount } = await removeRepoFromUserLibrary(
        redis,
        user.id,
        currentRepoId,
      );
      if (remainingUsersCount === 0) {
        await Promise.all([
          deleteRepoChunks(
            ragConfig.pinecone,
            ragConfig.pineconeIndexName,
            currentRepoId,
          ),
          deleteRepoRecord(redis, currentRepoId),
        ]);
      }
    }

    await ingestionQueue.add(INGESTION_JOB_NAME, {
      repoId: targetRepoId,
      repoUrl: currentRepo.repoUrl,
      defaultBranch,
      commitSha,
    });

    res.status(202).json({
      upToDate: false,
      repoId: targetRepoId,
      status: 'QUEUED' as const,
    });
  });

  router.get('/:repoId', async (req: AuthenticatedRequest, res: Response) => {
    const user = getAuthenticatedUser(req);
    const repoId = await assertRepoAccess(user.id, req.params['repoId']);

    const repo = await getRepoById(redis, repoId);
    if (!repo) {
      throw new HttpError(404, 'Repository not found');
    }

    res.status(200).json(serializeRepo(repo));
  });

  router.delete('/:repoId', async (req: AuthenticatedRequest, res: Response) => {
    const user = getAuthenticatedUser(req);
    const repoId = await assertRepoAccess(user.id, req.params['repoId']);

    await deleteAllRepoChats(redis, user.id, repoId);
    const { remainingUsersCount } = await removeRepoFromUserLibrary(
      redis,
      user.id,
      repoId,
    );

    // Only delete the shared Pinecone namespace and global record when no users reference it.
    if (remainingUsersCount === 0) {
      await Promise.all([
        deleteRepoChunks(
          ragConfig.pinecone,
          ragConfig.pineconeIndexName,
          repoId,
        ),
        deleteRepoRecord(redis, repoId),
      ]);
    }

    res.status(200).json({
      deleted: true,
      repoId,
    });
  });

  router.get('/:repoId/chats', async (req: AuthenticatedRequest, res: Response) => {
    const user = getAuthenticatedUser(req);
    const repoId = await assertRepoAccess(user.id, req.params['repoId']);

    const chats = await listRepoChatSessions(redis, user.id, repoId);

    res.status(200).json({
      repoId,
      chats,
    });
  });

  router.get('/:repoId/events', async (req: AuthenticatedRequest, res: Response) => {
    const user = getAuthenticatedUser(req);
    const repoId = await assertRepoAccess(user.id, req.params['repoId']);

    const repo = await getRepoById(redis, repoId, { includeFileTree: false });
    if (!repo) {
      throw new HttpError(404, 'Repository not found');
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let closed = false;
    let heartbeatTimer: NodeJS.Timeout | undefined;
    let subscriber: Redis | undefined;

    const writeSseEvent = (event: RepoProgressEvent): void => {
      if (closed || res.writableEnded) {
        return;
      }
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    const cleanup = async (): Promise<void> => {
      if (closed) {
        return;
      }
      closed = true;

      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
      }

      if (subscriber) {
        const sub = subscriber;
        subscriber = undefined;
        try {
          await sub.unsubscribe(getRepoProgressChannel(repoId));
        } catch {
          // Ignore unsubscribe errors during teardown
        }
        try {
          await sub.quit();
        } catch {
          sub.disconnect();
        }
      }

      if (!res.writableEnded) {
        res.end();
      }
    };

    req.on('close', () => {
      void cleanup();
    });

    const initialEvent = buildProgressEventFromRepo(repo);
    writeSseEvent(initialEvent);

    if (repo.status === 'READY' || repo.status === 'FAILED') {
      await cleanup();
      return;
    }

    subscriber = redis.duplicate({
      lazyConnect: true,
    });

    subscriber.on('error', (err) => {
      console.error('[api:sse] subscriber error:', err.message);
    });

    await subscriber.connect();

    const channel = getRepoProgressChannel(repoId);
    subscriber.on('message', (_chan, message) => {
      try {
        const raw: unknown = JSON.parse(message);
        const parsed = RepoProgressEventSchema.safeParse(raw);
        if (!parsed.success) {
          return;
        }
        writeSseEvent(parsed.data);
        if (
          parsed.data.status === 'READY' ||
          parsed.data.status === 'FAILED'
        ) {
          void cleanup();
        }
      } catch {
        // Ignore malformed pub/sub messages
      }
    });

    await subscriber.subscribe(channel);

    const latestRepo = await getRepoById(redis, repoId, {
      includeFileTree: false,
    });
    if (
      latestRepo &&
      (latestRepo.status === 'READY' || latestRepo.status === 'FAILED')
    ) {
      writeSseEvent(buildProgressEventFromRepo(latestRepo));
      await cleanup();
      return;
    }

    heartbeatTimer = setInterval(() => {
      if (!closed && !res.writableEnded) {
        res.write(':\n\n');
      }
    }, 15_000);
  });

  router.post('/:repoId/chat', chatRateLimiter, async (req: AuthenticatedRequest, res: Response) => {
    const user = getAuthenticatedUser(req);
    const repoId = await assertRepoAccess(user.id, req.params['repoId']);

    const parsedBody = RepoChatRequestBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      throw new HttpError(
        400,
        'Invalid chat request body',
        parsedBody.error.flatten(),
      );
    }

    const repo = await getRepoById(redis, repoId);
    if (!repo) {
      throw new HttpError(404, 'Repository not found');
    }

    if (repo.status !== 'READY') {
      throw new HttpError(
        409,
        `Repository is not ready for Q&A (current status: ${repo.status})`,
      );
    }

    const { sessionId, message } = parsedBody.data;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const abortController = new AbortController();
    let clientClosed = false;

    req.on('close', () => {
      clientClosed = true;
      abortController.abort();
    });

    const emitSse = (event: ChatSseEvent): void => {
      if (clientClosed || res.writableEnded) {
        return;
      }
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    await runChatSseWithGuaranteedTermination({
      sessionId,
      emit: emitSse,
      isClientClosed: () => clientClosed || res.writableEnded,
      endStream: () => {
        if (!res.writableEnded) {
          res.end();
        }
      },
      run: async (safeEmit) => {
        await streamRepoChatAnswer({
          config: ragConfig,
          redis,
          userId: user.id,
          repo,
          sessionId,
          userMessage: message,
          emit: safeEmit,
          abortSignal: abortController.signal,
        });
      },
    });
  });

  router.get('/:repoId/files/*filePath', async (req: AuthenticatedRequest, res: Response) => {
    const user = getAuthenticatedUser(req);
    const repoId = await assertRepoAccess(user.id, req.params['repoId']);

    const rawFilePath = req.params['filePath'];
    const joinedPath = Array.isArray(rawFilePath)
      ? rawFilePath.join('/')
      : (rawFilePath ?? '');
    const normalizedPath = decodeURIComponent(joinedPath).replace(/^\/+/, '');

    if (
      !normalizedPath ||
      normalizedPath.split('/').some((segment) => segment === '..')
    ) {
      throw new HttpError(400, 'Invalid file path');
    }

    const reconstructed = await reconstructFileFromChunks(
      ragConfig.pinecone,
      ragConfig.pineconeIndexName,
      repoId,
      normalizedPath,
    );
    if (!reconstructed) {
      throw new HttpError(404, `File "${normalizedPath}" not found in repository`);
    }

    res.status(200).json({
      repoId,
      ...reconstructed,
    });
  });

  router.get(
    '/:repoId/sessions/:sessionId',
    async (req: AuthenticatedRequest, res: Response) => {
      const user = getAuthenticatedUser(req);
      const repoId = await assertRepoAccess(user.id, req.params['repoId']);
      const sessionId = req.params['sessionId'];

      if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        throw new HttpError(400, 'Invalid sessionId parameter');
      }

      const trimmedSessionId = sessionId.trim();
      const messages = await getSessionMessages(
        redis,
        user.id,
        repoId,
        trimmedSessionId,
      );

      res.status(200).json({
        repoId,
        sessionId: trimmedSessionId,
        messages,
      });
    },
  );

  router.delete(
    '/:repoId/sessions/:sessionId',
    async (req: AuthenticatedRequest, res: Response) => {
      const user = getAuthenticatedUser(req);
      const repoId = await assertRepoAccess(user.id, req.params['repoId']);
      const sessionId = req.params['sessionId'];

      if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        throw new HttpError(400, 'Invalid sessionId parameter');
      }

      const trimmedSessionId = sessionId.trim();
      const { deletedCount } = await deleteChatSession(
        redis,
        user.id,
        repoId,
        trimmedSessionId,
      );

      res.status(200).json({
        deleted: true,
        repoId,
        sessionId: trimmedSessionId,
        deletedCount,
      });
    },
  );

  return router;
}
