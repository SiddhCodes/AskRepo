import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  public override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage:
        error instanceof Error && error.message
          ? error.message
          : 'An unexpected rendering error occurred.',
    };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary] uncaught UI error:', error, info.componentStack);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  public override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-200)] px-6 text-[var(--gray-1000)]">
        <div className="w-full max-w-md rounded-[8px] border border-[var(--gray-200)] bg-[var(--bg-100)] p-6 text-center">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-rose-200 bg-rose-50 text-rose-600 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-300">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h1 className="text-base font-semibold">Something went wrong</h1>
          <p className="mt-1.5 text-xs text-[var(--gray-900)]">
            {this.state.errorMessage}
          </p>
          <button
            type="button"
            onClick={this.handleReload}
            className="mt-5 inline-flex cursor-pointer items-center gap-1.5 rounded-[6px] bg-[var(--gray-1000)] px-4 py-2 text-xs font-medium text-[var(--bg-100)] transition hover:opacity-85"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reload Application
          </button>
        </div>
      </div>
    );
  }
}
