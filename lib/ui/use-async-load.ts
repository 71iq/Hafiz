import { useEffect, useRef, useState } from "react";

export type LoadKey = string | number;

export type KeyedLoad<T> =
  | { key: LoadKey; value: T; failed?: false }
  | { key: LoadKey; failed: true; value?: undefined }
  | null;

export function loadedValue<T>(state: KeyedLoad<T>, key: LoadKey | null): T | undefined {
  return key !== null && state && !state.failed && state.key === key ? state.value : undefined;
}

export function loadFailed<T>(state: KeyedLoad<T>, key: LoadKey | null): boolean {
  return key !== null && state?.key === key && state.failed === true;
}

/**
 * Runs an async loader whenever `key` changes (and is non-null), keeping the result stamped with
 * `key` so stale responses are ignored even across rapid key transitions.
 */
export function useKeyedLoad<T>(
  key: LoadKey | null,
  loader: () => Promise<T>,
  warnLabel?: string,
  scope?: unknown,
  scope2?: unknown,
): KeyedLoad<T> {
  const [state, setState] = useState<KeyedLoad<T>>(null);
  const latest = useRef({ loader, warnLabel });
  latest.current = { loader, warnLabel };

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    latest.current
      .loader()
      .then((value) => {
        if (!cancelled) setState({ key, value });
      })
      .catch((error) => {
        if (latest.current.warnLabel) console.warn(latest.current.warnLabel, error);
        if (!cancelled) setState({ key, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [key, scope, scope2]);

  return state;
}

/**
 * Loads an async value whenever `key` changes, cancelling stale loads on unmount or key change.
 * When `key` is null, resets to `fallback`.
 */
export function useAsyncValue<T>(
  key: LoadKey | null,
  loader: () => Promise<T>,
  fallback: T,
  warnLabel?: string,
  scope?: unknown,
  scope2?: unknown,
): T {
  const [value, setValue] = useState<T>(fallback);
  const latest = useRef({ loader, fallback, warnLabel });
  latest.current = { loader, fallback, warnLabel };

  useEffect(() => {
    if (key === null) {
      setValue(latest.current.fallback);
      return;
    }
    let cancelled = false;
    latest.current
      .loader()
      .then((next) => {
        if (!cancelled) setValue(next);
      })
      .catch((error) => {
        if (latest.current.warnLabel) console.warn(latest.current.warnLabel, error);
        if (!cancelled) setValue(latest.current.fallback);
      });
    return () => {
      cancelled = true;
    };
  }, [key, scope, scope2]);

  return value;
}
