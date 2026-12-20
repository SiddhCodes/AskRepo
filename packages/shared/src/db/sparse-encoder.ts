import type { RecordSparseValues } from '@pinecone-database/pinecone';

/**
 * Utilities for vector normalization and lightweight sparse keyword encoding.
 *
 * Why this exists:
 * - Dense embeddings capture semantic meaning ("how does auth work?").
 * - Sparse vectors capture exact code identifiers ("processIngestionJob", "/api/health").
 * - Combining both inside a Pinecone `dotproduct` index gives true hybrid search.
 */

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'where',
  'when',
  'what',
  'how',
  'why',
  'does',
  'are',
  'was',
  'were',
  'have',
  'has',
  'had',
  'can',
  'could',
  'should',
  'would',
  'into',
  'about',
  'which',
  'return',
  'const',
  'let',
  'var',
  'function',
  'import',
  'export',
  'async',
  'await',
  'true',
  'false',
  'null',
  'undefined',
]);

const MAX_SPARSE_TERMS_PER_CHUNK = 256;

/**
 * Scales a dense vector to unit length (L2 norm = 1).
 * For unit vectors, dot product equals cosine similarity, which lets us use
 * Pinecone's `dotproduct` metric for both dense semantic search and sparse keyword search.
 */
export function normalizeVector(vector: readonly number[]): number[] {
  let sumSquares = 0;
  for (const value of vector) {
    sumSquares += value * value;
  }
  if (sumSquares === 0) {
    return [...vector];
  }
  const magnitude = Math.sqrt(sumSquares);
  return vector.map((value) => value / magnitude);
}

/**
 * Extracts meaningful code and path tokens from a user query for keyword matching.
 * Preserves compound identifiers like `processIngestionJob` and routes like `/api/health`.
 */
export function extractKeywordTokens(query: string): string[] {
  const rawTokens = query
    .split(/[\s,?;:()[\]{}"'`]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t.toLowerCase()));

  return Array.from(new Set(rawTokens)).slice(0, 8);
}

/**
 * Splits text into lowercase searchable terms, breaking camelCase and snake_case
 * identifiers while also keeping the full identifier for exact matches.
 */
function tokenizeForSparseVector(text: string): string[] {
  if (!text) {
    return [];
  }

  const terms: string[] = [];
  const rawParts = text.split(/[\s,?;:()[\]{}"'`<>=!+*&|^~]+/);

  for (const part of rawParts) {
    const cleaned = part.trim();
    if (cleaned.length < 2) {
      continue;
    }

    const lowerFull = cleaned.toLowerCase();
    if (!STOP_WORDS.has(lowerFull)) {
      terms.push(lowerFull);
    }

    // Break camelCase (e.g., `processIngestionJob` -> `process`, `ingestion`, `job`)
    // and delimiters like `/`, `.`, `_`, `-` into sub-tokens.
    const subParts = cleaned
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(/[/_.\-\s]+/);

    if (subParts.length > 1) {
      for (const sub of subParts) {
        const lowerSub = sub.trim().toLowerCase();
        if (lowerSub.length >= 2 && !STOP_WORDS.has(lowerSub)) {
          terms.push(lowerSub);
        }
      }
    }
  }

  return terms;
}

/**
 * Hashes a string token to a deterministic 32-bit unsigned integer (FNV-1a).
 * Pinecone uses unsigned 32-bit integers as sparse vector dimension indices.
 */
function hashTokenToIndex(token: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function addWeightedTerms(
  weightsByIndex: Map<number, number>,
  text: string,
  fieldWeight: number,
  useSublinearTf: boolean,
): void {
  const tokens = tokenizeForSparseVector(text);
  if (tokens.length === 0) {
    return;
  }

  const counts = new Map<number, number>();
  for (const token of tokens) {
    const index = hashTokenToIndex(token);
    counts.set(index, (counts.get(index) ?? 0) + 1);
  }

  for (const [index, count] of counts.entries()) {
    const tf = useSublinearTf ? 1 + Math.log1p(count) : count;
    weightsByIndex.set(index, (weightsByIndex.get(index) ?? 0) + tf * fieldWeight);
  }
}

function finalizeSparseVector(
  weightsByIndex: Map<number, number>,
  maxTerms: number,
): RecordSparseValues {
  if (weightsByIndex.size === 0) {
    return { indices: [], values: [] };
  }

  // Keep the highest-weighted terms and sort ascending by index (required for clean sparse vectors).
  const topEntries = Array.from(weightsByIndex.entries())
    .filter(([, weight]) => weight > 0 && Number.isFinite(weight))
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxTerms)
    .sort((a, b) => a[0] - b[0]);

  return {
    indices: topEntries.map(([index]) => index),
    values: topEntries.map(([, weight]) => Number(weight.toFixed(4))),
  };
}

/**
 * Builds a sparse keyword vector for a code chunk.
 * Symbol names and file paths are weighted higher than body text, mirroring
 * classic code search relevance.
 */
export function buildChunkSparseVector(chunk: {
  symbolName?: string;
  filePath: string;
  content: string;
}): RecordSparseValues {
  const weights = new Map<number, number>();

  if (chunk.symbolName) {
    addWeightedTerms(weights, chunk.symbolName, 10, false);
  }
  addWeightedTerms(weights, chunk.filePath, 5, false);
  addWeightedTerms(weights, chunk.content, 1, true);

  return finalizeSparseVector(weights, MAX_SPARSE_TERMS_PER_CHUNK);
}

/**
 * Builds a sparse keyword vector for a user's search question.
 */
export function buildQuerySparseVector(query: string): RecordSparseValues {
  const weights = new Map<number, number>();

  // Give slightly higher weight to extracted identifier/path tokens.
  const identifierTokens = extractKeywordTokens(query);
  for (const token of identifierTokens) {
    const idx = hashTokenToIndex(token.toLowerCase());
    weights.set(idx, (weights.get(idx) ?? 0) + 2);
  }

  addWeightedTerms(weights, query, 1, false);
  return finalizeSparseVector(weights, 64);
}
