import { z } from 'zod';
import {
  CHAT_ROLES,
  CHUNK_TYPES,
  EMBEDDING_DIMENSIONS,
  REPO_STATUSES,
} from './constants.js';

export const RepoStatusSchema = z.enum(REPO_STATUSES);
export type RepoStatus = z.infer<typeof RepoStatusSchema>;

export const ChunkTypeSchema = z.enum(CHUNK_TYPES);
export type ChunkType = z.infer<typeof ChunkTypeSchema>;

export const ChatRoleSchema = z.enum(CHAT_ROLES);
export type ChatRole = z.infer<typeof ChatRoleSchema>;

export const FileTreeEntrySchema = z.object({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  language: z.string().min(1),
});
export type FileTreeEntry = z.infer<typeof FileTreeEntrySchema>;

export const CitationSchema = z.object({
  filePath: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
});
export type Citation = z.infer<typeof CitationSchema>;

export const GITHUB_URL_REGEX =
  /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

export const GitHubRepoUrlSchema = z
  .string()
  .trim()
  .regex(
    GITHUB_URL_REGEX,
    'Must be a valid GitHub repository URL (e.g., https://github.com/owner/repo)',
  );

/** Extracts owner, repository name, and canonical URL from a GitHub link. */
export function parseGitHubRepoUrl(url: string): {
  owner: string;
  name: string;
  normalizedUrl: string;
} {
  const match = GITHUB_URL_REGEX.exec(url.trim());
  if (!match || !match[1] || !match[2]) {
    throw new Error(`Invalid GitHub repository URL: ${url}`);
  }
  const owner = match[1];
  const name = match[2];
  return {
    owner,
    name,
    normalizedUrl: `https://github.com/${owner}/${name}`,
  };
}

export const RepoSchema = z.object({
  id: z.string().min(1),
  owner: z.string().min(1),
  name: z.string().min(1),
  repoUrl: z.string().url(),
  defaultBranch: z.string().min(1),
  commitSha: z.string().min(1),
  status: RepoStatusSchema,
  errorMessage: z.string().optional(),
  fileTree: z.array(FileTreeEntrySchema),
  totalFiles: z.number().int().nonnegative(),
  totalChunks: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Repo = z.infer<typeof RepoSchema>;

export const RepoSummarySchema = z.object({
  id: z.string().min(1),
  _id: z.string().min(1),
  owner: z.string().min(1),
  name: z.string().min(1),
  repoUrl: z.string().url(),
  defaultBranch: z.string().min(1),
  branch: z.string().min(1),
  commitSha: z.string().min(1),
  status: RepoStatusSchema,
  errorMessage: z.string().optional(),
  totalFiles: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  totalChunks: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type RepoSummary = z.infer<typeof RepoSummarySchema>;

export const ChatSessionSummarySchema = z.object({
  sessionId: z.string().min(1),
  title: z.string().min(1),
  messageCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type ChatSessionSummary = z.infer<typeof ChatSessionSummarySchema>;

export const CodeChunkSchema = z.object({
  id: z.string().min(1),
  repoId: z.string().min(1),
  filePath: z.string().min(1),
  language: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  symbolName: z.string().optional(),
  chunkType: ChunkTypeSchema,
  content: z.string().min(1),
  embedding: z.array(z.number()).length(EMBEDDING_DIMENSIONS),
});
export type CodeChunk = z.infer<typeof CodeChunkSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  repoId: z.string().min(1),
  sessionId: z.string().min(1),
  role: ChatRoleSchema,
  content: z.string(),
  citations: z.array(CitationSchema),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const IngestRepoRequestSchema = z.object({
  repoUrl: GitHubRepoUrlSchema,
});
export type IngestRepoRequest = z.infer<typeof IngestRepoRequestSchema>;

export const RepoIngestionJobDataSchema = z.object({
  repoId: z.string().min(1),
  repoUrl: GitHubRepoUrlSchema,
  defaultBranch: z.string().min(1),
  commitSha: z.string().min(1),
});
export type RepoIngestionJobData = z.infer<typeof RepoIngestionJobDataSchema>;

export const ChatRequestSchema = z.object({
  repoId: z.string().trim().min(1),
  sessionId: z.string().trim().min(1),
  message: z.string().trim().min(1).max(8000),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

export const RepoChatRequestBodySchema = z.object({
  sessionId: z.string().trim().min(1),
  message: z.string().trim().min(1).max(8000),
});
export type RepoChatRequestBody = z.infer<typeof RepoChatRequestBodySchema>;

export const UserSchema = z.object({
  id: z.string().min(1),
  email: z.string().email(),
  name: z.string().min(1),
  avatarUrl: z.string().url().optional(),
  githubUsername: z.string().min(1).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type User = z.infer<typeof UserSchema>;

export const AuthRegisterRequestSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(80, 'Name must be at most 80 characters'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
});
export type AuthRegisterRequest = z.infer<typeof AuthRegisterRequestSchema>;

export const AuthLoginRequestSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
  password: z
    .string()
    .min(1, 'Password is required')
    .max(128, 'Password is too long'),
});
export type AuthLoginRequest = z.infer<typeof AuthLoginRequestSchema>;

export const AuthProvidersSchema = z.object({
  github: z.boolean(),
});
export type AuthProviders = z.infer<typeof AuthProvidersSchema>;

export const AuthSessionResponseSchema = z.object({
  authenticated: z.boolean(),
  user: UserSchema.nullable(),
  providers: AuthProvidersSchema,
});
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;

export const AuthMutationResponseSchema = z.object({
  user: UserSchema,
});
export type AuthMutationResponse = z.infer<typeof AuthMutationResponseSchema>;

export const ServiceHealthSchema = z.object({
  status: z.enum(['up', 'down']),
  latencyMs: z.number().nonnegative().optional(),
  error: z.string().optional(),
});
export type ServiceHealth = z.infer<typeof ServiceHealthSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  timestamp: z.string(),
  services: z.object({
    pinecone: ServiceHealthSchema,
    redis: ServiceHealthSchema,
  }),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
