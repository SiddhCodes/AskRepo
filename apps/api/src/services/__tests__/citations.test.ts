import { describe, expect, it } from 'vitest';
import { parseCitations } from '../citations.js';

describe('citations parser', () => {
  it('parses range and single-line inline citations accurately', () => {
    const markdown = [
      'The server boots in [apps/api/src/index.ts:L7-L54] and registers health checks at [apps/api/src/routes/health.route.ts:L9-L29].',
      'The port constant is exported on [packages/shared/src/env.ts:L19].',
    ].join('\n');

    expect(parseCitations(markdown)).toEqual([
      {
        filePath: 'apps/api/src/index.ts',
        startLine: 7,
        endLine: 54,
      },
      {
        filePath: 'apps/api/src/routes/health.route.ts',
        startLine: 9,
        endLine: 29,
      },
      {
        filePath: 'packages/shared/src/env.ts',
        startLine: 19,
        endLine: 19,
      },
    ]);
  });

  it('deduplicates repeated citations while preserving order', () => {
    const markdown =
      'See [src/a.ts:L10-L20], also [Dockerfile:L4], and again [src/a.ts:L10-L20].';

    expect(parseCitations(markdown)).toEqual([
      { filePath: 'src/a.ts', startLine: 10, endLine: 20 },
      { filePath: 'Dockerfile', startLine: 4, endLine: 4 },
    ]);
  });

  it('ignores invalid line numbers and non-citation bracket expressions', () => {
    const markdown = [
      'Check [Google](https://google.com) or [Note: L10] or [src/bad.ts:L0].',
      'Valid citation: [src/good.ts:L15-L12].',
    ].join('\n');

    expect(parseCitations(markdown)).toEqual([
      { filePath: 'src/good.ts', startLine: 15, endLine: 15 },
    ]);
  });
});
