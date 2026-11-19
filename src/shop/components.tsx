import type { ReactNode } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import type { RequestState } from './useRequest';

/** Renders loading / error / content for a useRequest result. */
export function RequestView<T>({
  state,
  onRetry,
  children,
}: {
  state: RequestState<T>;
  onRetry: () => void;
  children: (data: T) => ReactNode;
}) {
  if (state.status === 'loading') {
    return (
      <div className="notice">
        <Loader2 className="spin" size={22} />
        Loading…
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="notice notice--error" role="alert">
        <AlertTriangle size={22} />
        <strong>Something went wrong</strong>
        <span>{state.message}. Please try again.</span>
        <button className="btn" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  return <>{children(state.data)}</>;
}

export const money = (n: number) => `$${n.toFixed(2)}`;
