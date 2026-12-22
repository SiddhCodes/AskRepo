import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ChatSseEvent } from '@askrepo/shared';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { streamRepoChat } from '../lib/api';
import { ThemeProvider } from '../lib/theme';
import { AuthPage } from '../pages/AuthPage';

const mockLogin = vi.fn();
const mockRegister = vi.fn();

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    user: null,
    loading: false,
    githubOAuthEnabled: true,
    refreshSession: vi.fn(),
    login: mockLogin,
    register: mockRegister,
    logout: vi.fn(),
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('AskRepo web frontend', () => {
  it('renders AuthPage with project heading, GitHub OAuth button, and Sign In / Create Account toggle', () => {
    render(
      <ThemeProvider>
        <MemoryRouter>
          <AuthPage />
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(
      screen.getByText('Chat with any GitHub repository.'),
    ).toBeTruthy();
    expect(screen.getByText('Sign in to AskRepo')).toBeTruthy();
    expect(screen.getByText('Continue with GitHub')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Create one' }));
    expect(screen.getByText('Create your account')).toBeTruthy();
    expect(screen.getByLabelText('Name')).toBeTruthy();
  });

  it('catches rendering exceptions inside ErrorBoundary and displays reload fallback', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    function BrokenComponent(): never {
      throw new Error('Boom during render');
    }

    render(
      <ErrorBoundary>
        <BrokenComponent />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText('Boom during render')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Reload Application/i }),
    ).toBeTruthy();

    consoleSpy.mockRestore();
  });

  it('ignores malformed SSE JSON frames in streamRepoChat and delivers valid events', async () => {
    const encoder = new TextEncoder();
    const ssePayload = [
      'event: token\ndata: {malformed-json\n\n',
      'event: token\ndata: {"type":"token","sessionId":"s1","token":"Hello"}\n\n',
      'event: done\ndata: {"type":"done","sessionId":"s1","messageId":"m1","content":"Hello","citations":[]}\n\n',
    ].join('');

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ),
    );

    const events: ChatSseEvent[] = [];
    await streamRepoChat({
      repoId: 'repo-1234',
      sessionId: 's1',
      message: 'hi',
      onEvent: (event) => events.push(event),
    });

    expect(events.map((e) => e.type)).toEqual(['token', 'done']);
  });
});
