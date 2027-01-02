// cheaterTracking.service.ts
// Records when names on the cheater list appear on or leave the ranked board.
// The bot process calls trackCheaterPresence after each accepted board; the web
// process calls checkCheaterNow when an admin adds, restores or renames a name.
import os from 'os';
import path from 'path';
import { Cheater, CheaterBoardEvent, dbReady, sequelize } from '@/db';
import type { LeaderboardPlayer } from '@/services/embarkLeaderboard.service';
import { createJsonFileCache } from '@/util/jsonFileCache';
import { readBoardFile, readCacheMeta } from '@/util/leaderboardCache';
import { indexLeaderboard } from '@/util/leaderboardSearch';
import logger from '@/util/logger';

// A board smaller than this may have been cut short, so absence from it proves nothing.
const MIN_FULL_BOARD = 9000;

export interface Board {
  season: number;
  players: ReadonlyMap<string, LeaderboardPlayer>;
  size: number;
}

// Read on each call so tests can point it away from the real cache.
function cacheDir(): string {
  return process.env.CHEATER_CACHE_DIR ?? (process.env.NODE_ENV === 'test'
    ? path.join(os.tmpdir(), 'patches-test-no-cache')
    : path.resolve(__dirname, '../../cache'));
}

const loadBannedList = createJsonFileCache<ReadonlySet<string>>(
  data => new Set((data as { id: string }[]).map(p => String(p.id).toLowerCase())), 1);

export async function readBoardMeta(): Promise<{ season: number | null; updatedAt: string | null }> {
  try {
    const meta = await readCacheMeta(cacheDir());
    return {
      season: Number.isInteger(meta?.season) ? meta.season : null,
      updatedAt: typeof meta?.updatedAt === 'string' ? meta.updatedAt : null,
    };
  } catch {
    return { season: null, updatedAt: null };
  }
}

/** The cached board for the current season, or null if it can't be read. */
export async function loadCachedBoard(): Promise<Board | null> {
  const { season } = await readBoardMeta();
  if (season === null) return null;
  const file = path.join(cacheDir(), `regular_s${season}.json`);
  const list = await readBoardFile(file).then(board => board.value, () => null);
  if (!Array.isArray(list) || list.length === 0) return null;
  return { season, players: indexLeaderboard(list).byId, size: list.length };
}

/** Lowercased names on the cached ban list. */
export async function loadBannedKeys(): Promise<ReadonlySet<string>> {
  const file = path.join(cacheDir(), 'banned_players.json');
  return loadBannedList(file).then(list => list.value, () => new Set<string>());
}

/**
 * Moves one entry to what `board` shows. The write is conditional on the state
 * `cheater` was read with, so a concurrent run, rename or removal records nothing.
 * Returns the number of events written (0 or 1).
 */
export async function applyBoardState(cheater: Cheater, board: Board, now: Date): Promise<number> {
  const player = board.players.get(cheater.player_key);
  const sameSeason = cheater.board_season === board.season;
  // Everyone drops off when a season starts; that is not a departure.
  const previous = sameSeason ? cheater.on_board : null;
  const present = player !== undefined;

  if (!present && previous === false) return 0;
  if (!present && previous === true && board.size < MIN_FULL_BOARD) return 0;

  const values: Record<string, unknown> = { on_board: present, board_season: board.season };
  if (player) Object.assign(values, { last_rank: player.rank, last_seen_at: now });
  else if (!sameSeason) values.last_rank = null;

  const where = {
    id: cheater.id,
    player_key: cheater.player_key,
    removed_at: null,
    on_board: cheater.on_board,
    board_season: cheater.board_season,
  };

  if (previous === null || previous === present) {
    await Cheater.update(values, { where, silent: true });
    return 0;
  }

  return sequelize.transaction(async transaction => {
    const [changed] = await Cheater.update(values, { where, silent: true, transaction });
    if (changed !== 1) return 0;
    await CheaterBoardEvent.create({
      cheater_id: cheater.id,
      type: present ? 'appeared' : 'left',
      season: board.season,
      rank: player ? player.rank : cheater.last_rank,
      at: now,
    }, { transaction });
    return 1;
  });
}

/** Compares every listed name with an accepted board. Returns how many events were written. */
export async function trackCheaterPresence(season: number, players: LeaderboardPlayer[], now = new Date()): Promise<number> {
  if (players.length === 0) return 0;
  await dbReady;
  const cheaters = await Cheater.findAll({ where: { removed_at: null } });
  if (cheaters.length === 0) return 0;

  const board: Board = { season, players: indexLeaderboard(players).byId, size: players.length };
  let events = 0;
  for (const cheater of cheaters) {
    try {
      events += await applyBoardState(cheater, board, now);
    } catch (error) {
      logger.error(`[CheaterTracking] Failed to update entry ${cheater.id}:`, error);
    }
  }
  return events;
}

/** Sets an entry's state from the cached board so it isn't blank until the next refresh. */
export async function checkCheaterNow(cheater: Cheater): Promise<void> {
  const board = await loadCachedBoard();
  if (board) await applyBoardState(cheater, board, new Date());
}
