import logger from './logger';
import { onShutdown } from './processLifecycle';

export interface BatchWriterOptions<T> {
  name: string;
  write: (rows: T[]) => Promise<unknown>;
  flushMs?: number;
  maxBatch?: number;
  registerShutdown?: typeof onShutdown;
}

/**
 * Groups analytics rows into one transaction instead of one per event. Rows wait at
 * most `flushMs`; a clean shutdown flushes them, a crash can lose that last moment.
 */
export function createBatchWriter<T>({
  name, write, flushMs = 1000, maxBatch = 200, registerShutdown = onShutdown,
}: BatchWriterOptions<T>) {
  let rows: T[] = [];
  let timer: NodeJS.Timeout | null = null;
  let writing: Promise<void> = Promise.resolve();
  let registered = false;

  async function writeBatch(batch: T[]): Promise<void> {
    try {
      await write(batch);
    } catch (error: any) {
      // The insert is all or nothing, so find the bad row instead of losing its neighbours.
      // A locked database would fail every row, each after a long wait.
      if (batch.length === 1 || error?.name === 'SequelizeTimeoutError') {
        logger.error(`[${name}] Failed to write ${batch.length} rows:`, error);
        return;
      }
      for (const row of batch) await writeBatch([row]);
    }
  }

  function flush(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    if (rows.length > 0) {
      const batch = rows;
      rows = [];
      writing = writing.then(() => writeBatch(batch));
    }
    return writing;
  }

  return {
    add(row: T): void {
      // Registered on first use: hooks run in reverse, so this must come after the databases' own.
      if (!registered) {
        registered = true;
        registerShutdown(name, flush);
      }
      rows.push(row);
      if (rows.length >= maxBatch) void flush();
      else if (!timer) {
        timer = setTimeout(() => { void flush(); }, flushMs);
        timer.unref();
      }
    },
    flush,
  };
}
