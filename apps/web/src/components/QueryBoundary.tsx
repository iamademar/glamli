/**
 * Wraps a TanStack Query result with loading + error UI. Every query surface in
 * the app renders through this so failures degrade gracefully (master §1
 * "failure recovery") rather than throwing.
 */
import type { ReactNode } from "react";

interface QueryBoundaryProps<T> {
  isLoading: boolean;
  isError: boolean;
  error?: unknown;
  data: T | undefined;
  loading?: ReactNode;
  onRetry?: () => void;
  children: (data: T) => ReactNode;
}

export function QueryBoundary<T>({
  isLoading,
  isError,
  error,
  data,
  loading,
  onRetry,
  children,
}: QueryBoundaryProps<T>) {
  if (isLoading || (!isError && data === undefined)) {
    return <>{loading ?? <DefaultLoading />}</>;
  }
  if (isError) {
    return <ErrorState error={error} onRetry={onRetry} />;
  }
  return <>{children(data as T)}</>;
}

function DefaultLoading() {
  return (
    <div className="loading-stage" style={{ padding: "32px 0" }}>
      <div className="loader" />
      <div className="muted">Loading…</div>
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error?: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  return (
    <div className="card card-pad" role="alert">
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Couldn't load this</div>
      <div className="small muted" style={{ marginBottom: 12 }}>
        {message}
      </div>
      {onRetry && (
        <button className="btn btn-sm" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
