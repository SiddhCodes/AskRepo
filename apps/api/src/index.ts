import { env } from './config/env.js';
import { connectToMongo, disconnectFromMongo } from './db/mongo.js';
import { createRedisClient, disconnectRedis } from './db/redis.js';
import { createIngestionQueue } from './queue/ingestion.queue.js';
import { createApp } from './app.js';

async function bootstrap(): Promise<void> {
  await connectToMongo(env.MONGODB_URI);
  console.log('[api] connected to MongoDB');

  const redis = createRedisClient(env.REDIS_URL);
  await redis.connect();
  console.log('[api] connected to Redis');

  const ingestionQueue = createIngestionQueue(redis);

  const app = createApp({
    corsOrigin: env.CORS_ORIGIN,
    redis,
    ingestionQueue,
    ragConfig: {
      apiKey: env.GEMINI_API_KEY,
      chatModel: env.GEMINI_CHAT_MODEL,
      embeddingModel: env.GEMINI_EMBEDDING_MODEL,
      thinkingBudget: env.GEMINI_THINKING_BUDGET,
      topK: env.RAG_TOP_K,
      searchLimit: env.RAG_SEARCH_LIMIT,
      numCandidates: env.RAG_VECTOR_NUM_CANDIDATES,
      rrfK: env.RAG_RRF_K,
      maxToolRounds: env.RAG_MAX_TOOL_ROUNDS,
      historyLimit: env.RAG_HISTORY_LIMIT,
      maxReadFileLines: env.RAG_MAX_READ_FILE_LINES,
    },
    rateLimits: {
      ingestPerHour: env.RATE_LIMIT_INGEST_PER_HOUR,
      chatPerHour: env.RATE_LIMIT_CHAT_PER_HOUR,
    },
    githubToken: env.GITHUB_TOKEN,
  });

  const server = app.listen(env.API_PORT, () => {
    console.log(`[api] listening on port ${env.API_PORT}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[api] received ${signal}, shutting down gracefully...`);

    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    await ingestionQueue.close();
    await disconnectRedis(redis);
    await disconnectFromMongo();
    console.log('[api] shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

bootstrap().catch((err) => {
  console.error('[api] startup failed:', err);
  process.exit(1);
});
