import fs from 'fs/promises';

/**
 * Write a file so readers never see a partial copy: write to a sibling temp
 * file, then rename over the target (atomic on the same volume).
 */
export async function writeFileAtomic(filePath: string, data: string): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmp, data, 'utf8');
    await fs.rename(tmp, filePath);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Run `task` one at a time. Callers arriving while a run is in flight share a
 * single follow-up run instead of stacking up, so bursts collapse to at most
 * one extra execution.
 */
export function createSerialRunner<T>(task: () => Promise<T>) {
  let running: Promise<T> | null = null;
  let queued: Promise<T> | null = null;

  const start = (): Promise<T> => {
    const current = task().finally(() => {
      if (running === current) running = null;
    });
    running = current;
    return current;
  };

  return (): Promise<T> => {
    if (!running) return start();
    if (!queued) {
      queued = running.catch(() => undefined).then(() => {
        queued = null;
        return start();
      });
    }
    return queued;
  };
}
