import { Router, type Request, type Response } from 'express';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  AuthLoginRequestSchema,
  AuthRegisterRequestSchema,
} from '@askrepo/shared';
import {
  EmailAlreadyExistsError,
  authenticateEmailUser,
  consumeOAuthState,
  createAuthSession,
  createEmailUser,
  createOAuthState,
  deleteAuthSession,
  toPublicUser,
  upsertGitHubUser,
} from '@askrepo/shared/db';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { createSlidingWindowRateLimiter } from '../middleware/rate-limit.js';
import {
  clearSessionCookie,
  setSessionCookie,
} from '../utils/cookies.js';
import { HttpError } from '../utils/http-error.js';

export interface AuthRouterDeps {
  redis: Redis;
  sessionTtlSeconds: number;
  cookieSecure: boolean;
  appPublicUrl: string;
  apiPublicUrl: string;
  githubOAuth?: {
    clientId: string;
    clientSecret: string;
    callbackUrl?: string;
  };
}

const GitHubTokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

const GitHubUserProfileSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  avatar_url: z.string().url().optional(),
});

const GitHubEmailListSchema = z.array(
  z.object({
    email: z.string().email(),
    primary: z.boolean(),
    verified: z.boolean(),
  }),
);

function resolveSameSite(
  cookieSecure: boolean,
  appPublicUrl: string,
  apiPublicUrl: string,
): 'lax' | 'none' {
  if (!cookieSecure) {
    return 'lax';
  }
  try {
    const appOrigin = new URL(appPublicUrl).origin;
    const apiOrigin = new URL(apiPublicUrl).origin;
    return appOrigin === apiOrigin ? 'lax' : 'none';
  } catch {
    return 'none';
  }
}

