/**
 * Tiny zero-dependency primitives for bounded in-memory caches and in-flight
 * promise coalescing. Every helper preserves Map/Set insertion order semantics:
 * - LRU helpers promote accessed/written keys to most-recent position.
 * - FIFO helpers evict oldest insertions without reordering existing keys.
 * - coalesceInFlight deduplicates concurrent work per key and clears the slot
 *   on both resolution and rejection (identity-checked to avoid racing resets).
 */

export function getLru<K, V>(cache: Map<K, V>, key: K): V | undefined {
  const value = cache.get(key);
  if (value === undefined && !cache.has(key)) return undefined;
  cache.delete(key);
  cache.set(key, value as V);
  return value;
}

export function setLru<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (maxSize <= 0) {
    cache.clear();
    return;
  }
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > maxSize) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function setFifo<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (maxSize <= 0) {
    cache.clear();
    return;
  }
  if (!cache.has(key)) {
    while (cache.size >= maxSize) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  cache.set(key, value);
}

export function addFifo<V>(set: Set<V>, value: V, maxSize: number): void {
  if (maxSize <= 0) {
    set.clear();
    return;
  }
  if (set.has(value)) return;
  while (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
  set.add(value);
}

export function coalesceInFlight<K, V>(inFlight: Map<K, Promise<V>>, key: K, run: () => Promise<V>): Promise<V> {
  const existing = inFlight.get(key);
  if (existing) return existing;
  let started: Promise<V>;
  try {
    started = run();
  } catch (error) {
    return Promise.reject(error);
  }
  const promise = started.finally(() => {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}
