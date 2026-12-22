import type { Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'askrepo_session';

export interface SessionCookieOptions {
  maxAgeSeconds: number;
  secure: boolean;
  sameSite?: 'lax' | 'none' | 'strict';
}

/**
 * Parses an HTTP `Cookie` header into decoded key/value pairs.
 */
export function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) {
    return result;
  }

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!key) {
      continue;
    }
    try {
      result[key] = decodeURIComponent(rawValue);
    } catch {
      result[key] = rawValue;
    }
  }

  return result;
}

/**
 * Sets the HttpOnly authentication session cookie on an Express response.
 */
export function setSessionCookie(
  res: Response,
  token: string,
  options: SessionCookieOptions,
): void {
  const sameSite = options.sameSite ?? (options.secure ? 'none' : 'lax');
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: options.secure,
    sameSite,
    path: '/',
    maxAge: options.maxAgeSeconds * 1000,
  });
}

/**
 * Clears the authentication session cookie on an Express response.
 */
export function clearSessionCookie(
  res: Response,
  options: Pick<SessionCookieOptions, 'secure' | 'sameSite'>,
): void {
  const sameSite = options.sameSite ?? (options.secure ? 'none' : 'lax');
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: options.secure,
    sameSite,
    path: '/',
  });
}

/**
 * Extracts a session token from the session cookie or `Authorization: Bearer` header.
 */
export function extractSessionToken(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken && cookieToken.trim().length > 0) {
    return cookieToken.trim();
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (bearer.length > 0) {
      return bearer;
    }
  }

  return null;
}
