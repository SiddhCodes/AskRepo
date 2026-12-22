import type { AddressInfo } from 'node:net';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiEnvSchema,
  parseCorsOrigins,
  validateEnv,
  type RepoIngestionJobData,
} from '@askrepo/shared';
import {
  addRepoToUserLibrary,
  hashPassword,
  upsertQueuedRepo,
  verifyPassword,
  type Pinecone,
} from '@askrepo/shared/db';
import { createApp } from '../../app.js';
import { extractSessionToken, parseCookies } from '../../utils/cookies.js';

/**
 * Lightweight in-memory Redis mock supporting the subset of commands used by
 * auth, repo-store, chat-store, and sliding-window rate-limiting.
 */
class InMemoryRedis {
  private kv = new Map<string, string>();
  private hashes = new Map<string, Map<string, string>>();
  private zsets = new Map<string, Map<string, number>>();
  private sets = new Map<string, Set<string>>();
  private lists = new Map<string, string[]>();

  async get(key: string): Promise<string | null> {
    return this.kv.get(key) ?? null;
  }

  async mget(...args: Array<string | string[]>): Promise<Array<string | null>> {
    const keys = Array.isArray(args[0]) ? args[0] : (args as string[]);
    return keys.map((k) => this.kv.get(k) ?? null);
  }

  async set(key: string, value: string, ..._rest: unknown[]): Promise<'OK'> {
    this.kv.set(key, value);
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    let count = 0;
    for (const k of keys) {
      if (this.kv.delete(k)) count++;
      if (this.hashes.delete(k)) count++;
      if (this.zsets.delete(k)) count++;
      if (this.sets.delete(k)) count++;
      if (this.lists.delete(k)) count++;
    }
    return count;
  }

  async exists(key: string): Promise<number> {
    return this.kv.has(key) ? 1 : 0;
  }

  async hget(key: string, field: string): Promise<string | null> {
    return this.hashes.get(key)?.get(field) ?? null;
  }

  async hset(key: string, field: string, value: string): Promise<number> {
    let map = this.hashes.get(key);
    if (!map) {
      map = new Map();
      this.hashes.set(key, map);
    }
    const isNew = map.has(field) ? 0 : 1;
    map.set(field, value);
    return isNew;
  }

  async hsetnx(key: string, field: string, value: string): Promise<number> {
    let map = this.hashes.get(key);
    if (!map) {
      map = new Map();
      this.hashes.set(key, map);
    }
    if (map.has(field)) return 0;
    map.set(field, value);
    return 1;
  }

  async hdel(key: string, ...fields: string[]): Promise<number> {
    const map = this.hashes.get(key);
    if (!map) return 0;
    let count = 0;
    for (const f of fields) {
      if (map.delete(f)) count++;
    }
    return count;
  }

  async zadd(key: string, score: number, member: string): Promise<number> {
    let z = this.zsets.get(key);
    if (!z) {
      z = new Map();
      this.zsets.set(key, z);
    }
    const isNew = z.has(member) ? 0 : 1;
    z.set(member, score);
    return isNew;
  }

  async zrem(key: string, ...members: string[]): Promise<number> {
    const z = this.zsets.get(key);
    if (!z) return 0;
    let count = 0;
    for (const m of members) {
      if (z.delete(m)) count++;
    }
    return count;
  }

  async zscore(key: string, member: string): Promise<string | null> {
    const score = this.zsets.get(key)?.get(member);
    return score === undefined ? null : String(score);
  }

  async zrange(key: string, start: number, stop: number): Promise<string[]> {
    const z = this.zsets.get(key);
    if (!z) return [];
    const sorted = Array.from(z.entries())
      .sort((a, b) => a[1] - b[1])
      .map(([m]) => m);
    const end = stop < 0 ? sorted.length + stop + 1 : stop + 1;
    return sorted.slice(start, end);
  }

  async zrevrange(key: string, start: number, stop: number): Promise<string[]> {
    const z = this.zsets.get(key);
    if (!z) return [];
    const sorted = Array.from(z.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([m]) => m);
    const end = stop < 0 ? sorted.length + stop + 1 : stop + 1;
    return sorted.slice(start, end);
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    let set = this.sets.get(key);
    if (!set) {
      set = new Set();
      this.sets.set(key, set);
    }
    let count = 0;
    for (const m of members) {
      if (!set.has(m)) {
        set.add(m);
        count++;
      }
    }
    return count;
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    const set = this.sets.get(key);
    if (!set) return 0;
    let count = 0;
    for (const m of members) {
      if (set.delete(m)) count++;
    }
    return count;
  }

