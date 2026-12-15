import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EXTENSION_LANGUAGE_MAP,
  IGNORED_DIRECTORY_SET,
  IGNORED_EXTENSIONS,
  IGNORED_EXTENSION_SET,
  IGNORED_FILENAME_SET,
  MAX_FILE_SIZE_BYTES,
  MAX_REPO_FILES,
  type FileTreeEntry,
} from '@askrepo/shared';

export interface DiscoveredFile {
  relativePath: string;
  absolutePath: string;
  size: number;
  language: string;
  content: string;
}

const FILENAME_LANGUAGE_MAP: Readonly<Record<string, string>> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  '.gitignore': 'text',
  '.env.example': 'text',
};

const IGNORED_FILE_PATTERN = /\.(test|spec|min)\.[^./\\]+$|\.d\.[cm]?ts$/i;

export function isIgnoredDirectory(dirName: string): boolean {
  return (
    IGNORED_DIRECTORY_SET.has(dirName) ||
    IGNORED_DIRECTORY_SET.has(dirName.toLowerCase())
  );
}

export function isIgnoredFile(fileName: string): boolean {
  if (IGNORED_FILENAME_SET.has(fileName)) {
    return true;
  }

  if (IGNORED_FILE_PATTERN.test(fileName)) {
    return true;
  }

  const lowerName = fileName.toLowerCase();
  if (IGNORED_EXTENSION_SET.has(lowerName)) {
    return true;
  }

  for (const ext of IGNORED_EXTENSIONS) {
    if (lowerName.endsWith(ext.toLowerCase())) {
      return true;
    }
  }

  return false;
}

export function detectLanguage(filePath: string): string {
  const baseName = path.basename(filePath).toLowerCase();
  const byFilename = FILENAME_LANGUAGE_MAP[baseName];
  if (byFilename) {
    return byFilename;
  }

  const ext = path.extname(baseName);
  return EXTENSION_LANGUAGE_MAP[ext] ?? 'text';
}

export function isLikelyBinaryBuffer(buffer: Buffer): boolean {
  const sampleLength = Math.min(buffer.length, 8192);
  for (let i = 0; i < sampleLength; i++) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

export interface WalkRepositoryResult {
  files: DiscoveredFile[];
  fileTree: FileTreeEntry[];
}

export async function walkRepositoryFiles(
  rootDir: string,
  options?: {
    maxFileSizeBytes?: number;
    maxRepoFiles?: number;
  },
): Promise<WalkRepositoryResult> {
  const maxFileSizeBytes = options?.maxFileSizeBytes ?? MAX_FILE_SIZE_BYTES;
  const maxRepoFiles = options?.maxRepoFiles ?? MAX_REPO_FILES;

  const discovered: DiscoveredFile[] = [];

  async function visit(currentDir: string): Promise<void> {
    if (discovered.length >= maxRepoFiles) {
      return;
    }

    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (discovered.length >= maxRepoFiles) {
        break;
      }

      if (entry.isSymbolicLink()) {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (!isIgnoredDirectory(entry.name)) {
          await visit(fullPath);
        }
        continue;
      }

      if (!entry.isFile() || isIgnoredFile(entry.name)) {
        continue;
      }

      const stat = await fs.stat(fullPath);
      if (stat.size === 0 || stat.size > maxFileSizeBytes) {
        continue;
      }

      const rawBuffer = await fs.readFile(fullPath);
      if (isLikelyBinaryBuffer(rawBuffer)) {
        continue;
      }

      const relativePath = path
        .relative(rootDir, fullPath)
        .split(path.sep)
        .join('/');
      const language = detectLanguage(relativePath);

      discovered.push({
        relativePath,
        absolutePath: fullPath,
        size: stat.size,
        language,
        content: rawBuffer.toString('utf8'),
      });
    }
  }

  await visit(rootDir);

  const fileTree: FileTreeEntry[] = discovered.map((file) => ({
    path: file.relativePath,
    size: file.size,
    language: file.language,
  }));

  return {
    files: discovered,
    fileTree,
  };
}
