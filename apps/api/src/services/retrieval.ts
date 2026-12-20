import { GoogleGenAI } from '@google/genai';
import { EMBEDDING_DIMENSIONS } from '@askrepo/shared';
import {
  extractKeywordTokens,
  queryDenseCodeChunks,
  querySparseCodeChunks,
  type Pinecone,
  type RetrievedCodeChunk,
} from '@askrepo/shared/db';

export { extractKeywordTokens, type RetrievedCodeChunk };

const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-001';
const DEFAULT_SEARCH_LIMIT_PER_SOURCE = 15;
const DEFAULT_RRF_K = 60;
const DEFAULT_TOP_K = 8;

export interface RankedCodeChunk extends RetrievedCodeChunk {
  rrfScore: number;
  vectorRank?: number;
  keywordRank?: number;
}

export function mergeWithRrf(
  vectorResults: readonly RetrievedCodeChunk[],
  keywordResults: readonly RetrievedCodeChunk[],
  options?: { k?: number; topN?: number },
): RankedCodeChunk[] {
  const k = options?.k ?? DEFAULT_RRF_K;
  const topN = options?.topN ?? DEFAULT_TOP_K;

  const fused = new Map<string, RankedCodeChunk>();

  vectorResults.forEach((chunk, idx) => {
    const rank = idx + 1;
    const score = 1 / (k + rank);
    const existing = fused.get(chunk.id);
    if (existing) {
      existing.rrfScore += score;
      existing.vectorRank = rank;
    } else {
      fused.set(chunk.id, {
        ...chunk,
        rrfScore: score,
        vectorRank: rank,
      });
    }
  });

  keywordResults.forEach((chunk, idx) => {
    const rank = idx + 1;
    const score = 1 / (k + rank);
    const existing = fused.get(chunk.id);
    if (existing) {
      existing.rrfScore += score;
      existing.keywordRank = rank;
    } else {
      fused.set(chunk.id, {
        ...chunk,
        rrfScore: score,
        keywordRank: rank,
      });
    }
  });

  return Array.from(fused.values())
    .sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) {
        return b.rrfScore - a.rrfScore;
      }
      const bestRankA = Math.min(
        a.vectorRank ?? Number.MAX_SAFE_INTEGER,
        a.keywordRank ?? Number.MAX_SAFE_INTEGER,
      );
      const bestRankB = Math.min(
        b.vectorRank ?? Number.MAX_SAFE_INTEGER,
        b.keywordRank ?? Number.MAX_SAFE_INTEGER,
      );
      if (bestRankA !== bestRankB) {
        return bestRankA - bestRankB;
      }
      if (a.filePath !== b.filePath) {
        return a.filePath.localeCompare(b.filePath);
      }
      return a.startLine - b.startLine;
    })
    .slice(0, topN);
}

export async function embedQuery(
  apiKey: string,
  query: string,
  embeddingModel = DEFAULT_EMBEDDING_MODEL,
): Promise<number[]> {
  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.embedContent({
    model: embeddingModel,
    contents: query,
    config: {
      taskType: 'RETRIEVAL_QUERY',
      outputDimensionality: EMBEDDING_DIMENSIONS,
    },
  });

  const vector = response.embeddings?.[0]?.values;
  if (!vector || vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Failed to generate ${EMBEDDING_DIMENSIONS}-dim query embedding`,
    );
  }
  return vector;
}

export async function retrieveRelevantChunks(params: {
  apiKey: string;
  pinecone: Pinecone;
  pineconeIndexName: string;
  repoId: string;
  query: string;
  embeddingModel?: string;
  topK?: number;
  searchLimit?: number;
  rrfK?: number;
}): Promise<RankedCodeChunk[]> {
  const searchLimit = params.searchLimit ?? DEFAULT_SEARCH_LIMIT_PER_SOURCE;
  const rrfK = params.rrfK ?? DEFAULT_RRF_K;
  const topK = params.topK ?? DEFAULT_TOP_K;

  const queryVector = await embedQuery(
    params.apiKey,
    params.query,
    params.embeddingModel ?? DEFAULT_EMBEDDING_MODEL,
  );

  const [vectorResults, keywordResults] = await Promise.all([
    queryDenseCodeChunks({
      client: params.pinecone,
      indexName: params.pineconeIndexName,
      repoId: params.repoId,
      queryVector,
      topK: searchLimit,
    }),
    querySparseCodeChunks({
      client: params.pinecone,
      indexName: params.pineconeIndexName,
      repoId: params.repoId,
      query: params.query,
      topK: searchLimit,
    }),
  ]);

  return mergeWithRrf(vectorResults, keywordResults, {
    k: rrfK,
    topN: topK,
  });
}
