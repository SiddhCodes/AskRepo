import { describe, expect, it, vi } from 'vitest';
import { EMBEDDING_DIMENSIONS } from '@askrepo/shared';
import type { ExtractedCodeChunk } from '../ast-chunker.js';
import {
  buildTokenAwareBatches,
  embedBatchWithRetry,
  estimateTokenCount,
  formatGeminiErrorMessage,
  generateChunkEmbeddings,
  parseGeminiRetryDelayMs,
  truncateTextToTokenBudget,
} from '../embedding.service.js';

function makeChunk(id: number, contentSizeChars: number): ExtractedCodeChunk {
  return {
    filePath: `src/file-${id}.ts`,
    language: 'typescript',
    startLine: 1,
    endLine: 10,
    symbolName: `fn${id}`,
    chunkType: 'function',
    content: 'x'.repeat(contentSizeChars),
  };
}

function makeVector(seed: number): number[] {
  return Array.from({ length: EMBEDDING_DIMENSIONS }, () => seed);
}

describe('embedding.service', () => {
  it('groups inputs into batches constrained by both maxBatchSize and maxTokensPerBatch', () => {
    const items = Array.from({ length: 5 }, (_, i) =>
      `${i}:${'a'.repeat(3498)}`,
    );

    const tokenBoundBatches = buildTokenAwareBatches(items, {
      maxBatchSize: 15,
      maxTokensPerBatch: 2500,
    });
    expect(tokenBoundBatches.map((b) => b.length)).toEqual([2, 2, 1]);

    const smallItems = Array.from({ length: 5 }, (_, i) => `item-${i}`);
    const countBoundBatches = buildTokenAwareBatches(smallItems, {
      maxBatchSize: 2,
      maxTokensPerBatch: 30_000,
    });
    expect(countBoundBatches.map((b) => b.length)).toEqual([2, 2, 1]);
  });

  it('truncates single oversized chunks safely to stay within maxTokensPerBatch', () => {
    const oversized = 'z'.repeat(50_000);
    const truncated = truncateTextToTokenBudget(oversized, 1000);
    expect(estimateTokenCount(truncated)).toBeLessThanOrEqual(1000);
    expect(truncated.endsWith('... [truncated]')).toBe(true);

    const batches = buildTokenAwareBatches([oversized, 'small'], {
      maxBatchSize: 15,
      maxTokensPerBatch: 1000,
    });
    expect(batches).toHaveLength(2);
    expect(estimateTokenCount(batches[0]![0]!)).toBeLessThanOrEqual(1000);
  });

  it('runs batches concurrently up to EMBEDDING_CONCURRENCY with 0ms default delay and preserves chunk order', async () => {
    const chunks = Array.from({ length: 5 }, (_, idx) =>
      makeChunk(idx + 1, 350),
    );

    let inFlight = 0;
    let maxInFlight = 0;
    const sleepCalls: number[] = [];
    const progressEvents: Array<{
      completedBatches: number;
      totalBatches: number;
      completedChunks: number;
    }> = [];

    const vectors = await generateChunkEmbeddings({
      apiKey: 'unused-in-mock',
      chunks,
      batchSize: 1,
      maxTokensPerBatch: 30_000,
      concurrency: 3,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      },
      embedTexts: async (texts) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const match = /file-(\d+)\.ts/.exec(texts[0] ?? '');
        const fileNum = Number.parseInt(match?.[1] ?? '0', 10);
        // Reverse delay so later batches finish earlier to verify result ordering
        await new Promise((resolve) => setTimeout(resolve, (6 - fileNum) * 5));
        inFlight--;
        return [makeVector(fileNum)];
      },
      onBatchProgress: (info) => {
        progressEvents.push({
          completedBatches: info.completedBatches,
          totalBatches: info.totalBatches,
          completedChunks: info.completedChunks,
        });
      },
    });

    expect(sleepCalls).toEqual([]);
    expect(maxInFlight).toBe(3);
    expect(vectors.map((v) => v[0])).toEqual([1, 2, 3, 4, 5]);
    expect(progressEvents).toEqual([
      { completedBatches: 0, totalBatches: 5, completedChunks: 0 },
      { completedBatches: 1, totalBatches: 5, completedChunks: 1 },
      { completedBatches: 2, totalBatches: 5, completedChunks: 2 },
      { completedBatches: 3, totalBatches: 5, completedChunks: 3 },
      { completedBatches: 4, totalBatches: 5, completedChunks: 4 },
      { completedBatches: 5, totalBatches: 5, completedChunks: 5 },
    ]);
  });

  it('parses retryDelay hints (+2000ms buffer, min 15s) and retries 429 and 503 errors up to 5 times', async () => {
    const serializedGenAi429 = new Error(
      '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"58s"}]}}',
    );
    expect(parseGeminiRetryDelayMs(serializedGenAi429)).toBe(60_000);

    const serializedSleeps: number[] = [];
    const retryOnceMock = vi
      .fn<(texts: string[]) => Promise<number[][]>>()
      .mockRejectedValueOnce(serializedGenAi429)
      .mockResolvedValueOnce([makeVector(9)]);

    const recovered = await embedBatchWithRetry(
      retryOnceMock,
      ['chunk'],
      async (ms) => {
        serializedSleeps.push(ms);
      },
    );
    expect(recovered).toEqual([makeVector(9)]);
    expect(retryOnceMock).toHaveBeenCalledTimes(2);
    expect(serializedSleeps).toEqual([60_000]);

    // 503 Service Unavailable exponential backoff recovery
    const sleeps503: number[] = [];
    const retry503Mock = vi
      .fn<(texts: string[]) => Promise<number[][]>>()
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockResolvedValueOnce([makeVector(11)]);
    const recovered503 = await embedBatchWithRetry(
      retry503Mock,
      ['chunk'],
      async (ms) => {
        sleeps503.push(ms);
      },
    );
    expect(recovered503).toEqual([makeVector(11)]);
    expect(sleeps503).toEqual([2_000, 4_000]);

    const sleepCalls: number[] = [];
    const embedMock = vi
      .fn<(texts: string[]) => Promise<number[][]>>()
      .mockRejectedValueOnce(new Error('429 RESOURCE_EXHAUSTED'))
      .mockRejectedValueOnce(new Error('429 RESOURCE_EXHAUSTED'))
      .mockRejectedValueOnce(new Error('429 RESOURCE_EXHAUSTED'))
      .mockRejectedValueOnce(new Error('429 RESOURCE_EXHAUSTED'))
      .mockRejectedValueOnce(new Error('429 RESOURCE_EXHAUSTED'))
      .mockResolvedValueOnce([makeVector(7)]);

    const result = await embedBatchWithRetry(embedMock, ['chunk'], async (ms) => {
      sleepCalls.push(ms);
    });

    expect(result).toEqual([makeVector(7)]);
    expect(embedMock).toHaveBeenCalledTimes(6);
    expect(sleepCalls).toEqual([15_000, 30_000, 45_000, 60_000, 60_000]);

    const alwaysFail = vi
      .fn<(texts: string[]) => Promise<number[][]>>()
      .mockRejectedValue(serializedGenAi429);
    await expect(
      embedBatchWithRetry(alwaysFail, ['chunk'], async () => {}),
    ).rejects.toThrow();
    expect(alwaysFail).toHaveBeenCalledTimes(6);
  });

  it('formats raw Google API JSON errors into clean human-readable messages', () => {
    const raw429 = new Error(
      'got status: 429 Too Many Requests. {"error":{"code":429,"message":"You exceeded your current quota","status":"RESOURCE_EXHAUSTED"}}',
    );
    expect(formatGeminiErrorMessage(raw429)).toBe(
      'Gemini API embedding quota exceeded. Please try again in a minute or use a smaller repository.',
    );

    const raw503 = new Error(
      '{"error":{"code":503,"message":"The service is currently unavailable","status":"UNAVAILABLE"}}',
    );
    expect(formatGeminiErrorMessage(raw503)).toBe(
      'Gemini embedding service is temporarily unavailable. Please try again shortly.',
    );

    const rawAuth = new Error(
      '{"error":{"code":403,"message":"API key not valid","status":"PERMISSION_DENIED"}}',
    );
    expect(formatGeminiErrorMessage(rawAuth)).toBe(
      'Gemini API authentication failed. Please check your GEMINI_API_KEY configuration.',
    );

    const genericJson = new Error(
      '{"error":{"code":500,"message":"Temporary backend issue","status":"INTERNAL"}}',
    );
    expect(formatGeminiErrorMessage(genericJson)).toBe(
      'Temporary backend issue',
    );
  });
});