  async scard(key: string): Promise<number> {
    return this.sets.get(key)?.size ?? 0;
  }

  async smembers(key: string): Promise<string[]> {
    return Array.from(this.sets.get(key) ?? []);
  }

  async rpush(key: string, ...values: string[]): Promise<number> {
    let list = this.lists.get(key);
    if (!list) {
      list = [];
      this.lists.set(key, list);
    }
    list.push(...values);
    return list.length;
  }

  async llen(key: string): Promise<number> {
    return this.lists.get(key)?.length ?? 0;
  }

  async eval(
    _script: string,
    _numKeys: number,
    ..._args: string[]
  ): Promise<[number, number, number]> {
    return [1, 1, Date.now()];
  }

  multi() {
    const ops: Array<() => Promise<unknown>> = [];
    const chain = {
      set: (k: string, v: string) => {
        ops.push(() => this.set(k, v));
        return chain;
      },
      del: (...k: string[]) => {
        ops.push(() => this.del(...k));
        return chain;
      },
      hset: (k: string, f: string, v: string) => {
        ops.push(() => this.hset(k, f, v));
        return chain;
      },
      hdel: (k: string, ...f: string[]) => {
        ops.push(() => this.hdel(k, ...f));
        return chain;
      },
      zadd: (k: string, s: number, m: string) => {
        ops.push(() => this.zadd(k, s, m));
        return chain;
      },
      zrem: (k: string, ...m: string[]) => {
        ops.push(() => this.zrem(k, ...m));
        return chain;
      },
      sadd: (k: string, ...m: string[]) => {
        ops.push(() => this.sadd(k, ...m));
        return chain;
      },
      srem: (k: string, ...m: string[]) => {
        ops.push(() => this.srem(k, ...m));
        return chain;
      },
      scard: (k: string) => {
        ops.push(() => this.scard(k));
        return chain;
      },
      rpush: (k: string, ...v: string[]) => {
        ops.push(() => this.rpush(k, ...v));
        return chain;
      },
      exec: async (): Promise<Array<[null, unknown]>> => {
        const out: Array<[null, unknown]> = [];
        for (const op of ops) {
          out.push([null, await op()]);
        }
        return out;
      },
    };
    return chain;
  }
}

