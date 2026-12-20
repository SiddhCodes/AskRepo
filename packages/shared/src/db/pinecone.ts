import { createHash } from 'node:crypto';
import {
  Pinecone,
  type Index,
  type PineconeRecord,
} from '@pinecone-database/pinecone';
export type { Pinecone } from '@pinecone-database/pinecone';
import {
  EMBEDDING_DIMENSIONS,
  PINECONE_UPSERT_BATCH_SIZE,
} from '../constants.js';
import type { ServiceHealth } from '../schemas.js';
import {
  buildChunkSparseVector,
  buildQuerySparseVector,
  normalizeVector,
} from './sparse-encoder.js';
import type {
  CodeChunkMetadata,
  CodeChunkUploadInput,
  RetrievedCodeChunk,
} from './types.js';

// Keep each vector's metadata safely under Pinecone's 40 KB per-record limit.
const MAX_METADATA_CONTENT_BYTES = 34_000;
// Keep each upsert request safely under Pinecone's 2 MB HTTP body limit.
const MAX_UPSERT_BATCH_BYTES = 1_500_000;
const ZERO_DENSE_VECTOR = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);

interface IndexCapability {
  metric: string;
  supportsSparse: boolean;
}

const capabilityCache = new WeakMap<Pinecone, Map<string, IndexCapability>>();

/**
 * Creates a configured Pinecone SDK client.
 */
export function createPineconeClient(apiKey: string): Pinecone {
  return new Pinecone({ apiKey });
}

/**
 * Returns a typed handle for the AskRepo Pinecone index.
 */
export function getPineconeIndex(
  client: Pinecone,
  indexName: string,
): Index<CodeChunkMetadata> {
  return client.index<CodeChunkMetadata>({ name: indexName });
}

/**
 * Checks whether the target Pinecone index supports sparse vectors (`dotproduct`).
 * Result is cached per client and index name so queries do not hit the control plane repeatedly.
 */
export async function getPineconeIndexCapability(
  client: Pinecone,
  indexName: string,
): Promise<IndexCapability> {
  let perClient = capabilityCache.get(client);
  if (!perClient) {
    perClient = new Map<string, IndexCapability>();
    capabilityCache.set(client, perClient);
  }

  const cached = perClient.get(indexName);
  if (cached) {
    return cached;
  }

  try {
    const model = await client.indexes.describe(indexName);
    const valuesField = model.schema?.fields?.['_values'];
    const sparseField = model.schema?.fields?.['_sparse_values'];

    const metric =
      valuesField && 'metric' in valuesField && typeof valuesField.metric === 'string'
        ? valuesField.metric
        : (model.metric ?? 'dotproduct');

    // Sparse vectors require the `dotproduct` metric (and a sparse field if schema-typed).
    const supportsSparse =
      metric === 'dotproduct' &&
      (sparseField !== undefined || valuesField === undefined);

    const capability: IndexCapability = { metric, supportsSparse };
    perClient.set(indexName, capability);
    return capability;
  } catch {
    // Fall back safely to dense-only if control-plane describe fails temporarily.
    return { metric: 'dotproduct', supportsSparse: false };
  }
}

/**
 * Verifies Pinecone connectivity and measures latency for `/api/health`.
 */
export async function pingPinecone(
  client: Pinecone,
  indexName: string,
): Promise<ServiceHealth> {
  const startedAt = performance.now();
  try {
    await getPineconeIndex(client, indexName).describeIndexStats();
    return {
      status: 'up',
      latencyMs: Math.round(performance.now() - startedAt),
    };
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Math.round(performance.now() - startedAt),
      error: err instanceof Error ? err.message : 'Unknown Pinecone health check error',
    };
  }
}

/**
 * Creates a short, fixed-length prefix from a file path so all chunks of the
 * same file can be listed quickly via `listPaginated({ prefix })`.
 */
export function buildChunkFilePrefix(filePath: string): string {
  const hash = createHash('sha256').update(filePath).digest('hex').slice(0, 16);
  return `${hash}#`;
}

/**
 * Builds a deterministic ASCII vector ID scoped to a file path and line number.
 */
export function buildChunkVectorId(
  filePath: string,
  startLine: number,
  chunkIndex: number,
): string {
  const prefix = buildChunkFilePrefix(filePath);
  const paddedLine = String(Math.max(1, startLine)).padStart(6, '0');
  const paddedIndex = String(chunkIndex).padStart(5, '0');
  return `${prefix}${paddedLine}#${paddedIndex}`;
}

function clampMetadataContent(content: string): string {
  if (Buffer.byteLength(content, 'utf8') <= MAX_METADATA_CONTENT_BYTES) {
    return content;
  }

  // Trim safely to stay under Pinecone's 40 KB metadata limit.
  const suffix = '\n... [truncated]';
  let slice = content.slice(0, MAX_METADATA_CONTENT_BYTES - suffix.length);
  while (Buffer.byteLength(slice, 'utf8') > MAX_METADATA_CONTENT_BYTES - suffix.length) {
    slice = slice.slice(0, Math.floor(slice.length * 0.9));
  }
  return `${slice}${suffix}`;
}

function isPineconeNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const name = (err as { name?: unknown }).name;
  const message = (err as { message?: unknown }).message;
  return (
    name === 'PineconeNotFoundError' ||
    (typeof message === 'string' &&
      (message.includes('404') || message.toLowerCase().includes('not found')))
  );
}

/**
 * Uploads a repository's code chunks into its dedicated Pinecone namespace (`repoId`).
 * Automatically splits requests to respect both record-count and 2 MB payload limits.
 */
export async function upsertCodeChunks(params: {
  client: Pinecone;
  indexName: string;
  repoId: string;
  chunks: readonly CodeChunkUploadInput[];
  batchSize?: number;
}): Promise<void> {
  if (params.chunks.length === 0) {
    return;
  }

  const index = getPineconeIndex(params.client, params.indexName).namespace(
    params.repoId,
  );
  const { metric, supportsSparse } = await getPineconeIndexCapability(
    params.client,
    params.indexName,
  );
  const shouldNormalize = metric === 'dotproduct';
  const maxBatchSize = Math.max(
    1,
    Math.min(1000, params.batchSize ?? PINECONE_UPSERT_BATCH_SIZE),
  );

  const records: Array<PineconeRecord<CodeChunkMetadata>> = params.chunks.map(
    (chunk, idx) => {
      const safeContent = clampMetadataContent(chunk.content);
      const values = shouldNormalize
        ? normalizeVector(chunk.embedding)
        : chunk.embedding;

      const record: PineconeRecord<CodeChunkMetadata> = {
        id: buildChunkVectorId(chunk.filePath, chunk.startLine, idx),
        values,
        metadata: {
          repoId: params.repoId,
          filePath: chunk.filePath,
          language: chunk.language,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          chunkType: chunk.chunkType,
          content: safeContent,
          ...(chunk.symbolName ? { symbolName: chunk.symbolName } : {}),
        },
      };

      if (supportsSparse) {
        const sparse = buildChunkSparseVector({
          symbolName: chunk.symbolName,
          filePath: chunk.filePath,
          content: safeContent,
        });
        if (sparse.indices.length > 0) {
          record.sparseValues = sparse;
        }
      }

      return record;
    },
  );

  let currentBatch: Array<PineconeRecord<CodeChunkMetadata>> = [];
  let currentBytes = 0;

  for (const record of records) {
    const estimatedBytes =
      Buffer.byteLength(record.metadata?.content ?? '', 'utf8') +
      EMBEDDING_DIMENSIONS * 8 +
      1024;

    const wouldExceedCount = currentBatch.length >= maxBatchSize;
    const wouldExceedBytes =
      currentBatch.length > 0 && currentBytes + estimatedBytes > MAX_UPSERT_BATCH_BYTES;

    if (wouldExceedCount || wouldExceedBytes) {
      await index.upsert({ records: currentBatch });
      currentBatch = [];
      currentBytes = 0;
    }

    currentBatch.push(record);
    currentBytes += estimatedBytes;
  }

  if (currentBatch.length > 0) {
    await index.upsert({ records: currentBatch });
  }
}

/**
 * Deletes every vector stored for a repository by clearing its Pinecone namespace.
 * Ignores "not found" errors if the repo had no uploaded chunks yet.
 */
export async function deleteRepoChunks(
  client: Pinecone,
  indexName: string,
  repoId: string,
): Promise<void> {
  try {
    await getPineconeIndex(client, indexName).namespace(repoId).deleteAll();
  } catch (err) {
    if (!isPineconeNotFoundError(err)) {
      throw err;
    }
  }
}

function mapMatchToRetrievedChunk(
  id: string,
  repoId: string,
  metadata?: Partial<CodeChunkMetadata>,
): RetrievedCodeChunk | null {
  if (
    !metadata ||
    typeof metadata.filePath !== 'string' ||
    typeof metadata.language !== 'string' ||
    typeof metadata.startLine !== 'number' ||
    typeof metadata.endLine !== 'number' ||
    typeof metadata.chunkType !== 'string' ||
    typeof metadata.content !== 'string'
  ) {
    return null;
  }

  return {
    id,
    repoId: metadata.repoId ?? repoId,
    filePath: metadata.filePath,
    language: metadata.language,
    startLine: metadata.startLine,
    endLine: metadata.endLine,
    ...(metadata.symbolName ? { symbolName: metadata.symbolName } : {}),
    chunkType: metadata.chunkType,
    content: metadata.content,
  };
}

/**
 * Performs semantic vector search inside a repository's Pinecone namespace.
 */
