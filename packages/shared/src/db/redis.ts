import { Redis } from 'ioredis';
import type { ServiceHealth } from '../schemas.js';

/**
 * Creates a lazy Redis client configured for BullMQ, Pub/Sub, and metadata storage.
 * `maxRetriesPerRequest: null` is required by BullMQ workers.
 */
export function createRedisClient(redisUrl: string, label = 'redis'): Redis {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });

  client.on('error', (err) => {
    console.error(`[${label}] connection error:`, err.message);
  });

  return client;
}

/**
 * Runs a Redis PING command and measures round-trip latency for `/api/health`.
 */
export async function pingRedis(client: Redis): Promise<ServiceHealth> {
  const startedAt = performance.now();
  try {
    const response = await client.ping();
    if (response !== 'PONG') {
      return {
        status: 'down',
        latencyMs: Math.round(performance.now() - startedAt),
        error: `Unexpected Redis PING response: ${response}`,
      };
    }
    return {
      status: 'up',
      latencyMs: Math.round(performance.now() - startedAt),
    };
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Math.round(performance.now() - startedAt),
      error: err instanceof Error ? err.message : 'Unknown Redis ping error',
    };
  }
}

/**
 * Closes a Redis connection gracefully during application shutdown.
 */
export async function disconnectRedis(client: Redis): Promise<void> {
  if (client.status !== 'end') {
    await client.quit();
  }
}