describe('auth, env validation, and multi-user isolation', () => {
  const servers: Array<{ close: (cb: () => void) => void }> = [];

  afterEach(async () => {
    for (const srv of servers.splice(0)) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('hashes and verifies passwords with scrypt', async () => {
    const digest = await hashPassword('super-secret-password');
    expect(digest.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('super-secret-password', digest)).toBe(true);
    expect(await verifyPassword('wrong-password', digest)).toBe(false);
    expect(await verifyPassword('super-secret-password', 'invalid')).toBe(false);
  });

  it('validates production AUTH_SECRET and comma-separated CORS_ORIGIN', () => {
    expect(() =>
      validateEnv(ApiEnvSchema, {
        NODE_ENV: 'production',
        PINECONE_API_KEY: 'pc-test',
        REDIS_URL: 'redis://localhost:6381',
        GEMINI_API_KEY: 'gm-test',
        AUTH_SECRET: 'too-short',
      }),
    ).toThrow(/AUTH_SECRET/);

    const ok = validateEnv(ApiEnvSchema, {
      NODE_ENV: 'production',
      PINECONE_API_KEY: 'pc-test',
      REDIS_URL: 'redis://localhost:6381',
      GEMINI_API_KEY: 'gm-test',
      AUTH_SECRET: 'a'.repeat(32),
      CORS_ORIGIN: 'https://askrepo.vercel.app/, https://www.askrepo.dev',
    });

    expect(parseCorsOrigins(ok.CORS_ORIGIN)).toEqual([
      'https://askrepo.vercel.app',
      'https://www.askrepo.dev',
    ]);
  });

  it('parses session cookies and bearer headers cleanly', () => {
    expect(parseCookies('foo=bar; askrepo_session=tok%2B123; a=b')).toEqual({
      foo: 'bar',
      askrepo_session: 'tok+123',
      a: 'b',
    });

    expect(
      extractSessionToken({
        headers: { cookie: 'askrepo_session=cookie-tok' },
      } as never),
    ).toBe('cookie-tok');

    expect(
      extractSessionToken({
        headers: { authorization: 'Bearer bearer-tok' },
      } as never),
    ).toBe('bearer-tok');
  });

  it('protects repo routes, supports register/login/logout, and isolates libraries across users', async () => {
    const redis = new InMemoryRedis();
    const deleteAllMock = vi.fn().mockResolvedValue(undefined);
    const fakePinecone = {
      index: () => ({
        namespace: () => ({
          deleteAll: deleteAllMock,
        }),
      }),
    } as unknown as Pinecone;

    const app = createApp({
      corsOrigin: 'http://localhost:5173',
      redis: redis as unknown as Redis,
      ingestionQueue: { add: vi.fn() } as unknown as Queue<RepoIngestionJobData>,
      ragConfig: {
        apiKey: 'test-key',
        pinecone: fakePinecone,
        pineconeIndexName: 'askrepo-chunks',
        chatModel: 'gemini-2.5-flash',
        embeddingModel: 'gemini-embedding-001',
        thinkingBudget: 0,
        topK: 8,
        searchLimit: 15,
        rrfK: 60,
        maxToolRounds: 2,
        historyLimit: 6,
        maxReadFileLines: 250,
      },
      rateLimits: { ingestPerHour: 5, chatPerHour: 30 },
      auth: {
        sessionTtlSeconds: 3600,
        cookieSecure: false,
        appPublicUrl: 'http://localhost:5173',
        apiPublicUrl: 'http://localhost:3001',
      },
    });

    const server = app.listen(0);
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Unauthenticated access to /api/repos is rejected with 401
    const unauthRes = await fetch(`${baseUrl}/api/repos`);
    expect(unauthRes.status).toBe(401);

    // 2. Register User A
    const regARes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        name: 'Alice',
        password: 'password123',
      }),
    });
    expect(regARes.status).toBe(201);
    const cookieA = regARes.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookieA).toContain('askrepo_session=');
    const regAJson = (await regARes.json()) as { user: { id: string } };
    const aliceId = regAJson.user.id;

    // 3. Duplicate registration returns 409
    const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'ALICE@example.com',
        name: 'Alice 2',
        password: 'password123',
      }),
    });
    expect(dupRes.status).toBe(409);

    // 4. Register User B
    const regBRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'bob@example.com',
        name: 'Bob',
        password: 'password123',
      }),
    });
    expect(regBRes.status).toBe(201);
    const cookieB = regBRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    const regBJson = (await regBRes.json()) as { user: { id: string } };
    const bobId = regBJson.user.id;

    // 5. Link a shared repo to Alice, verify Bob cannot access it
    const { repo } = await upsertQueuedRepo(redis as unknown as Redis, {
      owner: 'honojs',
      name: 'hono',
      repoUrl: 'https://github.com/honojs/hono',
      defaultBranch: 'main',
      commitSha: '1234567890abcdef',
    });
    await addRepoToUserLibrary(redis as unknown as Redis, aliceId, repo.id);

    const bobGetRes = await fetch(`${baseUrl}/api/repos/${repo.id}`, {
      headers: { cookie: cookieB },
    });
    expect(bobGetRes.status).toBe(404);

    // 6. Link the same repo to Bob; Alice deleting it should NOT wipe Pinecone yet
    await addRepoToUserLibrary(redis as unknown as Redis, bobId, repo.id);

    const aliceDelRes = await fetch(`${baseUrl}/api/repos/${repo.id}`, {
      method: 'DELETE',
      headers: { cookie: cookieA },
    });
    expect(aliceDelRes.status).toBe(200);
    expect(deleteAllMock).not.toHaveBeenCalled();

    // 7. Bob still has access; once Bob deletes it, Pinecone namespace is deleted
    const bobListRes = await fetch(`${baseUrl}/api/repos`, {
      headers: { cookie: cookieB },
    });
    const bobListJson = (await bobListRes.json()) as { repos: Array<{ id: string }> };
    expect(bobListJson.repos.map((r) => r.id)).toEqual([repo.id]);

    const bobDelRes = await fetch(`${baseUrl}/api/repos/${repo.id}`, {
      method: 'DELETE',
      headers: { cookie: cookieB },
    });
    expect(bobDelRes.status).toBe(200);
    expect(deleteAllMock).toHaveBeenCalledTimes(1);

    // 8. Logout invalidates the session token
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: cookieA },
    });
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: cookieA },
    });
    const meJson = (await meAfterLogout.json()) as { authenticated: boolean };
    expect(meJson.authenticated).toBe(false);
  });
});
