import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import type { Redis } from 'ioredis';
import type { AuthSessionRecord, PublicUser, UserRecord } from './types.js';

const scrypt = promisify(scryptCallback);

const USERS_BY_EMAIL_KEY = 'askrepo:users:by_email';
const USERS_BY_GITHUB_KEY = 'askrepo:users:by_github';

function userKey(userId: string): string {
  return `askrepo:user:${userId}`;
}

function sessionKey(tokenHash: string): string {
  return `askrepo:auth:session:${tokenHash}`;
}

function oauthStateKey(state: string): string {
  return `askrepo:auth:oauth_state:${state}`;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export class EmailAlreadyExistsError extends Error {
  constructor(email: string) {
    super(`An account with email "${email}" already exists.`);
    this.name = 'EmailAlreadyExistsError';
  }
}

/**
 * Hashes a plaintext password using scrypt with a per-user random salt.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

/**
 * Verifies a plaintext password against a stored `scrypt$<salt>$<hash>` digest.
 */
export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const derived = (await scrypt(password, salt, expectedBuf.length)) as Buffer;
  if (derived.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(derived, expectedBuf);
}

/**
 * Strips sensitive fields from a `UserRecord` before sending it to the client.
 */
export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
    ...(user.githubUsername ? { githubUsername: user.githubUsername } : {}),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

/**
 * Fetches a user record by ID.
 */
export async function getUserById(
  redis: Redis,
  userId: string,
): Promise<UserRecord | null> {
  const raw = await redis.get(userKey(userId));
  return parseJson<UserRecord>(raw);
}

/**
 * Looks up a user by email address (case-insensitive).
 */
export async function getUserByEmail(
  redis: Redis,
  email: string,
): Promise<UserRecord | null> {
  const userId = await redis.hget(USERS_BY_EMAIL_KEY, normalizeEmail(email));
  if (!userId) {
    return null;
  }
  return getUserById(redis, userId);
}

/**
 * Registers a new email/password account, throwing `EmailAlreadyExistsError` on duplicate emails.
 */
export async function createEmailUser(
  redis: Redis,
  input: {
    email: string;
    name: string;
    password: string;
  },
): Promise<UserRecord> {
  const email = normalizeEmail(input.email);
  const existing = await getUserByEmail(redis, email);
  if (existing) {
    throw new EmailAlreadyExistsError(email);
  }

  const nowIso = new Date().toISOString();
  const userId = randomUUID();
  const passwordHash = await hashPassword(input.password);

  // Reserve email atomically first using HSETNX to avoid duplicate registration races.
  const reserved = await redis.hsetnx(USERS_BY_EMAIL_KEY, email, userId);
  if (reserved !== 1) {
    throw new EmailAlreadyExistsError(email);
  }

  const record: UserRecord = {
    id: userId,
    email,
    name: input.name.trim(),
    passwordHash,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await redis.set(userKey(userId), JSON.stringify(record));
  return record;
}

/**
 * Validates an email/password login attempt, returning the user record or `null`.
 */
export async function authenticateEmailUser(
  redis: Redis,
  input: {
    email: string;
    password: string;
  },
): Promise<UserRecord | null> {
  const user = await getUserByEmail(redis, input.email);
  if (!user || !user.passwordHash) {
    return null;
  }
  const ok = await verifyPassword(input.password, user.passwordHash);
  return ok ? user : null;
}

/**
 * Creates or updates a user account authenticated via GitHub OAuth.
 * Links to an existing account if the verified email matches.
 */
export async function upsertGitHubUser(
  redis: Redis,
  input: {
    githubId: string;
    email: string;
    name: string;
    avatarUrl?: string;
    githubUsername: string;
  },
): Promise<UserRecord> {
  const normalizedEmail = normalizeEmail(input.email);
  const nowIso = new Date().toISOString();

  const existingByGithubId = await redis.hget(USERS_BY_GITHUB_KEY, input.githubId);
  let user = existingByGithubId
    ? await getUserById(redis, existingByGithubId)
    : null;

  if (!user) {
    user = await getUserByEmail(redis, normalizedEmail);
  }

  if (user) {
    const updated: UserRecord = {
      ...user,
      name: user.name || input.name,
      githubId: input.githubId,
      githubUsername: input.githubUsername,
      ...(input.avatarUrl
        ? { avatarUrl: input.avatarUrl }
        : user.avatarUrl
          ? { avatarUrl: user.avatarUrl }
          : {}),
      updatedAt: nowIso,
    };

    await redis
      .multi()
      .set(userKey(updated.id), JSON.stringify(updated))
      .hset(USERS_BY_GITHUB_KEY, input.githubId, updated.id)
      .hset(USERS_BY_EMAIL_KEY, normalizeEmail(updated.email), updated.id)
      .exec();

    return updated;
  }

  const userId = randomUUID();
  const created: UserRecord = {
    id: userId,
    email: normalizedEmail,
    name: input.name.trim() || input.githubUsername,
    ...(input.avatarUrl ? { avatarUrl: input.avatarUrl } : {}),
    githubId: input.githubId,
    githubUsername: input.githubUsername,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await redis
    .multi()
    .set(userKey(userId), JSON.stringify(created))
    .hset(USERS_BY_EMAIL_KEY, normalizedEmail, userId)
    .hset(USERS_BY_GITHUB_KEY, input.githubId, userId)
    .exec();

  return created;
}

/**
 * Hashes a raw opaque session token using SHA-256 before storing or looking up in Redis.
 */
export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

/**
 * Creates a new Redis-backed authentication session and returns the opaque bearer/cookie token.
 */
export async function createAuthSession(
  redis: Redis,
  userId: string,
  ttlSeconds: number,
): Promise<{ token: string; session: AuthSessionRecord }> {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const expiresAt = new Date(now + ttlSeconds * 1000).toISOString();

  const session: AuthSessionRecord = {
    sessionId: randomUUID(),
    userId,
    createdAt: new Date(now).toISOString(),
    expiresAt,
  };

  await redis.set(
    sessionKey(tokenHash),
    JSON.stringify(session),
    'EX',
    ttlSeconds,
  );

  return { token, session };
}

/**
 * Resolves a session token to its active session and user record, or `null` if invalid/expired.
 */
export async function getAuthSessionByToken(
  redis: Redis,
  rawToken: string,
): Promise<{ session: AuthSessionRecord; user: UserRecord } | null> {
  if (!rawToken || rawToken.length < 16) {
    return null;
  }

  const tokenHash = hashSessionToken(rawToken);
  const rawSession = await redis.get(sessionKey(tokenHash));
  const session = parseJson<AuthSessionRecord>(rawSession);
  if (!session) {
    return null;
  }

  if (Date.parse(session.expiresAt) <= Date.now()) {
    await redis.del(sessionKey(tokenHash));
    return null;
  }

  const user = await getUserById(redis, session.userId);
  if (!user) {
    await redis.del(sessionKey(tokenHash));
    return null;
  }

  return { session, user };
}

/**
 * Revokes an authentication session in Redis.
 */
export async function deleteAuthSession(
  redis: Redis,
  rawToken: string,
): Promise<void> {
  if (!rawToken) {
    return;
  }
  await redis.del(sessionKey(hashSessionToken(rawToken)));
}

/**
 * Stores a one-time OAuth CSRF state token in Redis with a short TTL.
 */
export async function createOAuthState(
  redis: Redis,
  ttlSeconds = 600,
): Promise<string> {
  const state = randomBytes(24).toString('base64url');
  await redis.set(oauthStateKey(state), '1', 'EX', ttlSeconds);
  return state;
}

/**
 * Atomically consumes a one-time OAuth CSRF state token, returning true if valid.
 */
export async function consumeOAuthState(
  redis: Redis,
  state: string,
): Promise<boolean> {
  if (!state) {
    return false;
  }
  const key = oauthStateKey(state);
  const deleted = await redis.del(key);
  return deleted === 1;
}
