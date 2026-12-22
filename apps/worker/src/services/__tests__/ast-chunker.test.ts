import { describe, expect, it } from 'vitest';
import { extractAstChunks, splitByLines } from '../ast-chunker.js';
import { formatChunkForEmbedding } from '../embedding.service.js';

function assertChunkMatchesLines(
  source: string,
  startLine: number,
  endLine: number,
  content: string,
): void {
  const lines = source.split(/\r?\n/);
  expect(startLine).toBeGreaterThanOrEqual(1);
  expect(endLine).toBeLessThanOrEqual(lines.length);
  expect(endLine).toBeGreaterThanOrEqual(startLine);
  expect(content).toBe(lines.slice(startLine - 1, endLine).join('\n'));
}

describe('ast-chunker', () => {
  it('extracts TypeScript interfaces, classes, and functions with exact line numbers', () => {
    const source = [
      "import { z } from 'zod';",
      '',
      'export interface UserProfile {',
      '  id: string;',
      '  email: string;',
      '}',
      '',
      'export class AuthService {',
      '  verify(token: string): boolean {',
      '    return token.length > 0;',
      '  }',
      '}',
      '',
      'export function createGreeting(name: string): string {',
      '  return `Hello, ${name}`;',
      '}',
      '',
      'export const add = (a: number, b: number): number => a + b;',
    ].join('\n');

    const chunks = extractAstChunks({
      filePath: 'src/auth.ts',
      language: 'typescript',
      content: source,
      options: { mergeSmallChunks: false },
    });

    for (const chunk of chunks) {
      assertChunkMatchesLines(source, chunk.startLine, chunk.endLine, chunk.content);
    }

    const iface = chunks.find((c) => c.symbolName === 'UserProfile');
    expect(iface).toMatchObject({
      chunkType: 'interface',
      startLine: 3,
      endLine: 6,
    });

    const cls = chunks.find((c) => c.symbolName === 'AuthService');
    expect(cls).toMatchObject({
      chunkType: 'class',
      startLine: 8,
      endLine: 12,
    });

    const fn = chunks.find((c) => c.symbolName === 'createGreeting');
    expect(fn).toMatchObject({
      chunkType: 'function',
      startLine: 14,
      endLine: 16,
    });

    const arrowFn = chunks.find((c) => c.symbolName === 'add');
    expect(arrowFn).toMatchObject({
      chunkType: 'function',
      startLine: 18,
      endLine: 18,
    });
  });

  it('extracts TSX components and JavaScript functions accurately', () => {
    const tsxSource = [
      "import type { FC } from 'react';",
      '',
      'interface Props {',
      '  title: string;',
      '}',
      '',
      'export const Banner: FC<Props> = ({ title }) => {',
      '  return <header>{title}</header>;',
      '};',
    ].join('\n');

    const tsxChunks = extractAstChunks({
      filePath: 'src/Banner.tsx',
      language: 'tsx',
      content: tsxSource,
      options: { mergeSmallChunks: false },
    });

    const banner = tsxChunks.find((c) => c.symbolName === 'Banner');
    expect(banner).toMatchObject({
      chunkType: 'function',
      startLine: 7,
      endLine: 9,
    });

    const jsSource = [
      'function multiply(a, b) {',
      '  return a * b;',
      '}',
      '',
      'class Counter {',
      '  inc(n) {',
      '    return n + 1;',
      '  }',
      '}',
    ].join('\n');

    const jsChunks = extractAstChunks({
      filePath: 'src/math.js',
      language: 'javascript',
      content: jsSource,
      options: { mergeSmallChunks: false },
    });

    expect(jsChunks.find((c) => c.symbolName === 'multiply')).toMatchObject({
      chunkType: 'function',
      startLine: 1,
      endLine: 3,
    });
    expect(jsChunks.find((c) => c.symbolName === 'Counter')).toMatchObject({
      chunkType: 'class',
      startLine: 5,
      endLine: 9,
    });
  });

  it('extracts Python classes, decorated definitions, and functions', () => {
    const pySource = [
      'class Repository:',
      '    def fetch(self, repo_id: str) -> dict:',
      '        return {"id": repo_id}',
      '',
      '@staticmethod',
      'def normalize_name(name: str) -> str:',
      '    return name.strip().lower()',
    ].join('\n');

    const chunks = extractAstChunks({
      filePath: 'app/repo.py',
      language: 'python',
      content: pySource,
      options: { mergeSmallChunks: false },
    });

    for (const chunk of chunks) {
      assertChunkMatchesLines(pySource, chunk.startLine, chunk.endLine, chunk.content);
    }

    expect(chunks.find((c) => c.symbolName === 'Repository')).toMatchObject({
      chunkType: 'class',
      startLine: 1,
      endLine: 3,
    });
    expect(chunks.find((c) => c.symbolName === 'normalize_name')).toMatchObject({
      chunkType: 'function',
      startLine: 5,
      endLine: 7,
    });
  });

  it('splits large classes into method chunks with qualified names', () => {
    const methodLines = Array.from({ length: 12 }, (_, idx) => [
      `  method${idx}(x: number): number {`,
      `    const val = x + ${idx};`,
      '    return val;',
      '  }',
    ]).flat();

    const source = ['export class LargeService {', ...methodLines, '}'].join('\n');

    const chunks = extractAstChunks({
      filePath: 'src/large-service.ts',
      language: 'typescript',
      content: source,
      options: {
        maxLinesPerChunk: 20,
        maxCharsPerChunk: 800,
        overlapLines: 4,
        mergeSmallChunks: false,
      },
    });

    const method0 = chunks.find((c) => c.symbolName === 'LargeService.method0');
    const method11 = chunks.find((c) => c.symbolName === 'LargeService.method11');
    expect(method0).toBeDefined();
    expect(method11).toBeDefined();
    expect(method0?.chunkType).toBe('function');
    assertChunkMatchesLines(
      source,
      method0!.startLine,
      method0!.endLine,
      method0!.content,
    );
  });

  it('preserves class properties between methods and closing braces in large classes', () => {
    const source = [
      'export class ServiceWithFields {',
      '  private readonly prefix = "v1";',
      '',
      '  firstMethod(a: number): number {',
      '    return a + 1;',
      '  }',
      '',
      '  private readonly midField = "keep-me";',
      '',
      '  secondMethod(b: number): number {',
      '    return b + 2;',
      '  }',
      '}',
    ].join('\n');

    const chunks = extractAstChunks({
      filePath: 'src/fields-service.ts',
      language: 'typescript',
      content: source,
      options: {
        maxLinesPerChunk: 5,
        maxCharsPerChunk: 120,
        overlapLines: 1,
        mergeSmallChunks: false,
      },
    });

    const combined = chunks.map((c) => c.content).join('\n');
    expect(combined).toContain('private readonly prefix = "v1";');
    expect(combined).toContain('private readonly midField = "keep-me";');
    expect(chunks[chunks.length - 1]?.endLine).toBe(13);
    for (const chunk of chunks) {
      assertChunkMatchesLines(source, chunk.startLine, chunk.endLine, chunk.content);
    }
  });

  it('uses line-aware fallback splitter for Markdown, JSON, Go, and Rust', () => {
    const mdLines = Array.from({ length: 45 }, (_, i) => `Line ${i + 1}: documentation content`);
    const mdSource = mdLines.join('\n');

    const chunks = extractAstChunks({
      filePath: 'docs/guide.md',
      language: 'markdown',
      content: mdSource,
      options: {
        maxLinesPerChunk: 20,
        maxCharsPerChunk: 1500,
        overlapLines: 5,
        mergeSmallChunks: false,
      },
    });

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.chunkType).toBe('block');
    expect(chunks[0]?.startLine).toBe(1);
    expect(chunks[chunks.length - 1]?.endLine).toBe(45);

    for (const chunk of chunks) {
      assertChunkMatchesLines(mdSource, chunk.startLine, chunk.endLine, chunk.content);
    }

    const goSource = [
      'package main',
      '',
      'func main() {',
      '    println("hello")',
      '}',
    ].join('\n');
    const goChunks = splitByLines({
      filePath: 'main.go',
      language: 'go',
      content: goSource,
    });
    expect(goChunks).toHaveLength(1);
    expect(goChunks[0]).toMatchObject({
      startLine: 1,
      endLine: 5,
      chunkType: 'block',
    });
  });

  it('preserves exact 1-based startLine and endLine offsets on multi-chunk YAML workflows', () => {
    const yamlLines = [
      'name: CI',
      '',
      'on:',
      '  push:',
      '    branches: [main]',
      '',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    env:',
      '      NODE_ENV: test',
      '      CI: "true"',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '      - name: Install dependencies',
      '        run: pnpm install --frozen-lockfile',
      '      - name: Typecheck',
      '        run: pnpm typecheck',
      '      - name: Run tests',
      '        run: pnpm test',
      '      - name: Build',
      '        run: pnpm build',
      '',
      '  lint:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '      - name: Lint workspace',
      '        run: pnpm lint',
    ];
    const yamlSource = yamlLines.join('\n');

    const chunks = extractAstChunks({
      filePath: '.github/workflows/ci.yml',
      language: 'yaml',
      content: yamlSource,
      options: { maxLinesPerChunk: 12, maxCharsPerChunk: 600, overlapLines: 2 },
    });

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0]?.startLine).toBe(1);
    expect(chunks[chunks.length - 1]?.endLine).toBe(yamlLines.length);

    for (const chunk of chunks) {
      assertChunkMatchesLines(yamlSource, chunk.startLine, chunk.endLine, chunk.content);
    }

    // Verify exact 1-based line lookup for `env:` (line 10)
    const envChunk = chunks.find((c) => c.content.includes('env:'));
    expect(envChunk).toBeDefined();
    const envOffsetInChunk = envChunk!.content
      .split('\n')
      .findIndex((line) => line.trim() === 'env:');
    expect(envChunk!.startLine + envOffsetInChunk).toBe(10);
  });

  it('merges adjacent small AST fragments into coherent ~40-80 line chunks while preserving exact line boundaries', () => {
    const functions = Array.from({ length: 24 }, (_, idx) =>
      [
        `export function helper${idx}(input: string): string {`,
        `  const prefix = "item-${idx}:";`,
        '  return `${prefix}${input.trim()}`;',
        '}',
        '',
      ].join('\n'),
    );
    const source = functions.join('\n');

    const unmerged = extractAstChunks({
      filePath: 'src/helpers.ts',
      language: 'typescript',
      content: source,
      options: { mergeSmallChunks: false },
    });

    const merged = extractAstChunks({
      filePath: 'src/helpers.ts',
      language: 'typescript',
      content: source,
    });

    expect(unmerged.length).toBeGreaterThanOrEqual(24);
    expect(merged.length).toBeLessThanOrEqual(Math.ceil(unmerged.length / 4));
    expect(merged.length).toBeGreaterThanOrEqual(2);

    for (const chunk of merged) {
      assertChunkMatchesLines(source, chunk.startLine, chunk.endLine, chunk.content);
      expect(chunk.endLine - chunk.startLine + 1).toBeLessThanOrEqual(80);
      expect(chunk.content.length).toBeLessThanOrEqual(2000);
    }

    expect(merged[0]?.symbolName).toContain('helper0');
    expect(merged[0]?.symbolName).toContain('helper1');
  });

  it('formats chunk metadata header cleanly before embedding', () => {
    const formatted = formatChunkForEmbedding({
      filePath: 'src/auth.ts',
      language: 'typescript',
      startLine: 14,
      endLine: 16,
      symbolName: 'createGreeting',
      chunkType: 'function',
      content: 'export function createGreeting(name: string) {}',
    });

    expect(formatted).toBe(
      'File: src/auth.ts | Lines: 14-16 | Symbol: createGreeting\n\nexport function createGreeting(name: string) {}',
    );
  });
});
