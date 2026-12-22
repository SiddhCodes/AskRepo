import cors from 'cors';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  parseCorsOrigins,
  type RepoIngestionJobData,
} from '@askrepo/shared';
import { createAttachAuthMiddleware } from './middleware/auth.js';
import { createAuthRouter, type AuthRouterDeps } from './routes/auth.route.js';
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
  auth: Omit<AuthRouterDeps, 'redis'>;
  githubToken?: string;
}

export function createApp({
  corsOrigin,
  redis,
  ingestionQueue,
  ragConfig,
  rateLimits,
  auth,
  githubToken,
}: AppDependencies): Express {
  const app = express();
  const allowedOrigins = parseCorsOrigins(corsOrigin);

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=()',
    );

    if (process.env['NODE_ENV'] !== 'test') {
      const startedAt = performance.now();
      res.on('finish', () => {
        if (req.path === '/api/health' && res.statusCode < 400) {
          return;
        }
        const durationMs = Math.round(performance.now() - startedAt);
        console.log(
          JSON.stringify({
            level: res.statusCode >= 500 ? 'error' : 'info',
            type: 'http_request',
            method: req.method,
            path: req.originalUrl,
            status: res.statusCode,
            durationMs,
          }),
        );
      });
    }

    next();
  });

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        const normalized = origin.replace(/\/+$/, '');
        if (allowedOrigins.includes('*') || allowedOrigins.includes(normalized)) {
          callback(null, true);
          return;
        }
        callback(new HttpError(403, `CORS origin "${origin}" is not allowed`));
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(createAttachAuthMiddleware(redis));

  app.use(
    '/api/health',
    createHealthRouter(redis, ragConfig.pinecone, ragConfig.pineconeIndexName),
  );
  app.use(
    '/api/auth',
    createAuthRouter({
      redis,
      ...auth,
    }),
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
