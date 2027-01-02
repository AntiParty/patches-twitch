import { CommandUsage } from '@/db';
import { memoizeAsync } from '@/util/memoizeAsync';

export interface PlatformCommandStatsDependencies {
  countCommands: () => Promise<number>;
}

export function createPlatformCommandStats(deps: PlatformCommandStatsDependencies) {
  return {
    getCommandsProcessed: () => deps.countCommands(),
  };
}

export const platformCommandStats = createPlatformCommandStats({
  // Counts every row ever recorded, and the public stats endpoints call it per request.
  countCommands: memoizeAsync(() => CommandUsage.count(), 15_000),
});
