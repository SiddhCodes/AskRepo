import { GoogleGenAI } from '@google/genai';
import { EMBEDDING_DIMENSIONS } from '@askrepo/shared';
import type { ExtractedCodeChunk } from './ast-chunker.js';

const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-001';
const CHARS_PER_TOKEN = 3.5;
const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_MAX_TOKENS_PER_BATCH = 30_000;
const DEFAULT_BATCH_DELAY_MS = 0;
const DEFAULT_EMBEDDING_CONCURRENCY = 3;
const DEFAULT_MAX_RETRIES = 5;
const MIN_RETRY_DELAY_MS = 15_000;
const RETRY_DELAY_BUFFER_MS = 2_000;
const RATE_LIMIT_BACKOFF_MS = [15_000, 30_000, 45_000, 60_000, 60_000] as const;
const TRANSIENT_BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 32_000] as const;

export type SleepFn = (ms: number) => Promise<void>;
export type EmbedTextsFn = (texts: string[]) => Promise<number[][]>;

const defaultSleep: SleepFn = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function formatChunkForEmbedding(chunk: ExtractedCodeChunk): string {
  const symbolLabel = chunk.symbolName ?? 'anonymous';
  const header = `File: ${chunk.filePath} | Lines: ${chunk.startLine}-${chunk.endLine} | Symbol: ${symbolLabel}`;
  return `${header}\n\n${chunk.content}`;
}

export function estimateTokenCount(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function truncateTextToTokenBudget(
  text: string,
  maxTokens: number,
): string {
  const maxChars = Math.max(1, Math.floor(maxTokens * CHARS_PER_TOKEN));
  if (text.length <= maxChars) {
    return text;
  }

  const suffix = '\n... [truncated]';
  if (maxChars <= suffix.length + 1) {
    return text.slice(0, maxChars);
  }
  return `${text.slice(0, maxChars - suffix.length)}${suffix}`;
}

export function buildTokenAwareBatches(
  inputs: readonly string[],
  options?: {
    maxBatchSize?: number;
    maxTokensPerBatch?: number;
  },
): string[][] {
  const maxBatchSize = Math.max(1, options?.maxBatchSize ?? DEFAULT_BATCH_SIZE);
  const maxTokensPerBatch = Math.max(
    1,
    options?.maxTokensPerBatch ?? DEFAULT_MAX_TOKENS_PER_BATCH,
  );

  const batches: string[][] = [];
  let currentBatch: string[] = [];
  let currentTokens = 0;

  for (const rawInput of inputs) {
    const safeInput = truncateTextToTokenBudget(rawInput, maxTokensPerBatch);
    const itemTokens = Math.min(
      maxTokensPerBatch,
      estimateTokenCount(safeInput),
    );

    const wouldExceedCount = currentBatch.length >= maxBatchSize;
    const wouldExceedTokens =
      currentBatch.length > 0 &&
      currentTokens + itemTokens > maxTokensPerBatch;

    if (wouldExceedCount || wouldExceedTokens) {
      batches.push(currentBatch);
      currentBatch = [];
      currentTokens = 0;
    }

    currentBatch.push(safeInput);
    currentTokens += itemTokens;
  }

  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  return batches;
}

function extractRawErrorText(err: unknown): string {
  if (typeof err === 'string') {
    return err;
  }
  if (err && typeof err === 'object') {
    const record = err as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof record['message'] === 'string' && record['message'].length > 0) {
      parts.push(record['message']);
    }
    if (record['cause'] !== undefined) {
      const causeText = extractRawErrorText(record['cause']);
      if (causeText) parts.push(causeText);
    }
    if (parts.length > 0) {
      return parts.join(' ');
    }
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return err === undefined || err === null ? '' : String(err);
}

function tryParseEmbeddedErrorJson(
  rawMessage: string,
): Record<string, unknown> | null {
  const jsonStart = rawMessage.indexOf('{');
  if (jsonStart === -1) {
    return null;
  }
  const candidate = rawMessage.slice(jsonStart);
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore non-JSON suffix
  }
  return null;
}

function getNumericErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const record = error as Record<string, unknown>;
  if (typeof record['status'] === 'number') {
    return record['status'];
  }
  if (typeof record['code'] === 'number') {
    return record['code'];
  }
  const nestedError = record['error'];
  if (nestedError && typeof nestedError === 'object') {
    const nestedRecord = nestedError as Record<string, unknown>;
    if (typeof nestedRecord['status'] === 'number') {
      return nestedRecord['status'];
    }
    if (typeof nestedRecord['code'] === 'number') {
      return nestedRecord['code'];
    }
  }
  return null;
}

