import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Code2, Loader2, Lock, Mail, User } from 'lucide-react';
import { ThemeToggle } from '../components/ThemeToggle';
import { GitHubMark } from '../components/icons/GitHubMark';
import { ApiError, getGitHubAuthUrl } from '../lib/api';
import { useAuth } from '../lib/auth';

type AuthMode = 'login' | 'register';

export function AuthPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login, register, githubOAuthEnabled } = useAuth();

  const [mode, setMode] = useState<AuthMode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(
    () => searchParams.get('error'),
  );

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login({ email: email.trim(), password });
      } else {
        await register({
          email: email.trim(),
          name: name.trim(),
          password,
        });
      }
      void navigate('/', { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Authentication failed. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-[var(--bg-200)] text-[var(--gray-1000)]">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-6">
        <div className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[var(--gray-1000)] text-[var(--bg-100)]">
            <Code2 className="h-4 w-4" />
          </span>
          <span className="text-[14px] font-semibold tracking-tight text-[var(--gray-1000)]">
            AskRepo
          </span>
        </div>

        <ThemeToggle />
      </header>

      <main className="flex flex-1 flex-col items-center justify-center px-6 pb-16">
        <div className="mb-6 w-full max-w-md text-center">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--gray-1000)] sm:text-[26px]">
            Chat with any GitHub repository.
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed text-[var(--gray-900)]">
            Index public GitHub repos with Tree-sitter AST chunking and hybrid search, and get grounded answers with clickable line-level citations.
          </p>
        </div>

        <div className="w-full max-w-md rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-6">
          <div className="mb-5">
            <h2 className="text-[16px] font-semibold tracking-tight text-[var(--gray-1000)]">
              {mode === 'login' ? 'Sign in to AskRepo' : 'Create your account'}
            </h2>
            <p className="mt-1 text-[13px] text-[var(--gray-900)]">
              {mode === 'login'
                ? 'Access your indexed repositories and private chat history.'
                : 'Start indexing repositories in seconds.'}
            </p>
          </div>

          {githubOAuthEnabled && (
            <>
              <a
                href={getGitHubAuthUrl()}
                className="flex h-[38px] w-full items-center justify-center gap-2 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-200)] px-4 text-[13px] font-medium text-[var(--gray-1000)] transition hover:bg-[var(--gray-100)]"
              >
                <GitHubMark className="h-4 w-4" />
                Continue with GitHub
              </a>

              <div className="my-4 flex items-center gap-3">
                <div className="h-px flex-1 bg-[var(--gray-200)]" />
                <span className="text-[11px] font-medium tracking-wider text-[var(--gray-700)] uppercase">
                  or
                </span>
                <div className="h-px flex-1 bg-[var(--gray-200)]" />
              </div>
            </>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
            {mode === 'register' && (
              <div>
                <label
                  htmlFor="auth-name"
                  className="mb-1 block text-xs font-medium text-[var(--gray-900)]"
                >
                  Name
                </label>
                <div className="flex h-[38px] items-center gap-2.5 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-3 focus-within:border-[var(--gray-1000)]">
                  <User className="h-4 w-4 shrink-0 text-[var(--gray-700)]" />
                  <input
                    id="auth-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Ada Lovelace"
                    className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--gray-1000)] outline-none placeholder:text-[var(--gray-700)]"
                  />
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="mb-1 block text-xs font-medium text-[var(--gray-900)]"
              >
                Email
              </label>
              <div className="flex h-[38px] items-center gap-2.5 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-3 focus-within:border-[var(--gray-1000)]">
                <Mail className="h-4 w-4 shrink-0 text-[var(--gray-700)]" />
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--gray-1000)] outline-none placeholder:text-[var(--gray-700)]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="auth-password"
                className="mb-1 block text-xs font-medium text-[var(--gray-900)]"
              >
                Password
              </label>
              <div className="flex h-[38px] items-center gap-2.5 rounded-[6px] border border-[var(--gray-200)] bg-[var(--bg-100)] px-3 focus-within:border-[var(--gray-1000)]">
                <Lock className="h-4 w-4 shrink-0 text-[var(--gray-700)]" />
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={mode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    mode === 'register'
                      ? 'Minimum 8 characters'
                      : 'Enter your password'
                  }
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--gray-1000)] outline-none placeholder:text-[var(--gray-700)]"
                />
              </div>
            </div>

            {error && (
              <div className="rounded-[6px] border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/40 dark:text-rose-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-[38px] w-full cursor-pointer items-center justify-center gap-2 rounded-[6px] bg-[var(--gray-1000)] px-4 text-[13px] font-medium text-[var(--bg-100)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {mode === 'login' ? 'Signing in...' : 'Creating account...'}
                </>
              ) : (
                <>
                  {mode === 'login' ? 'Sign In' : 'Create Account'}
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </form>

          <div className="mt-5 border-t border-[var(--gray-200)] pt-4 text-center text-xs text-[var(--gray-900)]">
            {mode === 'login' ? (
              <>
                Don&apos;t have an account?{' '}
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setError(null);
                  }}
                  className="cursor-pointer font-semibold text-[var(--gray-1000)] underline underline-offset-2"
                >
                  Create one
                </button>
              </>
            ) : (
              <>
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className="cursor-pointer font-semibold text-[var(--gray-1000)] underline underline-offset-2"
                >
                  Sign in
                </button>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
