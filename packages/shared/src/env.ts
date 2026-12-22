import { z } from 'zod';
import { DEFAULT_PINECONE_INDEX_NAME } from './constants.js';

const DEFAULT_DEV_AUTH_SECRET =
  'askrepo-local-dev-auth-secret-change-in-production-32chars';

const NodeEnvSchema = z.enum(['development', 'test', 'production']).default('development');

const PineconeApiKeySchema = z
  .string()
  .trim()
  .min(1, 'PINECONE_API_KEY is required');

const PineconeIndexNameSchema = z
  .string()
  .trim()
  .min(1)
  .default(DEFAULT_PINECONE_INDEX_NAME);

const PineconeCloudSchema = z.enum(['aws', 'gcp', 'azure']).default('aws');
const PineconeRegionSchema = z.string().trim().min(1).default('us-east-1');

const RedisUrlSchema = z
  .string()
  .trim()
  .min(1, 'REDIS_URL is required')
  .refine(
    (val) => val.startsWith('redis://') || val.startsWith('rediss://'),
    'REDIS_URL must start with redis:// or rediss://',
  );

const OptionalBooleanEnvSchema = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    return val === 'true' || val === '1';
  });

/** Parses comma-separated `CORS_ORIGIN` entries into normalized origin strings. */
export function parseCorsOrigins(raw: string): string[] {
  return raw
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter((origin) => origin.length > 0);
}

/** Environment variables required by the API server. */
export const ApiEnvSchema = z
  .object({
    NODE_ENV: NodeEnvSchema,
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    CORS_ORIGIN: z.string().trim().min(1).default('http://localhost:5173'),
    APP_PUBLIC_URL: z.string().trim().url().optional(),
    API_PUBLIC_URL: z.string().trim().url().optional(),
    AUTH_SECRET: z.string().trim().min(1).optional(),
    AUTH_SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(30 * 24 * 60 * 60)
      .default(7 * 24 * 60 * 60),
    COOKIE_SECURE: OptionalBooleanEnvSchema,
    GITHUB_CLIENT_ID: z.string().trim().min(1).optional(),
    GITHUB_CLIENT_SECRET: z.string().trim().min(1).optional(),
    GITHUB_CALLBACK_URL: z.string().trim().url().optional(),
    PINECONE_API_KEY: PineconeApiKeySchema,
    PINECONE_INDEX_NAME: PineconeIndexNameSchema,
    REDIS_URL: RedisUrlSchema,
    GEMINI_API_KEY: z.string().trim().min(1, 'GEMINI_API_KEY is required'),
    GITHUB_TOKEN: z.string().trim().min(1).optional(),
    GEMINI_CHAT_MODEL: z.string().trim().min(1).default('gemini-2.5-flash'),
    GEMINI_EMBEDDING_MODEL: z.string().trim().min(1).default('gemini-embedding-001'),
    GEMINI_THINKING_BUDGET: z.coerce.number().int().min(0).max(24576).default(0),
    RAG_TOP_K: z.coerce.number().int().min(1).max(30).default(8),
    RAG_SEARCH_LIMIT: z.coerce.number().int().min(1).max(50).default(15),
    RAG_RRF_K: z.coerce.number().int().min(1).max(200).default(60),
    RAG_MAX_TOOL_ROUNDS: z.coerce.number().int().min(0).max(10).default(2),
    RAG_HISTORY_LIMIT: z.coerce.number().int().min(0).max(50).default(6),
    RAG_MAX_READ_FILE_LINES: z.coerce.number().int().min(20).max(1000).default(250),
    RATE_LIMIT_INGEST_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(5),
    RATE_LIMIT_CHAT_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(30),
  })
  .superRefine((data, ctx) => {
    if (
      data.NODE_ENV === 'production' &&
      (!data.AUTH_SECRET || data.AUTH_SECRET.length < 32)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['AUTH_SECRET'],
        message: 'AUTH_SECRET (at least 32 characters) is required in production',
      });
    }
    if (
      (data.GITHUB_CLIENT_ID && !data.GITHUB_CLIENT_SECRET) ||
      (!data.GITHUB_CLIENT_ID && data.GITHUB_CLIENT_SECRET)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GITHUB_CLIENT_ID'],
        message:
          'Both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must be set together',
      });
    }
  })
  .transform((data) => ({
    ...data,
    AUTH_SECRET: data.AUTH_SECRET ?? DEFAULT_DEV_AUTH_SECRET,
  }));
export type ApiEnv = z.infer<typeof ApiEnvSchema>;

/** Environment variables required by the background indexing worker. */
export const WorkerEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  PINECONE_API_KEY: PineconeApiKeySchema,
  PINECONE_INDEX_NAME: PineconeIndexNameSchema,
  REDIS_URL: RedisUrlSchema,
  GEMINI_API_KEY: z.string().trim().min(1, 'GEMINI_API_KEY is required'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  CLONE_TEMP_DIR: z.string().trim().min(1).default('/tmp/askrepo-repos'),
  EMBEDDING_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(100),
  EMBEDDING_MAX_TOKENS_PER_BATCH: z.coerce
    .number()
    .int()
    .min(500)
    .max(100_000)
    .default(30_000),
  EMBEDDING_BATCH_DELAY_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(120_000)
    .default(0),
  EMBEDDING_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(3),
  EMBEDDING_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(5),
  GEMINI_EMBEDDING_MODEL: z.string().trim().min(1).default('gemini-embedding-001'),
  CHUNK_INSERT_BATCH_SIZE: z.coerce.number().int().min(10).max(1000).default(100),
});
export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;

/** Environment variables used by `pnpm db:setup-indexes` to create the Pinecone index. */
export const SetupIndexesEnvSchema = z.object({
  PINECONE_API_KEY: PineconeApiKeySchema,
  PINECONE_INDEX_NAME: PineconeIndexNameSchema,
  PINECONE_CLOUD: PineconeCloudSchema,
  PINECONE_REGION: PineconeRegionSchema,
});
export type SetupIndexesEnv = z.infer<typeof SetupIndexesEnvSchema>;

export const DEFAULT_EXAMPLE_REPOS_CSV =
  'https://github.com/honojs/hono,https://github.com/colinhacks/zod,https://github.com/expressjs/express';

/** Environment variables used by the React frontend. */
export const WebEnvSchema = z.object({
  VITE_API_URL: z.string().trim().url().default('http://localhost:3001'),
  VITE_EXAMPLE_REPOS: z
    .string()
    .trim()
    .min(1)
    .default(DEFAULT_EXAMPLE_REPOS_CSV),
});
export type WebEnv = z.infer<typeof WebEnvSchema>;

/**
 * Validates `process.env` (or a test env object) against a Zod schema and throws
 * a clear, line-by-line error if any required setting is missing or invalid.
 */
export function validateEnv<T extends z.ZodTypeAny>(
  schema: T,
  rawEnv: Record<string, string | undefined> = process.env,
): z.infer<T> {
  const result = schema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}
