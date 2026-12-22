import type { NextFunction, Request, Response } from 'express';
import type { Redis } from 'ioredis';
import {
  getAuthSessionByToken,
  toPublicUser,
  type PublicUser,
} from '@askrepo/shared/db';
import { extractSessionToken } from '../utils/cookies.js';
import { HttpError } from '../utils/http-error.js';

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
  authToken?: string;
}

/**
 * Attaches `req.user` and `req.authToken` if a valid session token is present,
 * without rejecting unauthenticated requests.
 */
export function createAttachAuthMiddleware(redis: Redis) {
  return async (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const token = extractSessionToken(req);
    if (!token) {
      next();
      return;
    }

    const resolved = await getAuthSessionByToken(redis, token);
    if (resolved) {
      req.user = toPublicUser(resolved.user);
      req.authToken = token;
    }

    next();
  };
}

/**
 * Rejects requests that do not have an authenticated session attached.
 */
export function requireAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    throw new HttpError(401, 'Authentication required');
  }
  next();
}

/**
 * Returns the authenticated user or throws `401` if missing.
 */
export function getAuthenticatedUser(req: AuthenticatedRequest): PublicUser {
  if (!req.user) {
    throw new HttpError(401, 'Authentication required');
  }
  return req.user;
}
