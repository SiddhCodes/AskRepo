import { Router, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import type { HealthResponse } from '@askrepo/shared';
import { pingMongo } from '../db/mongo.js';
import { pingRedis } from '../db/redis.js';

export function createHealthRouter(redis: Redis): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response) => {
    const [mongodb, redisHealth] = await Promise.all([
      pingMongo(),
      pingRedis(redis),
    ]);

    const isHealthy = mongodb.status === 'up' && redisHealth.status === 'up';
    const payload: HealthResponse = {
      status: isHealthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      services: {
        mongodb,
        redis: redisHealth,
      },
    };

    res.status(isHealthy ? 200 : 503).json(payload);
  });

  return router;
}
