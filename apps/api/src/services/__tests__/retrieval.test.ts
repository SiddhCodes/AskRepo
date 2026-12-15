import { describe, expect, it } from 'vitest';
import {
  extractKeywordTokens,
  mergeWithRrf,
  type RetrievedCodeChunk,
} from '../retrieval.js';

function makeChunk(
  id: string,
  filePath: string,
  startLine = 1,
): RetrievedCodeChunk {
  return {
    id,
    repoId: 'repo-1',
    filePath,
    language: 'typescript',
    startLine,
    endLine: startLine + 10,
    chunkType: 'function',
    content: `export function fn_${id}() {}`,
  };
}

describe('retrieval RRF merger', () => {
  it('merges vector and keyword results using RRF (k=60), boosts overlapping items, and deduplicates', () => {
    const vectorResults = [
      makeChunk('chunk-a', 'src/a.ts', 1), // rank 1 -> 1/61
      makeChunk('chunk-b', 'src/b.ts', 1), // rank 2 -> 1/62
      makeChunk('chunk-c', 'src/c.ts', 1), // rank 3 -> 1/63
    ];

    const keywordResults = [
      makeChunk('chunk-d', 'src/d.ts', 1), // rank 1 -> 1/61
      makeChunk('chunk-c', 'src/c.ts', 1), // rank 2 -> 1/62 (total: 1/63 + 1/62)
      makeChunk('chunk-a', 'src/a.ts', 1), // rank 3 -> 1/63 (total: 1/61 + 1/63)
    ];

    const merged = mergeWithRrf(vectorResults, keywordResults, {
      k: 60,
      topN: 8,
    });

    expect(merged).toHaveLength(4);
    expect(merged[0]?.id).toBe('chunk-a');
    expect(merged[1]?.id).toBe('chunk-c');

    expect(merged[0]?.vectorRank).toBe(1);
    expect(merged[0]?.keywordRank).toBe(3);
    expect(merged[0]?.rrfScore).toBeCloseTo(1 / 61 + 1 / 63, 10);

    expect(merged[1]?.vectorRank).toBe(3);
    expect(merged[1]?.keywordRank).toBe(2);
    expect(merged[1]?.rrfScore).toBeCloseTo(1 / 63 + 1 / 62, 10);
  });

  it('respects topN limit when merging larger ranked lists', () => {
    const vectorResults = Array.from({ length: 12 }, (_, idx) =>
      makeChunk(`v-${idx}`, `src/v${idx}.ts`),
    );
    const keywordResults = Array.from({ length: 12 }, (_, idx) =>
      makeChunk(`k-${idx}`, `src/k${idx}.ts`),
    );

    const merged = mergeWithRrf(vectorResults, keywordResults, {
      k: 60,
      topN: 8,
    });

    expect(merged).toHaveLength(8);
  });

  it('handles empty result lists cleanly', () => {
    expect(mergeWithRrf([], [])).toEqual([]);
    const onlyKeyword = [makeChunk('k-1', 'src/k.ts')];
    const merged = mergeWithRrf([], onlyKeyword);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.keywordRank).toBe(1);
    expect(merged[0]?.vectorRank).toBeUndefined();
  });

  it('extracts meaningful code tokens for keyword matching', () => {
    const tokens = extractKeywordTokens(
      'How does processIngestionJob handle /api/health and RepoModel?',
    );
    expect(tokens).toContain('processIngestionJob');
    expect(tokens).toContain('/api/health');
    expect(tokens).toContain('RepoModel');
    expect(tokens).not.toContain('How');
    expect(tokens).not.toContain('does');
  });
});
