import { getLatestLeaderboardData } from '@/commands/record';
import { searchPlayer } from '@/util/leaderboardSearch';

/** Predictions pay out on this, so unlike !rank it never guesses from an id without a tag. */
export function findRankedPlayer(data: any[], playerId: string): any | null {
  const normalized = playerId.toLowerCase().trim();
  if (normalized.includes('#')) return searchPlayer(data, normalized);
  return data.find((item: any) => String(item.name).toLowerCase() === normalized) ?? null;
}

export async function getCurrentRankedScore(playerId: string): Promise<number | null> {
  const data = await getLatestLeaderboardData();
  if (!data) return null;
  const player = findRankedPlayer(data, playerId);
  return Number.isFinite(player?.rankScore) ? Number(player.rankScore) : null;
}
