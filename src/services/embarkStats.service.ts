import type { Request, Response } from 'express';
import logger from '@/util/logger';

export interface EmbarkStatsDependencies {
  countStreamers: () => Promise<number>;
  countCreatedPredictions: () => Promise<number>;
  getCommandsProcessed: () => number | Promise<number>;
  getApiRequests: () => number;
  /** Channels with at least one successful command in the last 7 days. */
  countWeeklyActiveChannels: () => Promise<number>;
  /** Leaderboard lookups in the last 30 days, and how many found nobody. */
  getLookupSummary: () => Promise<{ total: number; unanswered: number }>;
}

export function createEmbarkStatsHandler(deps: EmbarkStatsDependencies) {
  return async (_req: Request, res: Response) => {
    try {
      const [streamers, predictionsCreated, commandsProcessed, weeklyActiveChannels, lookups] = await Promise.all([
        deps.countStreamers(),
        deps.countCreatedPredictions(),
        deps.getCommandsProcessed(),
        deps.countWeeklyActiveChannels(),
        deps.getLookupSummary(),
      ]);

      res.json({
        streamers,
        commandsProcessed,
        predictionsCreated,
        apiRequests: deps.getApiRequests(),
        weeklyActiveChannels,
        lookups: { total: lookups.total, unanswered: lookups.unanswered, days: 30 },
      });
    } catch (error) {
      logger.warn('[embark] unable to load platform stats', { error });
      res.status(503).json({ error: 'Embark stats are temporarily unavailable' });
    }
  };
}
