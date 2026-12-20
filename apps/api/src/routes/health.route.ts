import { Router, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import type { HealthResponse } from '@askrepo/shared';
import { pingPinecone, type Pinecone } from '@askrepo/shared/db';
import { pingRedis } from '../db/redis.js';

export function createHealthRouter(
  redis: Redis,
  pinecone: Pinecone,
  pineconeIndexName: string,
): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response) => {
    const [pineconeHealth, redisHealth] = await Promise.all([
      pingPinecone(pinecone, pineconeIndexName),
      pingRedis(redis),
    ]);

    const isHealthy =
      pineconeHealth.status === 'up' && redisHealth.status === 'up';
    const payload: HealthResponse = {
      status: isHealthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      services: {
        pinecone: pineconeHealth,
        redis: redisHealth,
      },
    };

    res.status(isHealthy ? 200 : 503).json(payload);
  });

  return router;
}
