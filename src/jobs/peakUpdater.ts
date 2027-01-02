import fs from 'fs/promises';
import path from 'path';
import logger from '@/util/logger';
import { CACHE_DIR } from '@/util/leaderboardCache';
import { Channel, PeakRank } from '@/db';
import { Op } from 'sequelize';
import { indexLeaderboard, searchPlayer } from '@/util/leaderboardSearch';

/**
 * First season whose RS values are on the current, comparable scale.
 * S1–S2 were league-only (no RS) and S3 used a different RS scale, so their
 * scores must not be compared against modern seasons. Mirrors the predictor's
 * CROSS_SEASON_MIN_FIRST in rsPredictor.ts.
 */
export const RS_COMPARABLE_MIN_SEASON = 4;

export interface SeasonRSEntry {
  season: number;          // numeric season, e.g. 9
  file: string;            // cache file id, e.g. "regular_s9"
  rank: number;
  rankScore: number;
  league: string | null;
}

/**
 * Picks a player's peak as the season with their HIGHEST RS, considering only
 * seasons with comparable RS (S4+). Returns null if no comparable season has a
 * numeric RS. Rank/league/season come from that same highest-RS season.
 */
export function selectPeakByRS(entries: SeasonRSEntry[]): SeasonRSEntry | null {
  let best: SeasonRSEntry | null = null;
  for (const e of entries) {
    if (e.season < RS_COMPARABLE_MIN_SEASON) continue;
    if (typeof e.rankScore !== 'number' || !Number.isFinite(e.rankScore)) continue;
    if (!best || e.rankScore > best.rankScore) best = e;
  }
  return best;
}

type Standing = Omit<SeasonRSEntry, 'season' | 'file'>;

// Each linked player's standing per season file. Finished seasons never change, so
// their boards are parsed again only when a player id shows up for the first time.
const standings = new Map<string, { stamp: string; byPlayer: Map<string, Standing | null> }>();

async function updateSeasonStandings(file: string, playerIds: ReadonlySet<string>): Promise<void> {
  const fullPath = path.join(CACHE_DIR, file);
  const stat = await fs.stat(fullPath);
  const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  const known = standings.get(file);
  const reusable = known?.stamp === stamp ? known.byPlayer : undefined;

  const byPlayer = new Map<string, Standing | null>();
  let board: any[] | null = null;
  for (const playerId of playerIds) {
    let standing = reusable?.get(playerId);
    if (standing === undefined) {
      if (!board) {
        board = JSON.parse(await fs.readFile(fullPath, 'utf8')) as any[];
        if (!Array.isArray(board)) throw new Error(`${file} is not a list`);
        indexLeaderboard(board);
      }
      const player = searchPlayer(board, playerId);
      standing = player && { rank: player.rank, rankScore: player.rankScore, league: player.league || null };
    }
    byPlayer.set(playerId, standing ?? null);
  }
  standings.set(file, { stamp, byPlayer });
}

export async function updatePeakRanks(): Promise<void> {
  const channels = await Channel.findAll({
    where: { player_id: { [Op.ne]: null }, banned: false },
    attributes: ['username', 'player_id'],
  });

  if (channels.length === 0) return;

  const playerIds = new Set<string>(channels.map((channel: any) => channel.player_id).filter(Boolean));
  const files = (await fs.readdir(CACHE_DIR)).filter(f => /^regular_s\d+\.json$/.test(f));
  const seasons: { season: number; file: string; byPlayer: Map<string, Standing | null> }[] = [];
  for (const file of files) {
    try {
      await updateSeasonStandings(file, playerIds);
      seasons.push({
        season: parseInt(file.match(/\d+/)![0], 10),
        file: file.replace('.json', ''),
        byPlayer: standings.get(file)!.byPlayer,
      });
    } catch {
      standings.delete(file); // Skip unreadable files
    }
  }
  if (seasons.length === 0) {
    logger.warn('[peakUpdater] No cache files found, skipping peak update');
    return;
  }

  const stored = new Map((await PeakRank.findAll() as any[]).map(row => [row.channel, row]));
  let updated = 0;

  for (const channel of channels as any[]) {
    const playerId = channel.player_id;
    if (!playerId) continue;

    // Gather this player's standing in every cached season, then pick their
    // highest-RS season as the peak (rank position varies with how stacked a
    // season was; RS is the truer personal best).
    const entries: SeasonRSEntry[] = [];
    for (const { season, file, byPlayer } of seasons) {
      const standing = byPlayer.get(playerId);
      if (standing) entries.push({ season, file, ...standing });
    }

    const bestRegular = selectPeakByRS(entries);
    if (!bestRegular) continue;

    // Only update when we've found a higher RS than what's stored (peak is monotonic by RS).
    const existing = stored.get(channel.username);
    const isHigher = !existing || existing.regular_rs == null || bestRegular.rankScore > existing.regular_rs;
    if (!isHigher && existing.player_id === playerId) continue;

    const updateData: any = {
      channel: channel.username,
      player_id: playerId,
      updated_at: new Date(),
    };
    if (isHigher) {
      updateData.regular_rank = bestRegular.rank;
      updateData.regular_rs = bestRegular.rankScore;
      updateData.regular_league = bestRegular.league;
      updateData.regular_season = bestRegular.file;
    }

    await PeakRank.upsert(updateData);
    updated++;
  }

  logger.info(`[peakUpdater] Updated peak ranks for ${updated} channels`);
}
