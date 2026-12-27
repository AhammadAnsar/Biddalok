import { useEffect, useRef, useState } from 'react';
import { DatabaseProvider } from '../db/DatabaseProvider';

/**
 * Runtime-agnostic reactive query hook backed strictly by DatabaseProvider.
 * Replaces direct `useLiveQuery(() => db.<table...>)` calls in UI components so
 * Desktop (SQLite) and Browser/PWA (Dexie) stay 100% consistent and reactive.
 */
export function useCanonicalQuery<T>(
  querier: () => Promise<T>,
  watchedDomains: readonly string[],
  deps: readonly unknown[] = []
): T | undefined {
  const [value, setValue] = useState<T | undefined>(undefined);
  const querierRef = useRef(querier);
  querierRef.current = querier;

  const domainKey = watchedDomains.join('|');

  useEffect(() => {
    let active = true;
    const domainSet = new Set(watchedDomains);

    const run = async () => {
      try {
        const result = await querierRef.current();
        if (active) setValue(result);
      } catch {
        // Keep last known value or undefined on unauthenticated pre-login reads
      }
    };

    void run();

    const unsubscribe = DatabaseProvider.subscribe((changedDomains) => {
      if (domainSet.size === 0 || changedDomains.some((d) => domainSet.has(d))) {
        void run();
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [domainKey, ...deps]);

  return value;
}

/**
 * Drop-in replacement for `useLiveQuery(querier, deps)` backed strictly by DatabaseProvider
 * change notifications (works identically on Desktop SQLite and Browser/PWA Dexie).
 */
export function useLiveCanonicalQuery<T>(
  querier: () => Promise<T> | T,
  deps?: readonly unknown[]
): T | undefined;
export function useLiveCanonicalQuery<T, D>(
  querier: () => Promise<T> | T,
  deps: readonly unknown[],
  defaultResult: D
): T | D;
export function useLiveCanonicalQuery<T, D = undefined>(
  querier: () => Promise<T> | T,
  deps: readonly unknown[] = [],
  defaultResult?: D
): T | D | undefined {
  const result = useCanonicalQuery(() => Promise.resolve(querier()), [], deps);
  return result === undefined ? defaultResult : result;
}
