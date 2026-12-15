import { Router, type Request, type Response } from 'express';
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
  ChatMessageModel,
  CodeChunkModel,
  mongoose,
  RepoModel,
  type IChatMessageDocument,
  type IRepoDocument,
} from '@askrepo/shared/db';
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

function serializeRepoSummary(doc: Omit<IRepoDocument, 'fileTree'>) {
  const id = doc._id.toString();
  return {
    id,
    _id: id,
    owner: doc.owner,
    name: doc.name,
    repoUrl: doc.repoUrl,
    defaultBranch: doc.defaultBranch,
    branch: doc.defaultBranch,
    commitSha: doc.commitSha,
    status: doc.status,
    ...(doc.errorMessage ? { errorMessage: doc.errorMessage } : {}),
    totalFiles: doc.totalFiles,
    fileCount: doc.totalFiles,
    totalChunks: doc.totalChunks,
    chunkCount: doc.totalChunks,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function serializeRepo(doc: IRepoDocument) {
  return {
    id: doc._id.toString(),
    owner: doc.owner,
    name: doc.name,
    repoUrl: doc.repoUrl,
    defaultBranch: doc.defaultBranch,
    commitSha: doc.commitSha,
    status: doc.status,
    errorMessage: doc.errorMessage,
    fileTree: doc.fileTree,
    totalFiles: doc.totalFiles,
    totalChunks: doc.totalChunks,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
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

function buildProgressEventFromRepo(doc: IRepoDocument): RepoProgressEvent {
  const { stageMessage, progressPercent } = defaultProgressForStatus(doc.status);
  return {
    repoId: doc._id.toString(),
    status: doc.status,
    stageMessage,
    progressPercent,
    ...(doc.errorMessage ? { errorMessage: doc.errorMessage } : {}),
    totalFiles: doc.totalFiles,
    totalChunks: doc.totalChunks,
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

  const ingestRateLimiter = createSlidingWindowRateLimiter({
    redis,
    prefix: 'repos-ingest',
    windowMs: ONE_HOUR_MS,
    maxRequests: rateLimits.ingestPerHour,
  });

  const chatRateLimiter = createSlidingWindowRateLimiter({
    redis,
    prefix: 'repos-chat',
    windowMs: ONE_HOUR_MS,
    maxRequests: rateLimits.chatPerHour,
  });

  router.get('/', async (_req: Request, res: Response) => {
    const repos = await RepoModel.find({}, { fileTree: 0 })
      .sort({ updatedAt: -1 })
      .lean<Array<Omit<IRepoDocument, 'fileTree'>>>();

    res.status(200).json({
      repos: repos.map(serializeRepoSummary),
    });
  });

  router.post('/', ingestRateLimiter, async (req: Request, res: Response) => {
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

    const existing = await RepoModel.findOne({
      repoUrl: normalizedUrl,
      commitSha,
    }).lean<IRepoDocument | null>();

    if (existing) {
      if (existing.status === 'READY') {
        res.status(200).json(serializeRepo(existing));
        return;
      }

      if (IN_PROGRESS_STATUSES.has(existing.status)) {
        res.status(202).json(serializeRepo(existing));
        return;
      }
    }

    const upserted = await RepoModel.findOneAndUpdate(
      { repoUrl: normalizedUrl, commitSha },
      {
        $set: {
          owner,
          name,
          repoUrl: normalizedUrl,
          defaultBranch,
          commitSha,
          status: 'QUEUED',
          fileTree: [],
          totalFiles: 0,
          totalChunks: 0,
        },
        $unset: { errorMessage: '' },
      },
      { upsert: true, new: true },
    ).lean<IRepoDocument>();

    if (!upserted) {
      throw new HttpError(500, 'Failed to persist repository record');
    }

    const repoId = upserted._id.toString();

    if (existing) {
      await CodeChunkModel.deleteMany({ repoId: upserted._id });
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

  router.get('/:repoId', async (req: Request, res: Response) => {
    const repoId = req.params['repoId'];
    if (typeof repoId !== 'string' || !mongoose.Types.ObjectId.isValid(repoId)) {
      throw new HttpError(400, 'Invalid repoId parameter');
    }

    const repo = await RepoModel.findById(repoId).lean<IRepoDocument | null>();
    if (!repo) {
      throw new HttpError(404, 'Repository not found');
    }

    res.status(200).json(serializeRepo(repo));
  });

  router.delete('/:repoId', async (req: Request, res: Response) => {
    const repoId = req.params['repoId'];
    if (typeof repoId !== 'string' || !mongoose.Types.ObjectId.isValid(repoId)) {
      throw new HttpError(400, 'Invalid repoId parameter');
    }

    const objectId = new mongoose.Types.ObjectId(repoId);
    const repo = await RepoModel.findById(objectId).lean<IRepoDocument | null>();
    if (!repo) {
      throw new HttpError(404, 'Repository not found');
    }

    await Promise.all([
      CodeChunkModel.deleteMany({ repoId: objectId }),
      ChatMessageModel.deleteMany({ repoId: objectId }),
      RepoModel.deleteOne({ _id: objectId }),
    ]);

    res.status(200).json({
      deleted: true,
      repoId,
    });
  });

  router.get('/:repoId/chats', async (req: Request, res: Response) => {
    const repoId = req.params['repoId'];
    if (typeof repoId !== 'string' || !mongoose.Types.ObjectId.isValid(repoId)) {
      throw new HttpError(400, 'Invalid repoId parameter');
    }

    const objectId = new mongoose.Types.ObjectId(repoId);
    const repoExists = await RepoModel.exists({ _id: objectId });
    if (!repoExists) {
      throw new HttpError(404, 'Repository not found');
    }

    interface ChatGroupRow {
      _id: string;
      userMessages: string[];
      firstMessage: string;
      messageCount: number;
      updatedAt: Date;
    }

    const groups = await ChatMessageModel.aggregate<ChatGroupRow>([
      { $match: { repoId: objectId } },
      { $sort: { createdAt: 1 } },
      {
        $group: {
          _id: '$sessionId',
          userMessages: {
            $push: {
              $cond: [{ $eq: ['$role', 'user'] }, '$content', '$$REMOVE'],
            },
          },
          firstMessage: { $first: '$content' },
          messageCount: { $sum: 1 },
          updatedAt: { $max: '$createdAt' },
        },
      },
      { $sort: { updatedAt: -1 } },
      { $limit: 50 },
    ]);

    const chats = groups.map((group) => {
      const rawPreview = (group.userMessages[0] ?? group.firstMessage ?? 'New Chat')
        .replace(/\s+/g, ' ')
        .trim();
      const title =
        rawPreview.length > 72 ? `${rawPreview.slice(0, 69)}...` : rawPreview;

      return {
        sessionId: group._id,
        title: title || 'New Chat',
        messageCount: group.messageCount,
        updatedAt: group.updatedAt.toISOString(),
      };
    });

    res.status(200).json({
      repoId,
      chats,
    });
  });

  router.get('/:repoId/events', async (req: Request, res: Response) => {
    const repoId = req.params['repoId'];
    if (typeof repoId !== 'string' || !mongoose.Types.ObjectId.isValid(repoId)) {
      throw new HttpError(400, 'Invalid repoId parameter');
    }

    const repo = await RepoModel.findById(repoId).lean<IRepoDocument | null>();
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

    // Re-check DB state immediately after subscribe to avoid missing terminal events published mid-handshake
    const latestRepo = await RepoModel.findById(
      repoId,
    ).lean<IRepoDocument | null>();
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

  router.post('/:repoId/chat', chatRateLimiter, async (req: Request, res: Response) => {
    const repoId = req.params['repoId'];
    if (typeof repoId !== 'string' || !mongoose.Types.ObjectId.isValid(repoId)) {
      throw new HttpError(400, 'Invalid repoId parameter');
    }

    const parsedBody = RepoChatRequestBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      throw new HttpError(
        400,
        'Invalid chat request body',
        parsedBody.error.flatten(),
      );
    }

    const repo = await RepoModel.findById(repoId).lean<IRepoDocument | null>();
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
          repo,
          sessionId,
          userMessage: message,
          emit: safeEmit,
          abortSignal: abortController.signal,
        });
      },
    });
  });

  router.get('/:repoId/files/*filePath', async (req: Request, res: Response) => {
    const repoId = req.params['repoId'];
    if (typeof repoId !== 'string' || !mongoose.Types.ObjectId.isValid(repoId)) {
      throw new HttpError(400, 'Invalid repoId parameter');
    }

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

    const repoExists = await RepoModel.exists({ _id: repoId });
    if (!repoExists) {
      throw new HttpError(404, 'Repository not found');
    }

    const reconstructed = await reconstructFileFromChunks(repoId, normalizedPath);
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
    async (req: Request, res: Response) => {
      const repoId = req.params['repoId'];
      const sessionId = req.params['sessionId'];

      if (typeof repoId !== 'string' || !mongoose.Types.ObjectId.isValid(repoId)) {
        throw new HttpError(400, 'Invalid repoId parameter');
      }
      if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        throw new HttpError(400, 'Invalid sessionId parameter');
      }

      const repoExists = await RepoModel.exists({ _id: repoId });
      if (!repoExists) {
        throw new HttpError(404, 'Repository not found');
      }

      const messages = await ChatMessageModel.find({
        repoId: new mongoose.Types.ObjectId(repoId),
        sessionId: sessionId.trim(),
      })
        .sort({ createdAt: 1 })
        .lean<IChatMessageDocument[]>();

      res.status(200).json({
        repoId,
        sessionId: sessionId.trim(),
        messages: messages.map((msg) => ({
          id: msg._id.toString(),
          repoId: msg.repoId.toString(),
          sessionId: msg.sessionId,
          role: msg.role,
          content: msg.content,
          citations: msg.citations,
          createdAt: msg.createdAt.toISOString(),
        })),
      });
    },
  );

  router.delete(
    '/:repoId/sessions/:sessionId',
    async (req: Request, res: Response) => {
      const repoId = req.params['repoId'];
      const sessionId = req.params['sessionId'];

      if (typeof repoId !== 'string' || !mongoose.Types.ObjectId.isValid(repoId)) {
        throw new HttpError(400, 'Invalid repoId parameter');
      }
      if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
        throw new HttpError(400, 'Invalid sessionId parameter');
      }

      const objectId = new mongoose.Types.ObjectId(repoId);
      const repoExists = await RepoModel.exists({ _id: objectId });
      if (!repoExists) {
        throw new HttpError(404, 'Repository not found');
      }

      const trimmedSessionId = sessionId.trim();
      const result = await ChatMessageModel.deleteMany({
        repoId: objectId,
        sessionId: trimmedSessionId,
      });

      res.status(200).json({
        deleted: true,
        repoId,
        sessionId: trimmedSessionId,
        deletedCount: result.deletedCount,
      });
    },
  );

  return router;
}
