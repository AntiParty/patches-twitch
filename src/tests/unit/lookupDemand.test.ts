import { strict as assert } from 'assert';
import { classifyLookup, createLookupDemand, type LookupDemandStore } from '@/services/lookupDemand.service';

function memoryStore(overrides: Partial<LookupDemandStore> = {}) {
  const rows: Array<{ channel: string; outcome: string; query: string | null }> = [];
  const store: LookupDemandStore = {
    insert: async (row) => { rows.push(row); },
    countByOutcome: async () => ({}),
    topMissedQueries: async () => [],
    ...overrides,
  };
  return { rows, store };
}

describe('classifyLookup', () => {
  it('separates answered, viewer misses and the streamer being unranked', () => {
    assert.equal(classifyLookup({ isViewerLookup: true, found: true }), 'found');
    assert.equal(classifyLookup({ isViewerLookup: true, found: false }), 'not_found');
    assert.equal(classifyLookup({ isViewerLookup: false, found: false }), 'own_unranked');
  });
});

describe('lookupDemand', () => {
  it('keeps the normalized query only for viewer misses', async () => {
    const { rows, store } = memoryStore();
    const demand = createLookupDemand(store);
    await demand.recordLookup({ channel: 'a', outcome: 'not_found', query: '  SomeBody#1234 ' });
    await demand.recordLookup({ channel: 'a', outcome: 'found', query: 'lamp#5944' });
    assert.deepEqual(rows.map((r) => r.query), ['somebody#1234', null]);
  });

  it('never throws when storage fails', async () => {
    const { store } = memoryStore({ insert: async () => { throw new Error('disk full'); } });
    await createLookupDemand(store).recordLookup({ channel: 'a', outcome: 'found' });
  });

  it('summarizes totals and unanswered requests over the window', async () => {
    const now = new Date('2026-12-15T00:00:00Z');
    let since: Date | undefined;
    const { store } = memoryStore({
      countByOutcome: async (s) => { since = s; return { found: 70, not_found: 25, own_unranked: 5 }; },
      topMissedQueries: async () => [{ query: 'ghost#1', count: 4 }],
    });
    const summary = await createLookupDemand(store, () => now).getLookupSummary(30);
    assert.deepEqual(summary, { days: 30, total: 100, unanswered: 30, topMisses: [{ query: 'ghost#1', count: 4 }] });
    assert.equal(since?.toISOString(), '2026-11-15T00:00:00.000Z');
  });
});
