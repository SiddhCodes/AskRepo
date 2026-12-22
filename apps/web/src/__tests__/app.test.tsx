import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ChatSseEvent } from '@askrepo/shared';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { streamRepoChat } from '../lib/api';
import { ThemeProvider } from '../lib/theme';
import { AuthPage } from '../pages/AuthPage';
import { LandingPage } from '../pages/LandingPage';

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

  it('renders LandingPage with symmetrical flow SVG, 4 stage pills, interactive stage animations, and red/green diff citations', () => {
    const { container } = render(
      <ThemeProvider>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(
      screen.getByRole('heading', {
        name: /Ask any repository\.\s*Get line-cited AI answers\./i,
      }),
    ).toBeTruthy();

    // 4 stage pills (rendered in both responsive mobile grid and desktop line overlay)
    for (const stage of ['Clone', 'Parse', 'Embed', 'Cite']) {
      expect(screen.getAllByText(stage).length).toBeGreaterThanOrEqual(1);
    }

    // Clicking a stage pill activates the pill and its matching pipeline card
    const parseButtons = screen.getAllByRole('button', { name: 'Parse' });
    fireEvent.click(parseButtons[0]!);
    expect(parseButtons[0]!.getAttribute('data-active')).toBe('true');
    const parsingCard = screen
      .getByText('Tree-sitter AST Chunking')
      .closest('button');
    expect(parsingCard?.getAttribute('data-active')).toBe('true');

    // SVG structure: center stem at x=546 and mirrored curves
    const svg = container.querySelector('svg[viewBox="0 0 1092 280"]');
    expect(svg).toBeTruthy();
    expect(svg?.querySelector('path[d="M546 170V278"]')).toBeTruthy();
    expect(
      svg?.querySelector('use[transform="translate(1092 0) scale(-1 1)"]'),
    ).toBeTruthy();

    // Hero clean chat bar at stem drop renders prompt input and citation link
    expect(
      screen.getByPlaceholderText('Ask a question about any GitHub repo...'),
    ).toBeTruthy();
    expect(screen.getByText('retrieval.ts:27-33', { selector: 'a' })).toBeTruthy();

    // Detailed sections present
    expect(
      screen.getByText('From any public GitHub URL to indexed code chunks.'),
    ).toBeTruthy();
    expect(
      screen.getByText('Explorer, Code Viewer, and Chat side by side.'),
    ).toBeTruthy();

    // Interactive citation chip switches preview file and line range
    fireEvent.click(screen.getByRole('button', { name: 'qa.service.ts:20-27' }));
    expect(
      screen.getAllByText('apps/api/src/services/qa.service.ts'),
    ).toHaveLength(2);
    expect(screen.getByText('L20–L27')).toBeTruthy();
  });

  it('initializes AuthPage in register mode when ?mode=register is present', () => {
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/login?mode=register']}>
          <AuthPage />
        </MemoryRouter>
      </ThemeProvider>,
    );

    expect(screen.getByText('Create your account')).toBeTruthy();
    expect(screen.getByLabelText('Name')).toBeTruthy();
  });
});
