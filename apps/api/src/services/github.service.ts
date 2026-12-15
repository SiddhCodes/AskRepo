import { z } from 'zod';
import { MAX_GITHUB_REPO_SIZE_KB } from '@askrepo/shared';
import { HttpError } from '../utils/http-error.js';

const GitHubRepoApiResponseSchema = z.object({
  private: z.boolean(),
  default_branch: z.string().min(1),
  size: z.number().nonnegative(),
});

const GitHubCommitApiResponseSchema = z.object({
  sha: z.string().min(1),
});

export interface GitHubRepoMetadata {
  defaultBranch: string;
  commitSha: string;
  sizeKb: number;
}

function buildGitHubHeaders(githubToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'AskRepo-Indexer',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (githubToken) {
    headers['Authorization'] = `Bearer ${githubToken}`;
  }
  return headers;
}

async function fetchGitHubJson(
  url: string,
  headers: Record<string, string>,
): Promise<Response> {
  try {
    return await fetch(url, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new HttpError(
      502,
      `Failed to contact GitHub API: ${err instanceof Error ? err.message : 'Network error'}`,
    );
  }
}

export async function fetchGitHubRepoMetadata(
  owner: string,
  name: string,
  githubToken?: string,
): Promise<GitHubRepoMetadata> {
  const headers = buildGitHubHeaders(githubToken);
  const encodedOwner = encodeURIComponent(owner);
  const encodedName = encodeURIComponent(name);

  const repoRes = await fetchGitHubJson(
    `https://api.github.com/repos/${encodedOwner}/${encodedName}`,
    headers,
  );

  if (repoRes.status === 404) {
    throw new HttpError(404, 'GitHub repository not found or is private');
  }
  if (repoRes.status === 403 || repoRes.status === 429) {
    throw new HttpError(
      502,
      'GitHub API rate limit exceeded or access forbidden',
    );
  }
  if (!repoRes.ok) {
    throw new HttpError(
      502,
      `GitHub API returned unexpected status ${repoRes.status}`,
    );
  }

  const repoJson: unknown = await repoRes.json();
  const parsedRepo = GitHubRepoApiResponseSchema.safeParse(repoJson);
  if (!parsedRepo.success) {
    throw new HttpError(502, 'Invalid repository metadata received from GitHub');
  }

  if (parsedRepo.data.private) {
    throw new HttpError(400, 'Only public GitHub repositories are supported');
  }

  if (parsedRepo.data.size > MAX_GITHUB_REPO_SIZE_KB) {
    throw new HttpError(
      400,
      `Repository size (${parsedRepo.data.size} KB) exceeds maximum limit of ${MAX_GITHUB_REPO_SIZE_KB} KB`,
    );
  }

  const defaultBranch = parsedRepo.data.default_branch;
  const commitRes = await fetchGitHubJson(
    `https://api.github.com/repos/${encodedOwner}/${encodedName}/commits/${encodeURIComponent(defaultBranch)}`,
    headers,
  );

  if (commitRes.status === 409 || commitRes.status === 422) {
    throw new HttpError(
      400,
      'Repository has no commits on its default branch',
    );
  }
  if (!commitRes.ok) {
    throw new HttpError(
      502,
      `Failed to fetch latest commit for branch "${defaultBranch}" (status ${commitRes.status})`,
    );
  }

  const commitJson: unknown = await commitRes.json();
  const parsedCommit = GitHubCommitApiResponseSchema.safeParse(commitJson);
  if (!parsedCommit.success) {
    throw new HttpError(502, 'Invalid commit payload received from GitHub');
  }

  return {
    defaultBranch,
    commitSha: parsedCommit.data.sha,
    sizeKb: parsedRepo.data.size,
  };
}
