import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_FILE_SIZE_BYTES } from '@askrepo/shared';
import {
  detectLanguage,
  isIgnoredDirectory,
  isIgnoredFile,
  walkRepositoryFiles,
} from '../file-filter.js';

const tempDirs: string[] = [];

async function createTempRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-filter-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('file-filter', () => {
  it('identifies ignored directories and lock/binary/test filenames', () => {
    expect(isIgnoredDirectory('.git')).toBe(true);
    expect(isIgnoredDirectory('node_modules')).toBe(true);
    expect(isIgnoredDirectory('dist')).toBe(true);
    expect(isIgnoredDirectory('build')).toBe(true);
    expect(isIgnoredDirectory('.next')).toBe(true);
    expect(isIgnoredDirectory('__tests__')).toBe(true);
    expect(isIgnoredDirectory('test')).toBe(true);
    expect(isIgnoredDirectory('tests')).toBe(true);
    expect(isIgnoredDirectory('fixtures')).toBe(true);
    expect(isIgnoredDirectory('src')).toBe(false);

    expect(isIgnoredFile('package-lock.json')).toBe(true);
    expect(isIgnoredFile('pnpm-lock.yaml')).toBe(true);
    expect(isIgnoredFile('yarn.lock')).toBe(true);
    expect(isIgnoredFile('logo.png')).toBe(true);
    expect(isIgnoredFile('bundle.min.js')).toBe(true);
    expect(isIgnoredFile('chunk.min.mjs')).toBe(true);
    expect(isIgnoredFile('index.js.map')).toBe(true);
    expect(isIgnoredFile('types.d.ts')).toBe(true);
    expect(isIgnoredFile('auth.test.ts')).toBe(true);
    expect(isIgnoredFile('Button.spec.tsx')).toBe(true);
    expect(isIgnoredFile('index.ts')).toBe(false);
    expect(isIgnoredFile('package.json')).toBe(false);
    expect(isIgnoredFile('tsconfig.json')).toBe(false);
    expect(isIgnoredFile('README.md')).toBe(false);
  });

  it('detects canonical languages from file paths', () => {
    expect(detectLanguage('src/index.ts')).toBe('typescript');
    expect(detectLanguage('src/App.tsx')).toBe('tsx');
    expect(detectLanguage('scripts/run.py')).toBe('python');
    expect(detectLanguage('cmd/main.go')).toBe('go');
    expect(detectLanguage('src/lib.rs')).toBe('rust');
    expect(detectLanguage('README.md')).toBe('markdown');
    expect(detectLanguage('Dockerfile')).toBe('dockerfile');
  });

  it('walks repository files while skipping ignored directories, binaries, lockfiles, and >200KB files', async () => {
    const repoDir = await createTempRepo();

    await fs.mkdir(path.join(repoDir, '.git'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'node_modules/pkg'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'dist'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'build'), { recursive: true });
    await fs.mkdir(path.join(repoDir, '.next'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'test'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'tests'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'fixtures'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'src/__tests__'), { recursive: true });

    // Ignored files & dirs
    await fs.writeFile(path.join(repoDir, '.git/HEAD'), 'ref: refs/heads/main');
    await fs.writeFile(
      path.join(repoDir, 'node_modules/pkg/index.js'),
      'export const x = 1;',
    );
    await fs.writeFile(path.join(repoDir, 'dist/index.js'), 'console.log(1);');
    await fs.writeFile(path.join(repoDir, 'build/app.js'), 'console.log(2);');
    await fs.writeFile(path.join(repoDir, '.next/trace'), 'trace');
    await fs.writeFile(path.join(repoDir, 'test/helper.ts'), 'export const t = 1;');
    await fs.writeFile(path.join(repoDir, 'tests/e2e.ts'), 'export const t = 2;');
    await fs.writeFile(path.join(repoDir, 'fixtures/data.json'), '{}');
    await fs.writeFile(
      path.join(repoDir, 'src/__tests__/server.test.ts'),
      'test("ok", () => {});',
    );
    await fs.writeFile(
      path.join(repoDir, 'src/server.spec.ts'),
      'describe("server", () => {});',
    );
    await fs.writeFile(
      path.join(repoDir, 'src/types.d.ts'),
      'export declare const x: number;',
    );
    await fs.writeFile(path.join(repoDir, 'src/app.js.map'), '{}');
    await fs.writeFile(path.join(repoDir, 'package-lock.json'), '{}');
    await fs.writeFile(path.join(repoDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0');
    await fs.writeFile(path.join(repoDir, 'avatar.png'), Buffer.from([137, 80, 78, 71, 0]));
    await fs.writeFile(
      path.join(repoDir, 'raw-binary.dat'),
      Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]),
    );
    await fs.writeFile(path.join(repoDir, 'empty.ts'), '');

    // Oversized file (> 200KB)
    await fs.writeFile(
      path.join(repoDir, 'src/huge.ts'),
      'a'.repeat(MAX_FILE_SIZE_BYTES + 1),
    );

    const serverTsContent = 'export function start() { return true; }\n';
    const readmeContent = '# Sample Repo\n\nDocumentation.\n';
    const pkgJsonContent = '{"name":"sample"}\n';

    // Valid source & primary config/doc files
    await fs.writeFile(path.join(repoDir, 'src/server.ts'), serverTsContent);
    await fs.writeFile(path.join(repoDir, 'README.md'), readmeContent);
    await fs.writeFile(path.join(repoDir, 'package.json'), pkgJsonContent);

    const result = await walkRepositoryFiles(repoDir);

    expect(result.files.map((f) => f.relativePath)).toEqual([
      'package.json',
      'README.md',
      'src/server.ts',
    ]);
    expect(result.fileTree).toEqual([
      {
        path: 'package.json',
        size: Buffer.byteLength(pkgJsonContent),
        language: 'json',
      },
      {
        path: 'README.md',
        size: Buffer.byteLength(readmeContent),
        language: 'markdown',
      },
      {
        path: 'src/server.ts',
        size: Buffer.byteLength(serverTsContent),
        language: 'typescript',
      },
    ]);
  });
});
