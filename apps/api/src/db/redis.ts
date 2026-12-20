import type { Redis } from 'ioredis';
import {
  createRedisClient as createSharedRedisClient,
  disconnectRedis,
  pingRedis,
} from '@askrepo/shared/db';

export function createRedisClient(redisUrl: string): Redis {
  return createSharedRedisClient(redisUrl, 'api:redis');
}

export { disconnectRedis, pingRedis };
