import fs from 'node:fs/promises';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  PINECONE_UPSERT_BATCH_SIZE,
  RepoIngestionJobDataSchema,
  getRepoProgressChannel,
  type RepoIngestionJobData,
  type RepoProgressEvent,
  type RepoStatus,
} from '@askrepo/shared';
import {
  deleteRepoChunks,
  getRepoById,
  markRepoReady,
  repoExists,
  updateRepoStage,
  upsertCodeChunks,
  type CodeChunkUploadInput,
  type Pinecone,
} from '@askrepo/shared/db';
import {
  extractAstChunks,
  type ExtractedCodeChunk,
} from '../services/ast-chunker.js';
import {
  formatGeminiErrorMessage,
  generateChunkEmbeddings,
} from '../services/embedding.service.js';
import { walkRepositoryFiles } from '../services/file-filter.js';
import { buildCloneDirPath, cloneRepository } from '../services/git.service.js';

export async function publishRepoProgress(
  publisher: Redis,
  event: RepoProgressEvent,
): Promise<void> {
  await publisher.publish(
    getRepoProgressChannel(event.repoId),
    JSON.stringify(event),
  );
}

async function setRepoStage(params: {
  publisher: Redis;
  repoId: string;
  status: RepoStatus;
  stageMessage: string;
  progressPercent: number;
  errorMessage?: string;
  totalFiles?: number;
  totalChunks?: number;
}): Promise<void> {
  await updateRepoStage(params.publisher, params.repoId, {
    status: params.status,
    ...(params.errorMessage !== undefined
      ? { errorMessage: params.errorMessage }
      : {}),
    ...(params.totalFiles !== undefined
      ? { totalFiles: params.totalFiles }
      : {}),
    ...(params.totalChunks !== undefined
      ? { totalChunks: params.totalChunks }
      : {}),
  });

  await publishRepoProgress(params.publisher, {
    repoId: params.repoId,
    status: params.status,
    stageMessage: params.stageMessage,
    progressPercent: params.progressPercent,
    ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
    ...(params.totalFiles !== undefined ? { totalFiles: params.totalFiles } : {}),
    ...(params.totalChunks !== undefined ? { totalChunks: params.totalChunks } : {}),
    timestamp: new Date().toISOString(),
  });
}

export interface IngestionWorkerConfig {
  pinecone: Pinecone;
  pineconeIndexName: string;
  geminiApiKey: string;
  geminiEmbeddingModel?: string;
  embeddingBatchSize?: number;
  embeddingMaxTokensPerBatch?: number;
  embeddingBatchDelayMs?: number;
  embeddingConcurrency?: number;
  embeddingMaxRetries?: number;
  chunkInsertBatchSize?: number;
  cloneTempDir?: string;
}

