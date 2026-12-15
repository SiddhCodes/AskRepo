import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { QUEUE_NAMES, type RepoIngestionJobData } from '@askrepo/shared';

export function createIngestionQueue(connection: Redis): Queue<RepoIngestionJobData> {
  return new Queue<RepoIngestionJobData>(QUEUE_NAMES.REPO_INGESTION, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 2000,
      },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  });
}
