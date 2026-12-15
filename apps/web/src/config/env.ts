import {
  WebEnvSchema,
  parseGitHubRepoUrl,
  validateEnv,
  type WebEnv,
} from '@askrepo/shared';

export const env: WebEnv = validateEnv(WebEnvSchema, {
  VITE_API_URL: import.meta.env.VITE_API_URL,
  VITE_EXAMPLE_REPOS: import.meta.env.VITE_EXAMPLE_REPOS,
});

export interface ExampleRepoEntry {
  label: string;
  url: string;
}

export const exampleRepos: ExampleRepoEntry[] = env.VITE_EXAMPLE_REPOS.split(',')
  .map((raw) => raw.trim())
  .filter(Boolean)
  .flatMap((url) => {
    try {
      const { owner, name, normalizedUrl } = parseGitHubRepoUrl(url);
      return [{ label: `${owner}/${name}`, url: normalizedUrl }];
    } catch {
      return [];
    }
  });