export async function processIngestionJob(
  job: Job<RepoIngestionJobData>,
  publisher: Redis,
  config: IngestionWorkerConfig,
): Promise<{ repoId: string; status: RepoStatus; totalChunks: number }> {
  const payload = RepoIngestionJobDataSchema.parse(job.data);
  const existingRepo = await getRepoById(publisher, payload.repoId, {
    includeFileTree: false,
  });

  if (!existingRepo) {
    throw new Error(`Repository record not found for id: ${payload.repoId}`);
  }

  if (existingRepo.status === 'READY') {
    return {
      repoId: payload.repoId,
      status: 'READY',
      totalChunks: existingRepo.totalChunks,
    };
  }

  const cloneDir = buildCloneDirPath(
    job.id ?? payload.repoId,
    config.cloneTempDir,
  );

  try {
    // Stage 1: CLONING
    await setRepoStage({
      publisher,
      repoId: payload.repoId,
      status: 'CLONING',
      stageMessage: `Cloning ${existingRepo.owner}/${existingRepo.name} (${payload.defaultBranch})...`,
      progressPercent: 15,
    });

    await cloneRepository({
      repoUrl: payload.repoUrl,
      defaultBranch: payload.defaultBranch,
      targetDir: cloneDir,
    });

    // Stage 2: PARSING & AST CHUNKING
    await setRepoStage({
      publisher,
      repoId: payload.repoId,
      status: 'PARSING',
      stageMessage: 'Scanning repository files and parsing AST...',
      progressPercent: 35,
    });

    const { files, fileTree } = await walkRepositoryFiles(cloneDir);

    const extractedChunks: ExtractedCodeChunk[] = [];
    for (const file of files) {
      const fileChunks = extractAstChunks({
        filePath: file.relativePath,
        language: file.language,
        content: file.content,
      });
      extractedChunks.push(...fileChunks);
    }

    if (extractedChunks.length === 0) {
      throw new Error('No indexable source files or code chunks found in repository');
    }

    // Stage 3: EMBEDDING
    await setRepoStage({
      publisher,
      repoId: payload.repoId,
      status: 'EMBEDDING',
      stageMessage: `Generating embeddings for ${extractedChunks.length} code chunks...`,
      progressPercent: 55,
      totalFiles: files.length,
      totalChunks: extractedChunks.length,
    });

    const embeddings = await generateChunkEmbeddings({
      apiKey: config.geminiApiKey,
      model: config.geminiEmbeddingModel,
      chunks: extractedChunks,
      batchSize: config.embeddingBatchSize,
      maxTokensPerBatch: config.embeddingMaxTokensPerBatch,
      batchDelayMs: config.embeddingBatchDelayMs,
      concurrency: config.embeddingConcurrency,
      maxRetries: config.embeddingMaxRetries,
      onBatchProgress: async ({
        completedBatches,
        totalBatches,
        completedChunks,
        totalChunks,
      }) => {
        const progressPercent = Math.min(
          90,
          55 + Math.round((completedChunks / totalChunks) * 35),
        );
        const stageMessage =
          completedBatches === totalBatches
            ? `Generated embeddings for ${totalChunks} code chunks`
            : `Generating embeddings (completed ${completedBatches} of ${totalBatches} batches)...`;

        await publishRepoProgress(publisher, {
          repoId: payload.repoId,
          status: 'EMBEDDING',
          stageMessage,
          progressPercent,
          totalFiles: files.length,
          totalChunks,
          timestamp: new Date().toISOString(),
        });
      },
    });

    // Guard against the repo being deleted by all users while embeddings were generating.
    if (!(await repoExists(publisher, payload.repoId))) {
      await deleteRepoChunks(
        config.pinecone,
        config.pineconeIndexName,
        payload.repoId,
      );
      return {
        repoId: payload.repoId,
        status: 'FAILED',
        totalChunks: 0,
      };
    }

    // Stage 4: PERSIST & MARK READY
    await deleteRepoChunks(
      config.pinecone,
      config.pineconeIndexName,
      payload.repoId,
    );

    const chunkInputs: CodeChunkUploadInput[] = extractedChunks.map(
      (chunk, index) => {
        const embedding = embeddings[index];
        if (!embedding) {
          throw new Error(`Missing embedding vector for chunk index ${index}`);
        }
        return {
          filePath: chunk.filePath,
          language: chunk.language,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          ...(chunk.symbolName ? { symbolName: chunk.symbolName } : {}),
          chunkType: chunk.chunkType,
          content: chunk.content,
          embedding,
        };
      },
    );

    await upsertCodeChunks({
      client: config.pinecone,
      indexName: config.pineconeIndexName,
      repoId: payload.repoId,
      chunks: chunkInputs,
      batchSize: config.chunkInsertBatchSize ?? PINECONE_UPSERT_BATCH_SIZE,
    });

    if (!(await repoExists(publisher, payload.repoId))) {
      await deleteRepoChunks(
        config.pinecone,
        config.pineconeIndexName,
        payload.repoId,
      );
      return {
        repoId: payload.repoId,
        status: 'FAILED',
        totalChunks: 0,
      };
    }

    await markRepoReady(publisher, payload.repoId, {
      fileTree,
      totalFiles: files.length,
      totalChunks: chunkInputs.length,
    });

    await publishRepoProgress(publisher, {
      repoId: payload.repoId,
      status: 'READY',
      stageMessage: `Indexed ${files.length} files into ${chunkInputs.length} code chunks`,
      progressPercent: 100,
      totalFiles: files.length,
      totalChunks: chunkInputs.length,
      timestamp: new Date().toISOString(),
    });

    return {
      repoId: payload.repoId,
      status: 'READY',
      totalChunks: chunkInputs.length,
    };
  } catch (err) {
    const errorMessage = formatGeminiErrorMessage(err);

    await setRepoStage({
      publisher,
      repoId: payload.repoId,
      status: 'FAILED',
      stageMessage: 'Repository indexing failed',
      progressPercent: 0,
      errorMessage,
    }).catch((updateErr) => {
      console.error(
        `[worker] failed to record FAILED status for ${payload.repoId}:`,
        updateErr,
      );
    });

    throw err;
  } finally {
    await fs.rm(cloneDir, { recursive: true, force: true });
  }
}
