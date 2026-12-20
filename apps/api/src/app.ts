import cors from 'cors';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { RepoIngestionJobData } from '@askrepo/shared';
import { createHealthRouter } from './routes/health.route.js';
import { createReposRouter } from './routes/repos.route.js';
import type { RagRuntimeConfig } from './services/qa.service.js';
import { HttpError } from './utils/http-error.js';

export interface AppDependencies {
  corsOrigin: string;
  redis: Redis;
  ingestionQueue: Queue<RepoIngestionJobData>;
  ragConfig: RagRuntimeConfig;
  rateLimits: {
    ingestPerHour: number;
    chatPerHour: number;
  };
  githubToken?: string;
}

export function createApp({
  corsOrigin,
  redis,
  ingestionQueue,
  ragConfig,
  rateLimits,
  githubToken,
}: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: '1mb' }));

  app.use(
    '/api/health',
    createHealthRouter(redis, ragConfig.pinecone, ragConfig.pineconeIndexName),
  );
  app.use(
    '/api/repos',
    createReposRouter({
      redis,
      ingestionQueue,
      ragConfig,
      rateLimits,
      githubToken,
    }),
  );

  app.use((_req: Request, res: Response) => {
    res.status(404).json({
      error: 'Not Found',
    });
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.statusCode).json({
        error: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      });
      return;
    }

    console.error('[api] unhandled error:', err);
    res.status(500).json({
      error: 'Internal Server Error',
    });
  });

  return app;
}
