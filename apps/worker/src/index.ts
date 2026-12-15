import { Worker } from 'bullmq';
import { QUEUE_NAMES, type RepoIngestionJobData } from '@askrepo/shared';
import { env } from './config/env.js';
import { connectToMongo, disconnectFromMongo } from './db/mongo.js';
import { createRedisClient, disconnectRedis } from './db/redis.js';
import { processIngestionJob } from './processors/ingestion.processor.js';

async function bootstrap(): Promise<void> {
  await connectToMongo(env.MONGODB_URI);
  console.log('[worker] connected to MongoDB');

  const workerConnection = createRedisClient(env.REDIS_URL);
  const publisher = createRedisClient(env.REDIS_URL);
  await Promise.all([workerConnection.connect(), publisher.connect()]);
  console.log('[worker] connected to Redis');

  const worker = new Worker<RepoIngestionJobData>(
    QUEUE_NAMES.REPO_INGESTION,
    async (job) =>
      processIngestionJob(job, publisher, {
        geminiApiKey: env.GEMINI_API_KEY,
        geminiEmbeddingModel: env.GEMINI_EMBEDDING_MODEL,
        embeddingBatchSize: env.EMBEDDING_BATCH_SIZE,
        embeddingMaxTokensPerBatch: env.EMBEDDING_MAX_TOKENS_PER_BATCH,
        embeddingBatchDelayMs: env.EMBEDDING_BATCH_DELAY_MS,
        embeddingConcurrency: env.EMBEDDING_CONCURRENCY,
        embeddingMaxRetries: env.EMBEDDING_MAX_RETRIES,
        chunkInsertBatchSize: env.CHUNK_INSERT_BATCH_SIZE,
        cloneTempDir: env.CLONE_TEMP_DIR,
      }),
    {
      connection: workerConnection,
      concurrency: env.WORKER_CONCURRENCY,
    },
  );

  worker.on('ready', () => {
    console.log(
      `[worker] listening on queue "${QUEUE_NAMES.REPO_INGESTION}" (concurrency=${env.WORKER_CONCURRENCY})`,
    );
  });

  worker.on('completed', (job) => {
    console.log(`[worker] job ${job.id ?? 'unknown'} completed`);
  });

  worker.on('failed', (job, err) => {
    console.error(
      `[worker] job ${job?.id ?? 'unknown'} failed:`,
      err.message,
    );
  });

  worker.on('error', (err) => {
    console.error('[worker] worker error:', err.message);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`[worker] received ${signal}, shutting down gracefully...`);

    await worker.close();
    await Promise.all([
      disconnectRedis(publisher),
      disconnectRedis(workerConnection),
      disconnectFromMongo(),
    ]);
    console.log('[worker] shutdown complete');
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
  console.error('[worker] startup failed:', err);
  process.exit(1);
});