export async function queryDenseCodeChunks(params: {
  client: Pinecone;
  indexName: string;
  repoId: string;
  queryVector: number[];
  topK: number;
}): Promise<RetrievedCodeChunk[]> {
  const { metric } = await getPineconeIndexCapability(
    params.client,
    params.indexName,
  );
  const vector =
    metric === 'dotproduct'
      ? normalizeVector(params.queryVector)
      : params.queryVector;

  const response = await getPineconeIndex(params.client, params.indexName)
    .namespace(params.repoId)
    .query({
      vector,
      topK: params.topK,
      includeMetadata: true,
    });

  const results: RetrievedCodeChunk[] = [];
  for (const match of response.matches ?? []) {
    const mapped = mapMatchToRetrievedChunk(
      match.id,
      params.repoId,
      match.metadata,
    );
    if (mapped) {
      results.push(mapped);
    }
  }
  return results;
}

/**
 * Performs sparse keyword/identifier search inside a repository's Pinecone namespace.
 * Returns an empty array if the index does not support sparse vectors or the query has no tokens.
 */
export async function querySparseCodeChunks(params: {
  client: Pinecone;
  indexName: string;
  repoId: string;
  query: string;
  topK: number;
}): Promise<RetrievedCodeChunk[]> {
  const { supportsSparse } = await getPineconeIndexCapability(
    params.client,
    params.indexName,
  );
  if (!supportsSparse) {
    return [];
  }

  const sparseVector = buildQuerySparseVector(params.query);
  if (sparseVector.indices.length === 0) {
    return [];
  }

  const response = await getPineconeIndex(params.client, params.indexName)
    .namespace(params.repoId)
    .query({
      vector: ZERO_DENSE_VECTOR,
      sparseVector,
      topK: params.topK,
      includeMetadata: true,
    });

  const results: RetrievedCodeChunk[] = [];
  for (const match of response.matches ?? []) {
    // Only keep matches that actually shared at least one keyword token.
    if ((match.score ?? 0) <= 0) {
      continue;
    }
    const mapped = mapMatchToRetrievedChunk(
      match.id,
      params.repoId,
      match.metadata,
    );
    if (mapped) {
      results.push(mapped);
    }
  }
  return results;
}

/**
 * Fetches all stored chunks for a single file path so the API or AI tool can
 * reconstruct the full file with exact line numbers.
 */
export async function fetchFileChunks(
  client: Pinecone,
  indexName: string,
  repoId: string,
  filePath: string,
): Promise<RetrievedCodeChunk[]> {
  const namespace = getPineconeIndex(client, indexName).namespace(repoId);
  const prefix = buildChunkFilePrefix(filePath);
  const ids: string[] = [];
  let paginationToken: string | undefined;

  try {
    do {
      const page = await namespace.listPaginated({
        prefix,
        limit: 100,
        ...(paginationToken ? { paginationToken } : {}),
      });

      for (const item of page.vectors ?? []) {
        if (item.id) {
          ids.push(item.id);
        }
      }
      paginationToken = page.pagination?.next;
    } while (paginationToken);
  } catch (err) {
    if (isPineconeNotFoundError(err)) {
      return [];
    }
    throw err;
  }

  if (ids.length === 0) {
    return [];
  }

  const chunks: RetrievedCodeChunk[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const batchIds = ids.slice(i, i + 100);
    const fetched = await namespace.fetch({ ids: batchIds });
    for (const [id, record] of Object.entries(fetched.records ?? {})) {
      const mapped = mapMatchToRetrievedChunk(id, repoId, record.metadata);
      // Double-check exact filePath in case two different paths ever shared a hash prefix.
      if (mapped && mapped.filePath === filePath) {
        chunks.push(mapped);
      }
    }
  }

  chunks.sort((a, b) => {
    if (a.startLine !== b.startLine) {
      return a.startLine - b.startLine;
    }
    return a.endLine - b.endLine;
  });

  return chunks;
}

/**
 * Ensures the target Pinecone index exists with dense + sparse hybrid support (`dotproduct`),
 * creating a serverless managed index if missing and waiting until it is ready.
 */
export async function ensurePineconeIndex(params: {
  client: Pinecone;
  indexName: string;
  cloud: string;
  region: string;
}): Promise<'created' | 'exists'> {
  try {
    await params.client.indexes.describe(params.indexName);
    return 'exists';
  } catch (err) {
    if (!isPineconeNotFoundError(err)) {
      throw err;
    }
  }

  await params.client.indexes.create({
    name: params.indexName,
    deployment: {
      deploymentType: 'managed',
      cloud: params.cloud,
      region: params.region,
    },
    schema: {
      fields: {
        _values: {
          type: 'dense_vector',
          dimension: EMBEDDING_DIMENSIONS,
          metric: 'dotproduct',
        },
        _sparse_values: {
          type: 'sparse_vector',
        },
      },
    },
    waitUntilReady: true,
  });

  return 'created';
}
