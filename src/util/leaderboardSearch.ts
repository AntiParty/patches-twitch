/**
 * Shared leaderboard player matcher.
 *
 * Single source of truth for resolving a linked/queried player name against a
 * cached leaderboard. Used by both the `!rank` command and the peak-rank job so
 * matching behaves identically everywhere (a divergent, looser matcher in the
 * peak job was previously recording the wrong player's rank).
 *
 * Matching priority:
 *   1. Exact full id match — "lamp#5944"
 *   2. With a tag but no exact match — no result (a different tag is a different player)
 *   3. No tag — exact name-part match, then name-part prefix; best rank wins.
 *
 * Only the Embark `name` field is consulted (never steam/psn/xbox names), which
 * keeps fuzzy fallbacks from latching onto an unrelated account.
 */
type SearchPlayerOptions = {
  fuzzy?: boolean;
};

interface FuzzyRow {
  player: any;
  normalized: string;
  tokens: string[];
  rank: number;
}

interface LeaderboardIndex {
  /** Lowercased full id ("lamp#5944") to the first player listed under it. */
  byId: ReadonlyMap<string, any>;
  /** Lowercased name without the tag to its best-ranked player. */
  byName: ReadonlyMap<string, any>;
  /** Built on the first fuzzy search. */
  fuzzyRows?: FuzzyRow[];
}

const indexes = new WeakMap<object, LeaderboardIndex>();

function buildIndex(data: readonly any[]): LeaderboardIndex {
  const byId = new Map<string, any>();
  const byName = new Map<string, any>();
  for (const player of data) {
    if (typeof player?.name !== 'string') continue;
    const id = player.name.toLowerCase();
    if (!byId.has(id)) byId.set(id, player);
    const name = id.split('#')[0];
    const best = byName.get(name);
    if (!best || player.rank < best.rank) byName.set(name, player);
  }
  return { byId, byName };
}

/**
 * Indexes a board so later lookups on this same array skip the scan. Only for
 * boards that will not change afterwards: the index is never rebuilt.
 */
export function indexLeaderboard(data: readonly any[]): LeaderboardIndex {
  let index = indexes.get(data);
  if (!index) {
    index = buildIndex(data);
    indexes.set(data, index);
  }
  return index;
}

/** The player whose full id equals `id`, ignoring letter case. */
export function findPlayerById(data: readonly any[], id: string): any | null {
  const key = id.toLowerCase();
  const index = indexes.get(data);
  if (index) return index.byId.get(key) ?? null;
  return data.find(p => typeof p?.name === 'string' && p.name.toLowerCase() === key) ?? null;
}

/** The first player holding `rank`. Boards are normally sorted, so try that slot before scanning. */
export function playerAtRank(data: readonly any[], rank: number): any | undefined {
  const guess = data[rank - 1];
  if (guess?.rank === rank && data[rank - 2]?.rank !== rank) return guess;
  return data.find(p => p?.rank === rank);
}

let previousRow = new Uint32Array(64);
let currentRow = new Uint32Array(64);

function editDistance(left: string, right: string): number {
  const width = right.length;
  if (previousRow.length <= width) {
    previousRow = new Uint32Array(width * 2);
    currentRow = new Uint32Array(width * 2);
  }
  let previous = previousRow;
  let current = currentRow;
  for (let j = 0; j <= width; j += 1) previous[j] = j;
  for (let i = 1; i <= left.length; i += 1) {
    const code = left.charCodeAt(i - 1);
    let last = i;
    current[0] = i;
    for (let j = 1; j <= width; j += 1) {
      const substitute = previous[j - 1] + (code === right.charCodeAt(j - 1) ? 0 : 1);
      const remove = previous[j] + 1;
      last += 1;
      if (remove < last) last = remove;
      if (substitute < last) last = substitute;
      current[j] = last;
    }
    [previous, current] = [current, previous];
  }
  return previous[width];
}

function commonPrefixLength(left: string, right: string): number {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) length += 1;
  return length;
}

function buildFuzzyRows(data: readonly any[]): FuzzyRow[] {
  const rows: FuzzyRow[] = [];
  for (const player of data) {
    if (typeof player?.name !== 'string') continue;
    const name = player.name.toLowerCase().split('#')[0];
    rows.push({
      player,
      normalized: name.replace(/[^a-z0-9]+/g, ''),
      tokens: name.split(/[^a-z0-9]+/).filter(Boolean),
      rank: Number(player.rank ?? Infinity),
    });
  }
  return rows;
}

/**
 * The closest name: twice the best shared token prefix plus edit similarity, with
 * ties going to the better rank. The length difference is a lower bound on the edit
 * distance, so most rows are ruled out without computing it.
 */
function fuzzyFind(rows: FuzzyRow[], q: string): any | null {
  const query = q.replace(/[^a-z0-9]+/g, '');
  let best: FuzzyRow | null = null;
  let bestScore = -Infinity;

  for (const row of rows) {
    let affinity = 0;
    for (const token of row.tokens) {
      const shorter = Math.min(query.length, token.length);
      if (shorter) affinity = Math.max(affinity, commonPrefixLength(query, token) / shorter);
    }
    const longest = Math.max(query.length, row.normalized.length, 1);
    const closestPossible = Math.abs(query.length - row.normalized.length);
    if (affinity * 2 + (1 - closestPossible / longest) < bestScore) continue;

    const score = affinity * 2 + (1 - editDistance(query, row.normalized) / longest);
    if (!best || score > bestScore || (score === bestScore && row.rank < best.rank)) {
      best = row;
      bestScore = score;
    }
  }
  return best?.player ?? null;
}

export function searchPlayer(data: readonly any[] | null, query: string, options: SearchPlayerOptions = {}): any | null {
  if (!data) return null;
  const q = query.toLowerCase().trim();
  if (!q) return null;
  const index = indexes.get(data) ?? buildIndex(data);

  // 1. Exact full match — "lamp#5944"
  const exact = index.byId.get(q);
  if (exact) return exact;

  // A full Embark id (name#tag) identifies exactly one account. A different tag
  // is a different player, so never fall back to a same-name account.
  if (q.includes('#')) return null;

  // No tag — search by name portion only.
  // 2. Exact name-part match — "lamp" matches "lamp#5944" and "lamp#1111"; pick best rank.
  const exactName = index.byName.get(q);
  if (exactName) return exactName;

  // 3. StartsWith match — "lam" matches "lamp#5944"; pick best rank.
  let best: any | null = null;
  for (const [name, player] of index.byName) {
    if (name.startsWith(q) && (!best || player.rank < best.rank)) best = player;
  }
  if (best || !options.fuzzy) return best;

  return fuzzyFind(index.fuzzyRows ??= buildFuzzyRows(data), q);
}