export function isRateLimitError(error: unknown): boolean {
  if (getNumericErrorStatus(error) === 429) {
    return true;
  }

  const message = extractRawErrorText(error);
  const lower = message.toLowerCase();
  return (
    message.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit')
  );
}

export function isServiceUnavailableError(error: unknown): boolean {
  if (getNumericErrorStatus(error) === 503) {
    return true;
  }

  const message = extractRawErrorText(error);
  const lower = message.toLowerCase();
  return (
    message.includes('503') ||
    lower.includes('service unavailable') ||
    lower.includes('"status":"unavailable"') ||
    lower.includes('overloaded')
  );
}

export function isRetryableEmbeddingError(error: unknown): boolean {
  return isRateLimitError(error) || isServiceUnavailableError(error);
}

function parseDurationStringToMs(rawDuration: string): number | null {
  const match = /^([\d.]+)\s*(ms|s)$/i.exec(rawDuration.trim());
  if (!match || !match[1] || !match[2]) {
    return null;
  }
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return match[2].toLowerCase() === 'ms' ? Math.ceil(value) : Math.ceil(value * 1000);
}

export function parseGeminiRetryDelayMs(err: unknown): number | null {
  const rawMessage = extractRawErrorText(err);
  const parsedJson = tryParseEmbeddedErrorJson(rawMessage);

  if (parsedJson) {
    const inner =
      parsedJson['error'] && typeof parsedJson['error'] === 'object'
        ? (parsedJson['error'] as Record<string, unknown>)
        : parsedJson;
    const details = inner['details'];
    if (Array.isArray(details)) {
      for (const detail of details) {
        if (
          detail &&
          typeof detail === 'object' &&
          typeof (detail as Record<string, unknown>)['retryDelay'] === 'string'
        ) {
          const parsedMs = parseDurationStringToMs(
            (detail as Record<string, string>)['retryDelay'] ?? '',
          );
          if (parsedMs !== null) {
            return Math.max(MIN_RETRY_DELAY_MS, parsedMs + RETRY_DELAY_BUFFER_MS);
          }
        }
      }
    }
  }

  const regexMatches = [
    /retryDelay["']?\s*:\s*["']?([\d.]+\s*(?:ms|s))/i.exec(rawMessage),
    /retry in\s+([\d.]+\s*(?:ms|s))/i.exec(rawMessage),
  ];

  for (const match of regexMatches) {
    if (match?.[1]) {
      const parsedMs = parseDurationStringToMs(match[1]);
      if (parsedMs !== null) {
        return Math.max(MIN_RETRY_DELAY_MS, parsedMs + RETRY_DELAY_BUFFER_MS);
      }
    }
  }

  return null;
}

export function formatGeminiErrorMessage(err: unknown): string {
  if (isRateLimitError(err)) {
    return 'Gemini API embedding quota exceeded. Please try again in a minute or use a smaller repository.';
  }

  if (isServiceUnavailableError(err)) {
    return 'Gemini embedding service is temporarily unavailable. Please try again shortly.';
  }

  const rawMessage = extractRawErrorText(err);
  const parsedJson = tryParseEmbeddedErrorJson(rawMessage);

  if (parsedJson) {
    const inner =
      parsedJson['error'] && typeof parsedJson['error'] === 'object'
        ? (parsedJson['error'] as Record<string, unknown>)
        : parsedJson;

    const status = inner['status'];
    const code = inner['code'];
    const message =
      typeof inner['message'] === 'string' ? inner['message'].trim() : '';

    if (
      code === 401 ||
      code === 403 ||
      status === 'PERMISSION_DENIED' ||
      status === 'UNAUTHENTICATED' ||
      message.includes('API_KEY_INVALID')
    ) {
      return 'Gemini API authentication failed. Please check your GEMINI_API_KEY configuration.';
    }

    if (message.length > 0) {
      return message;
    }
  }

  if (rawMessage.trim().length > 0) {
    return rawMessage.trim();
  }

  return 'Unknown embedding error occurred.';
}

export async function embedBatchWithRetry(
  embedTexts: EmbedTextsFn,
  texts: string[],
  sleepFn: SleepFn = defaultSleep,
  maxRetries = DEFAULT_MAX_RETRIES,
): Promise<number[][]> {
  let retryCount = 0;

  while (true) {
    try {
      return await embedTexts(texts);
    } catch (err) {
      if (!isRetryableEmbeddingError(err) || retryCount >= maxRetries) {
        throw err;
      }

      const rateLimited = isRateLimitError(err);
      const schedule = rateLimited ? RATE_LIMIT_BACKOFF_MS : TRANSIENT_BACKOFF_MS;
      const scheduleIdx = Math.min(retryCount, schedule.length - 1);
      const baseDelay = schedule[scheduleIdx] ?? (rateLimited ? 60_000 : 32_000);
      const hintedDelay = parseGeminiRetryDelayMs(err);
      const waitMs = Math.max(baseDelay, hintedDelay ?? 0);

      retryCount++;
      await sleepFn(waitMs);
    }
  }
}

function createGeminiEmbedTextsFn(
  apiKey: string,
  model: string,
): EmbedTextsFn {
  const ai = new GoogleGenAI({ apiKey });

  return async (texts: string[]): Promise<number[][]> => {
    const response = await ai.models.embedContent({
      model,
      contents: texts,
      config: {
        taskType: 'RETRIEVAL_DOCUMENT',
        outputDimensionality: EMBEDDING_DIMENSIONS,
      },
    });

    const embeddings = response.embeddings;
    if (!embeddings || embeddings.length !== texts.length) {
      throw new Error(
        `Expected ${texts.length} embeddings from Gemini API, received ${embeddings?.length ?? 0}`,
      );
    }

    return embeddings.map((item, idx) => {
      const values = item.values;
      if (!values || values.length !== EMBEDDING_DIMENSIONS) {
        throw new Error(
          `Embedding at batch index ${idx} has ${values?.length ?? 0} dimensions (expected ${EMBEDDING_DIMENSIONS})`,
        );
      }
      return values;
    });
  };
}

export interface BatchProgressInfo {
  completedBatches: number;
  totalBatches: number;
  completedChunks: number;
  totalChunks: number;
}

export async function generateChunkEmbeddings(params: {
  apiKey: string;
  model?: string;
  chunks: readonly ExtractedCodeChunk[];
  batchSize?: number;
  maxTokensPerBatch?: number;
  batchDelayMs?: number;
  concurrency?: number;
  maxRetries?: number;
  onBatchProgress?: (info: BatchProgressInfo) => Promise<void> | void;
  embedTexts?: EmbedTextsFn;
  sleepFn?: SleepFn;
}): Promise<number[][]> {
  if (params.chunks.length === 0) {
    return [];
  }

  const model = params.model ?? DEFAULT_EMBEDDING_MODEL;
  const batchSize = params.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxTokensPerBatch =
    params.maxTokensPerBatch ?? DEFAULT_MAX_TOKENS_PER_BATCH;
  const batchDelayMs = params.batchDelayMs ?? DEFAULT_BATCH_DELAY_MS;
  const concurrency = Math.max(
    1,
    params.concurrency ?? DEFAULT_EMBEDDING_CONCURRENCY,
  );
  const maxRetries = params.maxRetries ?? DEFAULT_MAX_RETRIES;
  const sleepFn = params.sleepFn ?? defaultSleep;
  const embedTexts =
    params.embedTexts ?? createGeminiEmbedTextsFn(params.apiKey, model);

  const formattedInputs = params.chunks.map(formatChunkForEmbedding);
  const batches = buildTokenAwareBatches(formattedInputs, {
    maxBatchSize: batchSize,
    maxTokensPerBatch,
  });

  const totalChunks = params.chunks.length;
  const totalBatches = batches.length;
  const batchResults: number[][][] = new Array<number[][]>(totalBatches);

  let nextBatchIndex = 0;
  let completedBatches = 0;
  let completedChunks = 0;
  let progressChain: Promise<void> = Promise.resolve();

  const emitProgress = (info: BatchProgressInfo): Promise<void> => {
    if (!params.onBatchProgress) {
      return Promise.resolve();
    }
    const callback = params.onBatchProgress;
    progressChain = progressChain.then(() => Promise.resolve(callback(info)));
    return progressChain;
  };

  if (params.onBatchProgress) {
    await emitProgress({
      completedBatches: 0,
      totalBatches,
      completedChunks: 0,
      totalChunks,
    });
  }

  const workerCount = Math.min(concurrency, totalBatches);

  const runWorker = async (): Promise<void> => {
    while (true) {
      const currentIndex = nextBatchIndex++;
      if (currentIndex >= totalBatches) {
        return;
      }

      if (currentIndex > 0 && batchDelayMs > 0) {
        await sleepFn(batchDelayMs);
      }

      const batch = batches[currentIndex];
      if (!batch || batch.length === 0) {
        batchResults[currentIndex] = [];
        continue;
      }

      const vectors = await embedBatchWithRetry(
        embedTexts,
        batch,
        sleepFn,
        maxRetries,
      );
      batchResults[currentIndex] = vectors;
      completedBatches++;
      completedChunks += vectors.length;

      await emitProgress({
        completedBatches,
        totalBatches,
        completedChunks,
        totalChunks,
      });
    }
  };

  await Promise.all(
    Array.from({ length: workerCount }, () => runWorker()),
  );
  await progressChain;

  return batchResults.flat();
}
