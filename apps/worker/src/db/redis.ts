import type { Redis } from 'ioredis';
import {
  createRedisClient as createSharedRedisClient,
  disconnectRedis,
} from '@askrepo/shared/db';

export function createRedisClient(redisUrl: string): Redis {
  return createSharedRedisClient(redisUrl, 'worker:redis');
}

export { disconnectRedis };
