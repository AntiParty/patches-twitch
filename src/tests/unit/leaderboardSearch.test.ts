import { strict as assert } from 'assert';
import { findPlayerById, indexLeaderboard, playerAtRank, searchPlayer } from '@/util/leaderboardSearch';

// Minimal leaderboard fixtures — only the fields searchPlayer touches.
const board = [
  { name: 'lamp#5944', rank: 12, rankScore: 60000, league: 'Ruby' },
  { name: 'lamp#1111', rank: 480, rankScore: 50100, league: 'Ruby' },
  { name: 'lamplighter#0001', rank: 3, rankScore: 70000, league: 'Ruby' },
  { name: 'ninjawarrior#9999', rank: 1, rankScore: 90000, league: 'Ruby' },
];

describe('searchPlayer (shared leaderboard matcher)', () => {
  it('returns the exact full-id match', () => {
    const p = searchPlayer(board, 'lamp#5944');
    assert.equal(p?.rank, 12);
  });

  it('is case-insensitive on the full id', () => {
    const p = searchPlayer(board, 'LAMP#5944');
    assert.equal(p?.rank, 12);
  });

  it('never falls back to a same-name account with a different tag', () => {
    // "lamp#0000" is absent; "lamp#5944" is a different person and must not match.
    assert.equal(searchPlayer(board, 'lamp#0000'), null);
  });

  it('does NOT match a different, longer-named player when the tag is absent', () => {
    // The peakUpdater bug: "ninja#1234" wrongly matched "ninjawarrior#9999".
    const p = searchPlayer(board, 'ninja#1234');
    assert.equal(p, null);
  });

  it('matches a tag-less query by exact name part (not a prefix of a longer name)', () => {
    // Users who linked without a #tag must still resolve. "lamp" must hit a
    // "lamp#..." account, never "lamplighter#0001".
    const p = searchPlayer(board, 'lamp');
    assert.ok(p, 'expected a name-part match');
    assert.equal(p!.name.split('#')[0], 'lamp');
  });

  it('returns null when nothing matches', () => {
    assert.equal(searchPlayer(board, 'whoisthis#4242'), null);
  });

  it('returns the closest name when fuzzy matching is enabled', () => {
    const fuzzyBoard = [
      ...board,
      { name: 'twitch-ant#4242', rank: 99, rankScore: 55000, league: 'Diamond' },
    ];
    const p = searchPlayer(fuzzyBoard, 'antiparty', { fuzzy: true });
    assert.equal(p?.name, 'twitch-ant#4242');
  });

  it('uses the best rank to break fuzzy similarity ties', () => {
    const tied = [
      { name: 'cat#1111', rank: 20 },
      { name: 'bat#2222', rank: 5 },
    ];
    assert.equal(searchPlayer(tied, 'hat', { fuzzy: true })?.name, 'bat#2222');
  });

  it('keeps strict callers from receiving an unrelated fuzzy match', () => {
    assert.equal(searchPlayer(board, 'totally-different'), null);
  });

  it('returns null for null data', () => {
    assert.equal(searchPlayer(null, 'lamp#5944'), null);
  });
});

/** The matcher before boards were indexed: plain scans, scoring every player. */
function referenceSearch(data: any[], query: string, fuzzy: boolean): any | null {
  const q = query.toLowerCase().trim();
  if (!q) return null;
  const exact = data.find((p) => p.name.toLowerCase() === q);
  if (exact) return exact;
  if (q.includes('#')) return null;
  const namePart = (p: any) => p.name.toLowerCase().split('#')[0];
  const byRank = (a: any, b: any) => a.rank - b.rank;
  const same = data.filter((p) => namePart(p) === q).sort(byRank);
  if (same.length) return same[0];
  const starts = data.filter((p) => namePart(p).startsWith(q)).sort(byRank);
  if (starts.length) return starts[0];
  if (!fuzzy) return null;

  const distance = (left: string, right: string) => {
    const previous = Array.from({ length: right.length + 1 }, (_, i) => i);
    for (let i = 1; i <= left.length; i += 1) {
      const current = [i];
      for (let j = 1; j <= right.length; j += 1) {
        current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1));
      }
      previous.splice(0, previous.length, ...current);
    }
    return previous[right.length];
  };
  const score = (candidate: string) => {
    const nq = q.replace(/[^a-z0-9]+/g, '');
    const nc = candidate.replace(/[^a-z0-9]+/g, '');
    const affinity = candidate.split(/[^a-z0-9]+/).filter(Boolean).reduce((best, token) => {
      const shorter = Math.min(nq.length, token.length);
      let common = 0;
      while (common < shorter && nq[common] === token[common]) common += 1;
      return shorter ? Math.max(best, common / shorter) : best;
    }, 0);
    return affinity * 2 + (1 - distance(nq, nc) / Math.max(nq.length, nc.length, 1));
  };
  return data.map((player) => ({ player, score: score(namePart(player)) }))
    .sort((a, b) => b.score - a.score || a.player.rank - b.player.rank)[0]?.player ?? null;
}

describe('indexed search', () => {
  // Deterministic names built from few parts, so near-misses and ties are common.
  let seed = 7;
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const parts = ['ka', 'Zu', 'lamp', 'ninja', 'anti', 'party', '_', '-', '.', '99', 'x', 'Wolf', 'é', 'ttv'];
  const name = () => Array.from({ length: 1 + random(4) }, () => parts[random(parts.length)]).join('');
  const players = Array.from({ length: 800 }, (_, i) => ({ name: `${name()}#${1000 + random(40)}`, rank: i + 1 }));
  const indexed = [...players];
  indexLeaderboard(indexed);

  it('picks the same player as scanning and scoring the whole board', () => {
    const queries = Array.from({ length: 300 }, (_, i) => {
      const pick = players[random(players.length)].name;
      return [name(), pick, pick.split('#')[0].slice(0, 3), `${name()}q`, `${pick}0`, '---'][i % 6];
    });
    for (const query of queries) {
      for (const fuzzy of [false, true]) {
        const expected = referenceSearch(players, query, fuzzy)?.rank;
        assert.equal(searchPlayer(indexed, query, { fuzzy })?.rank, expected, `indexed "${query}" fuzzy=${fuzzy}`);
        assert.equal(searchPlayer(players, query, { fuzzy })?.rank, expected, `plain "${query}" fuzzy=${fuzzy}`);
      }
    }
  });

  it('finds a player by full id or rank on sorted and unsorted boards', () => {
    const last = players[799];
    assert.equal(findPlayerById(indexed, last.name.toUpperCase().replace('É', 'é')), searchPlayer(players, last.name));
    assert.equal(findPlayerById(players, 'nobody#0'), null);
    assert.equal(playerAtRank(players, 500), players[499]);
    assert.equal(playerAtRank([...players].reverse(), 3), players[2]);
    assert.equal(playerAtRank(players, 9999), undefined);
  });
});
