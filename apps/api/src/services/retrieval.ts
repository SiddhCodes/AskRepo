import { GoogleGenAI } from '@google/genai';
import {
  EMBEDDING_DIMENSIONS,
  VECTOR_INDEX_NAME,
  type ChunkType,
} from '@askrepo/shared';
import { CodeChunkModel, mongoose } from '@askrepo/shared/db';

const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-001';
const DEFAULT_VECTOR_NUM_CANDIDATES = 100;
const DEFAULT_SEARCH_LIMIT_PER_SOURCE = 15;
const DEFAULT_RRF_K = 60;
const DEFAULT_TOP_K = 8;

export interface RetrievedCodeChunk {
  id: string;
  repoId: string;
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
  symbolName?: string;
  chunkType: ChunkType;
  content: string;
}

export interface RankedCodeChunk extends RetrievedCodeChunk {
  rrfScore: number;
  vectorRank?: number;
  keywordRank?: number;
}

interface RawChunkRow {
  _id: mongoose.Types.ObjectId;
  repoId: mongoose.Types.ObjectId;
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
  symbolName?: string;
  chunkType: ChunkType;
  content: string;
}

function mapRawChunk(row: RawChunkRow): RetrievedCodeChunk {
  return {
    id: row._id.toString(),
    repoId: row.repoId.toString(),
    filePath: row.filePath,
    language: row.language,
    startLine: row.startLine,
    endLine: row.endLine,
    ...(row.symbolName ? { symbolName: row.symbolName } : {}),
    chunkType: row.chunkType,
    content: row.content,
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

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
]);

export function extractKeywordTokens(query: string): string[] {
  const rawTokens = query
    .split(/[\s,?;:()[\]{}"'`]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t.toLowerCase()));

  return Array.from(new Set(rawTokens)).slice(0, 8);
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

export async function vectorSearchChunks(
  repoObjectId: mongoose.Types.ObjectId,
  queryVector: number[],
  limit = DEFAULT_SEARCH_LIMIT_PER_SOURCE,
  numCandidates = DEFAULT_VECTOR_NUM_CANDIDATES,
): Promise<RetrievedCodeChunk[]> {
  const rows = await CodeChunkModel.aggregate<RawChunkRow>([
    {
      $vectorSearch: {
        index: VECTOR_INDEX_NAME,
        path: 'embedding',
        queryVector,
        numCandidates,
        limit,
        filter: { repoId: repoObjectId },
      },
    },
    {
      $project: {
        _id: 1,
        repoId: 1,
        filePath: 1,
        language: 1,
        startLine: 1,
        endLine: 1,
        symbolName: 1,
        chunkType: 1,
        content: 1,
      },
    },
  ]);

  return rows.map(mapRawChunk);
}

export async function keywordSearchChunks(
  repoObjectId: mongoose.Types.ObjectId,
  query: string,
  limit = DEFAULT_SEARCH_LIMIT_PER_SOURCE,
): Promise<RetrievedCodeChunk[]> {
  const tokens = extractKeywordTokens(query);

  const textQueryPromise = CodeChunkModel.find(
    {
      repoId: repoObjectId,
      $text: { $search: query },
    },
    {
      embedding: 0,
      score: { $meta: 'textScore' },
    },
  )
    .sort({ score: { $meta: 'textScore' } })
    .limit(limit)
    .lean<RawChunkRow[]>();

  const regexQueryPromise =
    tokens.length > 0
      ? CodeChunkModel.find(
          {
            repoId: repoObjectId,
            $or: tokens.flatMap((token) => {
              const rx = new RegExp(escapeRegex(token), 'i');
              return [
                { symbolName: rx },
                { filePath: rx },
                { content: rx },
              ];
            }),
          },
          { embedding: 0 },
        )
          .limit(limit)
          .lean<RawChunkRow[]>()
      : Promise.resolve<RawChunkRow[]>([]);

  const [textRows, regexRows] = await Promise.all([
    textQueryPromise,
    regexQueryPromise,
  ]);

  const combined = new Map<string, RetrievedCodeChunk>();
  for (const row of textRows) {
    const mapped = mapRawChunk(row);
    combined.set(mapped.id, mapped);
  }
  for (const row of regexRows) {
    if (combined.size >= limit) {
      break;
    }
    const mapped = mapRawChunk(row);
    if (!combined.has(mapped.id)) {
      combined.set(mapped.id, mapped);
    }
  }

  return Array.from(combined.values()).slice(0, limit);
}

export async function retrieveRelevantChunks(params: {
  apiKey: string;
  repoId: string;
  query: string;
  embeddingModel?: string;
  topK?: number;
  searchLimit?: number;
  numCandidates?: number;
  rrfK?: number;
}): Promise<RankedCodeChunk[]> {
  const searchLimit = params.searchLimit ?? DEFAULT_SEARCH_LIMIT_PER_SOURCE;
  const numCandidates = params.numCandidates ?? DEFAULT_VECTOR_NUM_CANDIDATES;
  const rrfK = params.rrfK ?? DEFAULT_RRF_K;
  const topK = params.topK ?? DEFAULT_TOP_K;

  const repoObjectId = new mongoose.Types.ObjectId(params.repoId);
  const queryVector = await embedQuery(
    params.apiKey,
    params.query,
    params.embeddingModel ?? DEFAULT_EMBEDDING_MODEL,
  );

  const [vectorResults, keywordResults] = await Promise.all([
    vectorSearchChunks(repoObjectId, queryVector, searchLimit, numCandidates),
    keywordSearchChunks(repoObjectId, params.query, searchLimit),
  ]);

  return mergeWithRrf(vectorResults, keywordResults, {
    k: rrfK,
    topN: topK,
  });
}
