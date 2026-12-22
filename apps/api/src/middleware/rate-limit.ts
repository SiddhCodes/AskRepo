import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Redis } from 'ioredis';

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowStart = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local ttlMs = tonumber(ARGV[4])
local member = ARGV[5]

redis.call('ZREMRANGEBYSCORE', key, 0, windowStart)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  return { 0, count, oldest[2] or now }
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, ttlMs)
return { 1, count + 1, now }
`;

import type { AuthenticatedRequest } from './auth.js';

export interface RateLimitOptions {
  redis: Redis;
  prefix: string;
  windowMs: number;
  maxRequests: number;
  keyBy?: 'ip' | 'userOrIp';
}

export function createSlidingWindowRateLimiter({
  redis,
  prefix,
  windowMs,
  maxRequests,
  keyBy = 'userOrIp',
}: RateLimitOptions) {
  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const subject =
      keyBy === 'userOrIp' && authReq.user?.id
        ? `user:${authReq.user.id}`
        : `ip:${clientIp}`;
    const key = `ratelimit:${prefix}:${subject}`;
    const now = Date.now();
    const windowStart = now - windowMs;
    const member = `${now}-${randomUUID()}`;

    const rawResult = (await redis.eval(
      SLIDING_WINDOW_LUA,
      1,
      key,
      now.toString(),
      windowStart.toString(),
      maxRequests.toString(),
      windowMs.toString(),
      member,
    )) as [number, number, number | string];

    const allowed = Number(rawResult[0]) === 1;
    const currentCount = Number(rawResult[1]);
    const oldestScore = Number(rawResult[2]);

    res.setHeader('X-RateLimit-Limit', maxRequests.toString());
    res.setHeader(
      'X-RateLimit-Remaining',
      Math.max(0, maxRequests - currentCount).toString(),
    );

    if (!allowed) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((oldestScore + windowMs - now) / 1000),
      );
      res.setHeader('Retry-After', retryAfterSec.toString());
      res.status(429).json({
        error: `Rate limit exceeded. Try again in ${retryAfterSec} seconds.`,
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    next();
  };
}
