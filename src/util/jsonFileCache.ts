import fs from 'fs/promises';

export interface CachedFile<T> {
  value: T;
  /** Changes whenever the file is rewritten or replaced. */
  stamp: string;
  mtime: Date;
}

interface Entry<T> {
  stamp: string;
  loading: Promise<CachedFile<T>>;
}

/**
 * Parses JSON files once per rewrite. Every call stats the file, so a change is
 * picked up immediately, even one made by the other process. Callers arriving during
 * a parse share it. Values are shared: never mutate them.
 *
 * Rejects when the file is missing or `derive` throws; failures are not cached.
 */
export function createJsonFileCache<T>(derive: (data: any) => T, maxEntries: number) {
  const entries = new Map<string, Entry<T>>();

  return async (file: string): Promise<CachedFile<T>> => {
    const stat = await fs.stat(file).catch((error) => {
      entries.delete(file);
      throw error;
    });
    const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;

    const hit = entries.get(file);
    if (hit?.stamp === stamp) {
      // Re-insert so the least recently used file is evicted first.
      entries.delete(file);
      entries.set(file, hit);
      return hit.loading;
    }

    const loading = fs.readFile(file, 'utf8').then((raw) => ({
      value: derive(JSON.parse(raw)),
      stamp,
      mtime: stat.mtime,
    }));
    const entry = { stamp, loading };
    entries.delete(file);
    entries.set(file, entry);
    if (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
    loading.catch(() => {
      if (entries.get(file) === entry) entries.delete(file);
    });
    return loading;
  };
}
