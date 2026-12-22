import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import type { RepoIngestionJobData } from '@askrepo/shared';
import type { Pinecone } from '@askrepo/shared/db';
import * as sharedDb from '@askrepo/shared/db';
import * as gitService from '../../services/git.service.js';
import * as embeddingService from '../../services/embedding.service.js';
import { processIngestionJob } from '../ingestion.processor.js';

describe('ingestion.processor', () => {
  it('aborts cleanly without marking READY if repo record is deleted mid-ingestion', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'askrepo-proc-test-'));
    const cloneSpy = vi
      .spyOn(gitService, 'cloneRepository')
      .mockImplementation(async ({ targetDir }) => {
        await fs.mkdir(targetDir, { recursive: true });
        await fs.writeFile(
          path.join(targetDir, 'index.ts'),
          'export const hello = () => "world";\n',
        );
      });

    const embedSpy = vi
      .spyOn(embeddingService, 'generateChunkEmbeddings')
      .mockResolvedValue([new Array<number>(768).fill(0.1)]);

    vi.spyOn(sharedDb, 'getRepoById').mockResolvedValue({
      id: 'repo-deleted-midway',
      owner: 'acme',
      name: 'demo',
      repoUrl: 'https://github.com/acme/demo',
      defaultBranch: 'main',
      commitSha: 'abcdef123456',
      status: 'QUEUED',
      fileTree: [],
      totalFiles: 0,
      totalChunks: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    vi.spyOn(sharedDb, 'updateRepoStage').mockResolvedValue(undefined);
    vi.spyOn(sharedDb, 'repoExists').mockResolvedValue(false);
    const deleteChunksSpy = vi
      .spyOn(sharedDb, 'deleteRepoChunks')
      .mockResolvedValue(undefined);
    const markReadySpy = vi
      .spyOn(sharedDb, 'markRepoReady')
      .mockResolvedValue(undefined);

    const fakeRedis = {
      publish: vi.fn().mockResolvedValue(1),
    } as unknown as Redis;

    const fakeJob = {
      id: 'job-1',
      data: {
        repoId: 'repo-deleted-midway',
        repoUrl: 'https://github.com/acme/demo',
        defaultBranch: 'main',
        commitSha: 'abcdef123456',
      },
    } as Job<RepoIngestionJobData>;

    const result = await processIngestionJob(fakeJob, fakeRedis, {
      pinecone: {} as Pinecone,
      pineconeIndexName: 'askrepo-chunks',
      geminiApiKey: 'test-key',
      cloneTempDir: tmpBase,
    });

    expect(result.status).toBe('FAILED');
    expect(deleteChunksSpy).toHaveBeenCalled();
    expect(markReadySpy).not.toHaveBeenCalled();

    cloneSpy.mockRestore();
    embedSpy.mockRestore();
    vi.restoreAllMocks();
    await fs.rm(tmpBase, { recursive: true, force: true });
  });
});
