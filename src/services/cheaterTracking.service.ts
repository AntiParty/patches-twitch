// cheaterTracking.service.ts
// Records when names on the cheater list appear on or leave the ranked board.
// The bot process calls trackCheaterPresence after each accepted board; the web
// process calls checkCheaterNow when an admin adds, restores or renames a name.
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { Cheater, CheaterBoardEvent, dbReady, sequelize } from '@/db';
import { playerKey } from '@/services/leaderboardHistory.service';
import type { LeaderboardPlayer } from '@/services/embarkLeaderboard.service';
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

// Parsed cache files, kept until the file is rewritten (the board is about 3 MB).
const parsed = new Map<string, { stamp: string; value: unknown }>();

async function readCached<T>(file: string, parse: (data: unknown) => T): Promise<T | null> {
  try {
    const stat = await fs.stat(file);
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    const hit = parsed.get(file);
    if (hit?.stamp === stamp) return hit.value as T;
    const value = parse(JSON.parse(await fs.readFile(file, 'utf8')));
    parsed.set(file, { stamp, value });
    return value;
  } catch {
    return null;
  }
}

export async function readBoardMeta(): Promise<{ season: number | null; updatedAt: string | null }> {
  try {
    const meta = JSON.parse(await fs.readFile(path.join(cacheDir(), 'meta.json'), 'utf8'));
    return {
      season: Number.isInteger(meta?.season) ? meta.season : null,
      updatedAt: typeof meta?.updatedAt === 'string' ? meta.updatedAt : null,
    };
  } catch {
    return { season: null, updatedAt: null };
  }
}

function indexPlayers(players: LeaderboardPlayer[]): Map<string, LeaderboardPlayer> {
  const byKey = new Map<string, LeaderboardPlayer>();
  for (const p of players) {
    const key = playerKey(p);
    if (!byKey.has(key)) byKey.set(key, p);
  }
  return byKey;
}

/** The cached board for the current season, or null if it can't be read. */
export async function loadCachedBoard(): Promise<Board | null> {
  const { season } = await readBoardMeta();
  if (season === null) return null;
  const board = await readCached(path.join(cacheDir(), `regular_s${season}.json`), data => {
    const list = data as LeaderboardPlayer[];
    if (!Array.isArray(list) || list.length === 0) throw new Error('empty board');
    return { players: indexPlayers(list), size: list.length };
  });
  return board && { season, ...board };
}

/** Lowercased names on the cached ban list. */
export async function loadBannedKeys(): Promise<ReadonlySet<string>> {
  const keys = await readCached(path.join(cacheDir(), 'banned_players.json'), data =>
    new Set((data as { id: string }[]).map(p => String(p.id).toLowerCase())));
  return keys ?? new Set<string>();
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

  const board: Board = { season, players: indexPlayers(players), size: players.length };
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
