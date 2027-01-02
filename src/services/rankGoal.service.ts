/**
 * Rank goal data access: per-channel progress tracking (fed by the leaderboard
 * cache refresh) and the goal snapshot read by !goal and the goal overlay.
 */
import { Op } from 'sequelize';
import { Channel, RankGoal, RankProgress, StreamSession } from '@/db';
import logger from '@/util/logger';
import { indexLeaderboard, searchPlayer } from '@/util/leaderboardSearch';
import { getLatestLeaderboardData } from '@/util/leaderboardCache';
import {
    computeGoalProgress,
    normalizeStoredGoal,
    type GoalProgress,
    type LastGame,
    type LeaderboardPlayer,
    type ParsedGoal,
} from '@/util/rankGoal';

/**
 * Called after every regular leaderboard refresh. Records each linked channel's
 * RS and, when it moved, the size of the move ("last game"). Several games can
 * land between two leaderboard updates; they show up as one combined change.
 */
export async function updateRankProgress(leaderboard: LeaderboardPlayer[], season: number): Promise<void> {
    const channels = await Channel.findAll({
        where: { player_id: { [Op.ne]: null }, banned: false },
        attributes: ['username', 'player_id'],
    }) as any[];
    if (channels.length === 0) return;

    indexLeaderboard(leaderboard);
    const [progressRows, openGoals] = await Promise.all([
        RankProgress.findAll() as Promise<any[]>,
        RankGoal.findAll({ where: { achieved: false } }) as Promise<any[]>,
    ]);
    const progressByChannel = new Map(progressRows.map((row) => [row.channel, row]));
    const goalByChannel = new Map(openGoals.map((goal) => [goal.channel, goal]));

    for (const channel of channels) {
        try {
            const player = searchPlayer(leaderboard, String(channel.player_id)) as LeaderboardPlayer | null;
            if (!player) continue;

            const row = progressByChannel.get(channel.username);
            const now = new Date();

            if (!row) {
                await RankProgress.create({ channel: channel.username, season, last_rs: player.rankScore, updated_at: now });
            } else if (row.season !== season) {
                // New season: RS resets, so the jump isn't a game result.
                await row.update({ season, last_rs: player.rankScore, last_change: null, last_change_at: null, updated_at: now });
            } else if (row.last_rs !== player.rankScore) {
                const change = row.last_rs == null ? null : player.rankScore - row.last_rs;
                await row.update({ last_rs: player.rankScore, last_change: change, last_change_at: change == null ? null : now, updated_at: now });
            }

            const goal = goalByChannel.get(channel.username);
            if (goal && goalProgress(goal, player, leaderboard).achieved) {
                await markGoalAchieved(channel.username, player, leaderboard);
            }
        } catch (err) {
            logger.error(`[rankGoal] Failed to update progress for ${channel.username}:`, err);
        }
    }
}

function goalProgress(goal: any, player: LeaderboardPlayer, leaderboard: LeaderboardPlayer[]) {
    return computeGoalProgress(normalizeStoredGoal(goal), goal.starting_rank_score, player, leaderboard);
}

/** Re-reads the goal: the streamer may have replaced it since the batch was loaded. */
async function markGoalAchieved(channel: string, player: LeaderboardPlayer, leaderboard: LeaderboardPlayer[]) {
    const goal = await RankGoal.findOne({ where: { channel, achieved: false } }) as any;
    if (!goal) return;
    const progress = goalProgress(goal, player, leaderboard);
    if (progress.achieved) {
        await goal.update({ achieved: true, achieved_at: new Date() });
        logger.info(`[rankGoal] ${channel} reached goal ${progress.target.label}`);
    }
}

export async function getLastGame(channel: string): Promise<LastGame> {
    const row = await RankProgress.findOne({ where: { channel } }) as any;
    return { change: row?.last_change ?? null, at: row?.last_change_at ?? null };
}

/** Session RS change, matching !record and the overlays (StreamSession first, then the manual session). */
export async function getSessionChange(channel: string, currentRS: number): Promise<number | null> {
    const session = await StreamSession.findOne({ where: { channel } }) as any;
    if (session?.start_score != null) return currentRS - session.start_score;
    const row = await Channel.findOne({ where: { username: channel }, attributes: ['session_start_rs'] }) as any;
    return row?.session_start_rs != null ? currentRS - row.session_start_rs : null;
}

export interface GoalSnapshot {
    player: LeaderboardPlayer | null;
    goal: ParsedGoal | null;
    progress: GoalProgress | null;
    lastGame: LastGame;
    sessionChange: number | null;
    leaderboard: LeaderboardPlayer[] | null;
}

/** `sessionChange: false` skips that lookup for callers that don't use it. */
export async function getGoalSnapshot(channel: string, playerId: string, options: { sessionChange?: boolean } = {}): Promise<GoalSnapshot> {
    const leaderboard = await getLatestLeaderboardData() as LeaderboardPlayer[] | null;
    const player = searchPlayer(leaderboard, playerId) as LeaderboardPlayer | null;
    const [stored, lastGame] = await Promise.all([
        RankGoal.findOne({ where: { channel } }) as Promise<any>,
        getLastGame(channel),
    ]);
    const goal = stored ? normalizeStoredGoal(stored) : null;
    const progress = goal && player ? computeGoalProgress(goal, stored.starting_rank_score, player, leaderboard) : null;
    const sessionChange = player && options.sessionChange !== false ? await getSessionChange(channel, player.rankScore) : null;
    return { player, goal, progress, lastGame, sessionChange, leaderboard };
}

/** Creates or replaces the channel's goal, starting progress from the current RS. */
export async function saveGoal(channel: string, goal: ParsedGoal, player: LeaderboardPlayer | null, leaderboard: LeaderboardPlayer[] | null) {
    const progress = player ? computeGoalProgress(goal, player.rankScore, player, leaderboard) : null;
    await RankGoal.upsert({
        channel,
        goal_type: goal.type,
        target_label: goal.label,
        target_rank: goal.rank ?? 0,
        target_rank_score: progress?.target.targetRS ?? goal.rs ?? null,
        starting_rank: player?.rank ?? null,
        starting_rank_score: player?.rankScore ?? null,
        created_at: new Date(),
        achieved: progress?.achieved ?? false,
        achieved_at: progress?.achieved ? new Date() : null,
    });
    return progress;
}
