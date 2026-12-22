import type {
  ChatRole,
  ChunkType,
  Citation,
  FileTreeEntry,
  RepoStatus,
} from '../schemas.js';

/**
 * Full repository record stored in Redis.
 * Keeps repository status, Git metadata, and the list of indexed files.
 */
export interface RepoRecord {
  id: string;
  owner: string;
  name: string;
  repoUrl: string;
  defaultBranch: string;
  commitSha: string;
  status: RepoStatus;
  errorMessage?: string;
  fileTree: FileTreeEntry[];
  totalFiles: number;
  totalChunks: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Lightweight repository record without `fileTree`, used for fast list views.
 */
export type RepoSummaryRecord = Omit<RepoRecord, 'fileTree'>;

/**
 * Single chat message saved in Redis for a repository conversation.
 */
export interface ChatMessageRecord {
  id: string;
  repoId: string;
  sessionId: string;
  role: ChatRole;
  content: string;
  citations: Citation[];
  createdAt: string;
}

/**
 * Metadata attached to each code chunk vector inside Pinecone.
 * Pinecone stores flat key-value metadata, so optional strings are omitted when absent.
 */
export type CodeChunkMetadata = {
  repoId: string;
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
  chunkType: ChunkType;
  content: string;
  symbolName?: string;
};

/**
 * Code chunk returned from Pinecone search or file reconstruction.
 */
export interface RetrievedCodeChunk {
  id: string;
  repoId: string;
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
  symbolName?: string;
  chunkType: ChunkType;
  content: string;
}

/**
 * Input shape when saving new code chunks into Pinecone.
 */
export interface CodeChunkUploadInput {
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
  symbolName?: string;
  chunkType: ChunkType;
  content: string;
  embedding: number[];
}

/**
 * User account persisted in Redis.
 */
export interface UserRecord {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string;
  passwordHash?: string;
  githubId?: string;
  githubUsername?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Safe public projection of a user returned over HTTP.
 */
export type PublicUser = Omit<UserRecord, 'passwordHash' | 'githubId'>;

/**
 * Authenticated session persisted in Redis with a TTL.
 */
export interface AuthSessionRecord {
  sessionId: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
}

// Repo IDs are UUIDs or safe URL-friendly strings (no spaces, slashes, or colons).
const SAFE_REPO_ID_REGEX = /^[A-Za-z0-9_-]{8,64}$/;

/** Checks that a `repoId` parameter is safe for Redis keys and Pinecone namespaces. */
export function isValidRepoId(repoId: unknown): repoId is string {
  return typeof repoId === 'string' && SAFE_REPO_ID_REGEX.test(repoId);
}
