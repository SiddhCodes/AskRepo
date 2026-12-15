import { Redis } from 'ioredis';
import type { ServiceHealth } from '@askrepo/shared';

export function createRedisClient(redisUrl: string): Redis {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });

  client.on('error', (err) => {
    console.error('[api:redis] connection error:', err.message);
  });

  return client;
}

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

export async function disconnectRedis(client: Redis): Promise<void> {
  if (client.status !== 'end') {
    await client.quit();
  }
}
