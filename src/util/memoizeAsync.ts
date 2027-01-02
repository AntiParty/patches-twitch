/**
 * Shares one result between callers for `ttlMs`, and one in-flight load between
 * concurrent callers. Failures are not kept. The value is shared: never mutate it.
 */
export function memoizeAsync<T>(load: () => Promise<T>, ttlMs: number, now: () => number = Date.now): () => Promise<T> {
  let cached: { value: T; expiresAt: number } | null = null;
  let pending: Promise<T> | null = null;

  return () => {
    if (cached && now() < cached.expiresAt) return Promise.resolve(cached.value);
    pending ??= load()
      .then((value) => {
        cached = { value, expiresAt: now() + ttlMs };
        return value;
      })
      .finally(() => { pending = null; });
    return pending;
  };
}
