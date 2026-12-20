/**
 * Shared application constants used across the API server, worker, web client,
 * and setup scripts.
 */

export const IGNORED_DIRECTORIES = [
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.turbo',
  '.svelte-kit',
  'dist',
  'build',
  'out',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  'target',
  'vendor',
  '.idea',
  '.vscode',
  '.cache',
  '__tests__',
  'test',
  'tests',
  'fixtures',
  '__fixtures__',
  '__mocks__',
  'e2e',
  'playwright-report',
  'test-results',
] as const;

export const IGNORED_DIRECTORY_SET: ReadonlySet<string> = new Set(IGNORED_DIRECTORIES);

export const IGNORED_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.bmp',
  '.tiff',
  '.mp3',
  '.mp4',
  '.wav',
  '.avi',
  '.mov',
  '.webm',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.bz2',
  '.7z',
  '.rar',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.o',
  '.a',
  '.pyc',
  '.pyo',
  '.class',
  '.jar',
  '.war',
  '.lock',
  '.min.js',
  '.min.mjs',
  '.min.css',
  '.map',
  '.d.ts',
  '.d.mts',
  '.d.cts',
  '.sqlite',
  '.db',
  '.DS_Store',
] as const;

export const IGNORED_EXTENSION_SET: ReadonlySet<string> = new Set(IGNORED_EXTENSIONS);

export const IGNORED_FILENAMES = [
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'Cargo.lock',
  'Gemfile.lock',
  'poetry.lock',
  'composer.lock',
] as const;

export const IGNORED_FILENAME_SET: ReadonlySet<string> = new Set(IGNORED_FILENAMES);

export const EXTENSION_LANGUAGE_MAP: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'jsx',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.rb': 'ruby',
  '.php': 'php',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.cs': 'csharp',
  '.swift': 'swift',
  '.scala': 'scala',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.sql': 'sql',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'toml',
  '.xml': 'xml',
  '.html': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.graphql': 'graphql',
  '.gql': 'graphql',
  '.prisma': 'prisma',
  '.proto': 'protobuf',
};

// Safety limits to keep cloning and indexing fast and predictable.
export const MAX_REPO_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_GITHUB_REPO_SIZE_KB = 50_000; // 50,000 KB (~50 MB)
export const MAX_REPO_FILES = 5_000;
export const MAX_FILE_SIZE_BYTES = 200 * 1024; // 200 KB

// Gemini embedding size and Pinecone index settings.
export const EMBEDDING_DIMENSIONS = 768;
export const DEFAULT_PINECONE_INDEX_NAME = 'askrepo-chunks';
export const PINECONE_UPSERT_BATCH_SIZE = 100;

export const QUEUE_NAMES = {
  REPO_INGESTION: 'repo-ingestion',
} as const;

export const INGESTION_JOB_NAME = 'index-repo' as const;

/** Redis Pub/Sub channel used to stream indexing progress for a single repo. */
export function getRepoProgressChannel(repoId: string): string {
  return `repo:progress:${repoId}`;
}

export const REPO_STATUSES = [
  'QUEUED',
  'CLONING',
  'PARSING',
  'EMBEDDING',
  'READY',
  'FAILED',
] as const;

export const CHUNK_TYPES = [
  'function',
  'class',
  'interface',
  'module',
  'block',
] as const;

export const CHAT_ROLES = ['user', 'assistant'] as const;
