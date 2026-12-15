import { Redis } from 'ioredis';

export function createRedisClient(redisUrl: string): Redis {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
  });

  client.on('error', (err) => {
    console.error('[worker:redis] connection error:', err.message);
  });

  return client;
}

export async function disconnectRedis(client: Redis): Promise<void> {
  if (client.status !== 'end') {
    await client.quit();
  }
}
