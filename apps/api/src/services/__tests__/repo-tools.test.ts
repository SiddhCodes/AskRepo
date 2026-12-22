import { describe, expect, it } from 'vitest';
import type { FileTreeEntry } from '@askrepo/shared';
import type { Pinecone } from '@askrepo/shared/db';
import {
  executeListFilesTool,
  executeReadFileTool,
  reconstructFileFromChunks,
} from '../repo-tools.js';

function createMockPineconeForFile(
  records: Record<
    string,
    {
      filePath: string;
      language: string;
      startLine: number;
      endLine: number;
      chunkType: string;
      content: string;
    }
  >,
): Pinecone {
  const ids = Object.keys(records);
  return {
    index: () => ({
      namespace: () => ({
        listPaginated: async () => ({
          vectors: ids.map((id) => ({ id })),
        }),
        fetch: async ({ ids: requestedIds }: { ids: string[] }) => ({
          records: Object.fromEntries(
            requestedIds
              .filter((id) => records[id])
              .map((id) => [id, { metadata: records[id] }]),
          ),
        }),
      }),
    }),
  } as unknown as Pinecone;
}

describe('repo-tools', () => {
  const fileTree: FileTreeEntry[] = [
    { path: 'src/index.ts', size: 120, language: 'typescript' },
    { path: 'src/routes/health.ts', size: 80, language: 'typescript' },
    { path: 'README.md', size: 40, language: 'markdown' },
  ];

  it('reconstructs file lines and slices ranges with 1-based prefixes', async () => {
    const pinecone = createMockPineconeForFile({
      c1: {
        filePath: 'src/index.ts',
        language: 'typescript',
        startLine: 1,
        endLine: 3,
        chunkType: 'module',
        content: 'import a from "./a";\n\nexport const x = 1;',
      },
      c2: {
        filePath: 'src/index.ts',
        language: 'typescript',
        startLine: 5,
        endLine: 6,
        chunkType: 'function',
        content: 'export function run() {\n  return x;\n}',
      },
    });

    const reconstructed = await reconstructFileFromChunks(
      pinecone,
      'askrepo-chunks',
      'repo-1234',
      'src/index.ts',
    );
    expect(reconstructed?.totalLines).toBe(7);

    const readRes = await executeReadFileTool(
      pinecone,
      'askrepo-chunks',
      'repo-1234',
      fileTree,
      { filePath: '/src/index.ts', startLine: 3, endLine: 6 },
      2,
    );

    expect(readRes).toMatchObject({
      filePath: 'src/index.ts',
      startLine: 3,
      endLine: 4,
      truncated: true,
    });
    expect(readRes['content']).toBe('3 | export const x = 1;\n4 | ');
  });

  it('suggests matching paths when a file is missing and filters listFiles by directory', async () => {
    const emptyPinecone = createMockPineconeForFile({});

    const missingRes = await executeReadFileTool(
      emptyPinecone,
      'askrepo-chunks',
      'repo-1234',
      fileTree,
      { filePath: 'routes/health.ts' },
    );
    expect(missingRes['similarFiles']).toEqual(['src/routes/health.ts']);

    const listRes = executeListFilesTool(fileTree, { directory: './src/routes/' });
    expect(listRes).toMatchObject({
      directory: 'src/routes',
      totalMatching: 1,
      truncated: false,
    });
  });
});
