import { useCallback, useEffect, useState } from 'react';

export type RequestState<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ok'; data: T };

/** Run an async call on mount and whenever `key` changes; `reload` runs it again. */
export function useRequest<T>(fn: () => Promise<T>, key = '') {
  const [state, setState] = useState<RequestState<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    fn().then(
      (data) => !cancelled && setState({ status: 'ok', data }),
      (err: unknown) =>
        !cancelled &&
        setState({ status: 'error', message: err instanceof Error ? err.message : 'Something went wrong' }),
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, key]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, reload };
}