export function createAuthRouter({
  redis,
  sessionTtlSeconds,
  cookieSecure,
  appPublicUrl,
  apiPublicUrl,
  githubOAuth,
}: AuthRouterDeps): Router {
  const router = Router();
  const isGitHubEnabled = Boolean(
    githubOAuth?.clientId && githubOAuth?.clientSecret,
  );
  const sameSite = resolveSameSite(cookieSecure, appPublicUrl, apiPublicUrl);

  const authRateLimiter = createSlidingWindowRateLimiter({
    redis,
    prefix: 'auth-attempts',
    windowMs: 15 * 60 * 1000,
    maxRequests: 25,
    keyBy: 'ip',
  });

  router.get('/me', (req: AuthenticatedRequest, res: Response) => {
    res.status(200).json({
      authenticated: Boolean(req.user),
      user: req.user ?? null,
      providers: {
        github: isGitHubEnabled,
      },
    });
  });

  router.post(
    '/register',
    authRateLimiter,
    async (req: Request, res: Response) => {
      const parsed = AuthRegisterRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid registration payload', parsed.error.flatten());
      }

      try {
        const user = await createEmailUser(redis, parsed.data);
        const { token } = await createAuthSession(
          redis,
          user.id,
          sessionTtlSeconds,
        );
        setSessionCookie(res, token, {
          maxAgeSeconds: sessionTtlSeconds,
          secure: cookieSecure,
          sameSite,
        });

        res.status(201).json({
          user: toPublicUser(user),
        });
      } catch (err) {
        if (err instanceof EmailAlreadyExistsError) {
          throw new HttpError(409, err.message);
        }
        throw err;
      }
    },
  );

  router.post(
    '/login',
    authRateLimiter,
    async (req: Request, res: Response) => {
      const parsed = AuthLoginRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, 'Invalid login payload', parsed.error.flatten());
      }

      const user = await authenticateEmailUser(redis, parsed.data);
      if (!user) {
        throw new HttpError(401, 'Invalid email or password');
      }

      const { token } = await createAuthSession(
        redis,
        user.id,
        sessionTtlSeconds,
      );
      setSessionCookie(res, token, {
        maxAgeSeconds: sessionTtlSeconds,
        secure: cookieSecure,
        sameSite,
      });

      res.status(200).json({
        user: toPublicUser(user),
      });
    },
  );

  router.post('/logout', async (req: AuthenticatedRequest, res: Response) => {
    if (req.authToken) {
      await deleteAuthSession(redis, req.authToken);
    }
    clearSessionCookie(res, { secure: cookieSecure, sameSite });
    res.status(200).json({ ok: true });
  });

  router.get('/github', async (_req: Request, res: Response) => {
    if (!isGitHubEnabled || !githubOAuth) {
      throw new HttpError(
        501,
        'GitHub OAuth is not configured on this server.',
      );
    }

    const state = await createOAuthState(redis);
    const callbackUrl =
      githubOAuth.callbackUrl ??
      `${apiPublicUrl.replace(/\/+$/, '')}/api/auth/github/callback`;

    const authorizeUrl = new URL('https://github.com/login/oauth/authorize');
    authorizeUrl.searchParams.set('client_id', githubOAuth.clientId);
    authorizeUrl.searchParams.set('redirect_uri', callbackUrl);
    authorizeUrl.searchParams.set('scope', 'read:user user:email');
    authorizeUrl.searchParams.set('state', state);

    res.redirect(302, authorizeUrl.toString());
  });

  router.get('/github/callback', async (req: Request, res: Response) => {
    const baseRedirect = appPublicUrl.replace(/\/+$/, '');
    const redirectWithError = (reason: string) => {
      res.redirect(
        302,
        `${baseRedirect}/login?error=${encodeURIComponent(reason)}`,
      );
    };

    if (!isGitHubEnabled || !githubOAuth) {
      redirectWithError('GitHub OAuth is not configured on this server.');
      return;
    }

    const code = typeof req.query['code'] === 'string' ? req.query['code'] : '';
    const state =
      typeof req.query['state'] === 'string' ? req.query['state'] : '';

    if (!code || !state) {
      redirectWithError('GitHub authorization was cancelled or incomplete.');
      return;
    }

    const validState = await consumeOAuthState(redis, state);
    if (!validState) {
      redirectWithError('GitHub login session expired. Please try again.');
      return;
    }

    try {
      const callbackUrl =
        githubOAuth.callbackUrl ??
        `${apiPublicUrl.replace(/\/+$/, '')}/api/auth/github/callback`;

      const tokenResponse = await fetch(
        'https://github.com/login/oauth/access_token',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            client_id: githubOAuth.clientId,
            client_secret: githubOAuth.clientSecret,
            code,
            redirect_uri: callbackUrl,
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );

      const tokenJson: unknown = await tokenResponse.json();
      const parsedToken = GitHubTokenResponseSchema.safeParse(tokenJson);
      if (!parsedToken.success || !parsedToken.data.access_token) {
        redirectWithError(
          parsedToken.success
            ? (parsedToken.data.error_description ??
                parsedToken.data.error ??
                'GitHub token exchange failed.')
            : 'GitHub token exchange failed.',
        );
        return;
      }

      const accessToken = parsedToken.data.access_token;
      const ghHeaders = {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'AskRepo-Auth',
      };

      const profileResponse = await fetch('https://api.github.com/user', {
        headers: ghHeaders,
        signal: AbortSignal.timeout(15_000),
      });
      if (!profileResponse.ok) {
        redirectWithError('Failed to fetch GitHub user profile.');
        return;
      }

      const profileJson: unknown = await profileResponse.json();
      const parsedProfile = GitHubUserProfileSchema.safeParse(profileJson);
      if (!parsedProfile.success) {
        redirectWithError('Invalid GitHub user profile received.');
        return;
      }

      let resolvedEmail = parsedProfile.data.email ?? null;
      if (!resolvedEmail) {
        const emailsResponse = await fetch(
          'https://api.github.com/user/emails',
          {
            headers: ghHeaders,
            signal: AbortSignal.timeout(15_000),
          },
        );
        if (emailsResponse.ok) {
          const emailsJson: unknown = await emailsResponse.json();
          const parsedEmails = GitHubEmailListSchema.safeParse(emailsJson);
          if (parsedEmails.success) {
            const primaryVerified = parsedEmails.data.find(
              (e) => e.primary && e.verified,
            );
            const anyVerified = parsedEmails.data.find((e) => e.verified);
            resolvedEmail =
              primaryVerified?.email ??
              anyVerified?.email ??
              parsedEmails.data[0]?.email ??
              null;
          }
        }
      }

      if (!resolvedEmail) {
        redirectWithError(
          'Could not retrieve a verified email address from GitHub.',
        );
        return;
      }

      const user = await upsertGitHubUser(redis, {
        githubId: String(parsedProfile.data.id),
        email: resolvedEmail,
        name: parsedProfile.data.name?.trim() || parsedProfile.data.login,
        avatarUrl: parsedProfile.data.avatar_url,
        githubUsername: parsedProfile.data.login,
      });

      const { token } = await createAuthSession(
        redis,
        user.id,
        sessionTtlSeconds,
      );
      setSessionCookie(res, token, {
        maxAgeSeconds: sessionTtlSeconds,
        secure: cookieSecure,
        sameSite,
      });

      res.redirect(302, `${baseRedirect}/`);
    } catch (err) {
      console.error('[auth:github] callback failed:', err);
      redirectWithError('GitHub sign-in failed. Please try again.');
    }
  });

  return router;
}
