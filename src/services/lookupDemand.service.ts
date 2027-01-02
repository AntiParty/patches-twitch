/**
 * Lookup demand: how often `!rank` could not answer because the player is not on
 * the leaderboard we can read (top 10,000 only). Backs the "unanswered requests"
 * number in the Embark briefing.
 *
 * Interface: recordLookup() after every leaderboard lookup, getLookupSummary() to read.
 */
import { Op, fn, col } from 'sequelize';
import { LookupOutcome, metricsDbReady } from '@/dbMetrics';
import { createBatchWriter } from '@/util/batchWriter';
import logger from '@/util/logger';

/** found: answered. not_found: a viewer asked about someone we can't see. own_unranked: the streamer's own account is off the board. */
export type LookupOutcomeKind = 'found' | 'not_found' | 'own_unranked';

export interface LookupSummary {
  days: number;
  total: number;
  unanswered: number;
  topMisses: Array<{ query: string; count: number }>;
}

export function classifyLookup(input: { isViewerLookup: boolean; found: boolean }): LookupOutcomeKind {
  if (input.found) return 'found';
  return input.isViewerLookup ? 'not_found' : 'own_unranked';
}

export function normalizeQuery(query: string): string {
  return query.toLowerCase().trim().slice(0, 50);
}

export interface LookupDemandStore {
  insert(row: { channel: string; outcome: LookupOutcomeKind; query: string | null }): Promise<void>;
  countByOutcome(since: Date): Promise<Record<string, number>>;
  topMissedQueries(since: Date, limit: number): Promise<Array<{ query: string; count: number }>>;
}

export function createLookupDemand(store: LookupDemandStore, now: () => Date = () => new Date()) {
  return {
    /** Never throws: analytics must not break a chat command. */
    async recordLookup(input: { channel: string; outcome: LookupOutcomeKind; query?: string }): Promise<void> {
      try {
        await store.insert({
          channel: input.channel,
          outcome: input.outcome,
          // Only misses keep the query; it is the "who are viewers looking for" signal.
          query: input.outcome === 'not_found' && input.query ? normalizeQuery(input.query) : null,
        });
      } catch (error) {
        logger.debug('[lookup-demand] failed to record lookup', { error });
      }
    },

    async getLookupSummary(days = 30): Promise<LookupSummary> {
      const since = new Date(now().getTime() - days * 24 * 60 * 60 * 1000);
      const [counts, topMisses] = await Promise.all([
        store.countByOutcome(since),
        store.topMissedQueries(since, 10),
      ]);
      const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
      const unanswered = (counts.not_found ?? 0) + (counts.own_unranked ?? 0);
      return { days, total, unanswered, topMisses };
    },
  };
}

const lookupWriter = createBatchWriter<Record<string, unknown>>({
  name: 'lookup-demand',
  write: async (rows) => {
    await metricsDbReady;
    await LookupOutcome.bulkCreate(rows);
  },
});

export const lookupDemand = createLookupDemand({
  async insert(row) {
    lookupWriter.add({ ...row, timestamp: new Date() });
  },
  async countByOutcome(since) {
    await metricsDbReady;
    const rows = await LookupOutcome.findAll({
      attributes: ['outcome', [fn('COUNT', col('id')), 'count']],
      where: { timestamp: { [Op.gte]: since } },
      group: ['outcome'],
      raw: true,
    }) as unknown as Array<{ outcome: string; count: number | string }>;
    return Object.fromEntries(rows.map((row) => [row.outcome, Number(row.count)]));
  },
  async topMissedQueries(since, limit) {
    await metricsDbReady;
    const rows = await LookupOutcome.findAll({
      attributes: ['query', [fn('COUNT', col('id')), 'count']],
      where: { timestamp: { [Op.gte]: since }, outcome: 'not_found', query: { [Op.not]: null } },
      group: ['query'],
      order: [[fn('COUNT', col('id')), 'DESC']],
      limit,
      raw: true,
    }) as unknown as Array<{ query: string; count: number | string }>;
    return rows.map((row) => ({ query: row.query, count: Number(row.count) }));
  },
});
