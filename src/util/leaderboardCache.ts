import fs from "fs/promises";
import path from "path";
import logger from "./logger";
import { createJsonFileCache, type CachedFile } from "./jsonFileCache";
import { indexLeaderboard, playerAtRank } from "./leaderboardSearch";

export const CACHE_DIR = path.resolve(__dirname, "../../cache");

// A board is about 3 MB of JSON, so keep only the live season and a little slack.
const loadBoard = createJsonFileCache<unknown>((data) => {
  if (!Array.isArray(data)) return data;
  indexLeaderboard(data);
  return Object.freeze(data);
}, 2);

const loadMeta = createJsonFileCache<any>((data) => data, 4);

/** The parsed, indexed contents of one leaderboard file. Shared and frozen: do not mutate. */
export function readBoardFile(file: string): Promise<CachedFile<unknown>> {
  return loadBoard(file);
}

/** meta.json as written by the cache updater. Rejects when it is missing. */
export async function readCacheMeta(cacheDir = CACHE_DIR): Promise<any> {
  return (await loadMeta(path.join(cacheDir, "meta.json"))).value;
}

export async function getTransitionSuffix(): Promise<string> {
  try {
    const meta = await readCacheMeta();
    if (meta?.transitioning) return ` [S${meta.season} API not found — waiting on Embark]`;
  } catch {
    // meta.json missing — no suffix
  }
  return "";
}

async function findLatestCacheFile(prefix: string): Promise<{ file: string; season: number } | null> {
  let latest: { file: string; season: number } | null = null;
  for (const f of await fs.readdir(CACHE_DIR)) {
    if (!f.startsWith(prefix) || !f.endsWith(".json")) continue;
    const season = parseInt(f.match(/\d+/)?.[0] ?? "0", 10);
    if (season > (latest?.season ?? 0)) latest = { file: path.join(CACHE_DIR, f), season };
  }
  return latest;
}

export async function getLatestCacheFile(prefix: string): Promise<string | null> {
  try {
    return (await findLatestCacheFile(prefix))?.file ?? null;
  } catch (err) {
    logger.error(`Failed to list cache files for ${prefix}:`, err);
    return null;
  }
}

export interface LatestBoard {
  season: number;
  stamp: string;
  mtime: Date;
  players: any[];
}

/** The newest season's board, or null when there is none. Rejects if it can't be read. */
export async function getLatestBoard(): Promise<LatestBoard | null> {
  const latest = await findLatestCacheFile("regular_s").catch((err) => {
    if (err?.code === "ENOENT") return null;
    throw err;
  });
  if (!latest) return null;
  const { value, stamp, mtime } = await loadBoard(latest.file);
  return { season: latest.season, stamp, mtime, players: Array.isArray(value) ? value : [] };
}

/** The newest board's players, or null when unavailable. Shared and frozen: do not mutate. */
export async function getLatestLeaderboardData(): Promise<any[] | null> {
  const file = await getLatestCacheFile("regular_s");
  if (!file) return null;
  try {
    const { value } = await loadBoard(file);
    return Array.isArray(value) ? value : null;
  } catch (err) {
    logger.error("Failed to read leaderboard cache file:", err);
    return null;
  }
}

/** The board for one season. Rejects when it is missing or malformed. */
export async function getSeasonBoard(season: number): Promise<any[]> {
  const { value } = await loadBoard(path.join(CACHE_DIR, `regular_s${season}.json`));
  if (!Array.isArray(value)) throw new Error(`regular_s${season}.json is not a list`);
  return value;
}

// Finished seasons are only needed for their cutoff, so keep that instead of the board.
const loadCutoff = createJsonFileCache<number | null>((data) => {
  const entry = playerAtRank(data, 500) ?? data[499];
  return typeof entry?.rankScore === "number" ? entry.rankScore : null;
}, 32);

/** RS held at rank 500 in a season's cached board. Rejects when the file is missing. */
export async function getSeasonCutoff(season: number): Promise<number | null> {
  return (await loadCutoff(path.join(CACHE_DIR, `regular_s${season}.json`))).value;
}
