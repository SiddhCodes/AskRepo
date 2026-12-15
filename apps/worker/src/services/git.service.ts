import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { GitHubRepoUrlSchema } from '@askrepo/shared';

const execFileAsync = promisify(execFile);

export function buildCloneDirPath(
  jobId: string,
  baseDir = '/tmp',
): string {
  const sanitized = jobId.replace(/[^A-Za-z0-9_.-]/g, '_');
  if (!sanitized) {
    throw new Error('Invalid jobId for temporary clone directory');
  }
  return path.join(baseDir, `askrepo-${sanitized}`);
}

export async function cloneRepository(params: {
  repoUrl: string;
  defaultBranch: string;
  targetDir: string;
}): Promise<void> {
  const validatedUrl = GitHubRepoUrlSchema.parse(params.repoUrl);

  if (
    !params.defaultBranch ||
    params.defaultBranch.startsWith('-') ||
    /[\0\r\n]/.test(params.defaultBranch)
  ) {
    throw new Error(`Invalid branch name: ${params.defaultBranch}`);
  }

  await fs.mkdir(path.dirname(params.targetDir), { recursive: true });
  await fs.rm(params.targetDir, { recursive: true, force: true });

  await execFileAsync(
    'git',
    [
      'clone',
      '--depth',
      '1',
      '--branch',
      params.defaultBranch,
      '--',
      validatedUrl,
      params.targetDir,
    ],
    {
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    },
  );
}
