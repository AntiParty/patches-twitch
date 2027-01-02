import logger from "../util/logger";
import { Channel, StreamSession, getCustomResponse } from "../db";
import { searchPlayer } from "../util/leaderboardSearch";
import * as leaderboardCache from "../util/leaderboardCache";
import { getTransitionSuffix } from "../util/leaderboardCache";
import { finalsId, type FinalsIdSession } from "../services/finalsId.service";
import { getLiveStreamsForUsers } from "../util/twitchUtils";

const STREAM_START_TTL_MS = 5 * 60_000;
const streamStarts = new Map<string, { startedAt: Date; fetchedAt: number }>();

export interface CommandContext {
  say: (message: string, replyToId?: string) => Promise<void>;
  raw: (line: string) => void;
  user: string;
  channel: string;
  message: string;
  tags?: Record<string, any>;
}

// Thin wrappers keep these assignable on this module's exports (tests stub
// `getLatestLeaderboardData`, and callers resolve it through this module).
export async function getLatestCacheFile(prefix: string): Promise<string | null> {
  return leaderboardCache.getLatestCacheFile(prefix);
}

export async function getLatestLeaderboardData() {
  return leaderboardCache.getLatestLeaderboardData();
}

export async function getLatestWorldTourData() {
  return null;
}

async function maybeSendCustomResponse(
  command: string,
  ctx: CommandContext,
  vars: Record<string, any>,
  suffix: string
) {
  const normalizedChannel = ctx.channel.replace("#", "");
  const resp = await getCustomResponse(normalizedChannel, command);
  if (resp) {
    const message = resp.replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
    // Twitch rejects messages over 500 characters, so make room for the credit.
    await ctx.say(suffix ? message.slice(0, 500 - suffix.length) + suffix : message);
    return true;
  }
  return false;
}

async function sendRecord(
  ctx: CommandContext,
  username: string,
  { startRS, currentRS }: FinalsIdSession,
  viaFinalsId: boolean
) {
  const diff = currentRS - startRS;
  const sign = diff > 0 ? "+" : diff < 0 ? "-" : "+/-";
  const signed = (diff >= 0 ? "+" : "") + diff.toLocaleString();
  const credit = viaFinalsId ? " · via finals.id" : "";

  const vars = {
    username,
    sessionRS: signed,
    gain: signed,
    currentRS: currentRS.toLocaleString(),
    score: currentRS.toLocaleString(),
    startRS: startRS.toLocaleString(),
  };
  if (await maybeSendCustomResponse("record", ctx, vars, credit)) return;

  const response = `@${username}, session RS: ${sign}${Math.abs(diff).toLocaleString()} (${currentRS.toLocaleString()} RS)`;
  // The season transition notice is about Embark data only.
  await ctx.say(response + (viaFinalsId ? credit : await getTransitionSuffix()), ctx.tags?.["id"]);
}

/** When the channel's current stream began, or null if Twitch can't say. */
async function getStreamStart(channel: string): Promise<Date | null> {
  const login = channel.toLowerCase();
  const cached = streamStarts.get(login);
  if (cached && Date.now() - cached.fetchedAt < STREAM_START_TTL_MS) return cached.startedAt;

  try {
    const [stream] = await getLiveStreamsForUsers([login]);
    const startedAt = new Date(stream?.startedAt ?? "");
    if (Number.isNaN(startedAt.getTime())) return null;
    streamStarts.set(login, { startedAt, fetchedAt: Date.now() });
    return startedAt;
  } catch (error) {
    logger.warn("[record] Could not get the stream start time:", error);
    return null;
  }
}

/**
 * Finals.ID session for a live streamer the leaderboard can't cover. Never
 * stored: a StreamSession would feed this data into predictions.
 */
async function getUnlistedSession(playerId: string, channel: string): Promise<FinalsIdSession | null> {
  // Asked first so that Twitch is only called for Finals.ID users.
  if ((await finalsId.getCurrentRS(playerId)) === null) return null;
  const startedAt = await getStreamStart(channel);
  return startedAt && finalsId.getSession(playerId, startedAt);
}

export const execute = async (
  ctx: CommandContext,
  _channel: string,
  _message: string,
  tags: Record<string, any>,
  _args: string[]
) => {
  const username = tags?.["display-name"] || ctx.user || "user";
  const sanitizedChannel = ctx.channel.replace(/^#/, "");

  try {
    const channelInstance = (await Channel.findOne({
      where: { username: sanitizedChannel },
    })) as any;
    const playerId = channelInstance?.player_id;
    if (!playerId) {
      await ctx.say(
        `@${username}, no linked THE FINALS account. Use !link FinalsName#1234`,
        ctx.tags?.["id"]
      );
      return;
    }

    let session = (await StreamSession.findOne({
      where: { channel: sanitizedChannel },
    })) as any;

    if (!session) {
      session = (await StreamSession.findOne({
        where: { channel: sanitizedChannel.toLowerCase() },
      })) as any;
    }

    let cachedData: any[] | null = null;
    let player: any | null = null;

    if (!session && channelInstance.is_live) {
      cachedData = await getLatestLeaderboardData();
      player = searchPlayer(cachedData, playerId);
      const problem = !cachedData
        ? "leaderboard data is temporarily unavailable."
        : !player
          ? "the stream is live, but the linked THE FINALS account is not currently found on the ranked leaderboard."
          : !Number.isFinite(player.rankScore)
            ? "ranked score data is temporarily unavailable."
            : null;
      if (problem) {
        const unlisted = await getUnlistedSession(playerId, sanitizedChannel);
        if (unlisted) await sendRecord(ctx, username, unlisted, true);
        else await ctx.say(`@${username}, ${problem}`, ctx.tags?.["id"]);
        return;
      }

      const startScore = Number(player.rankScore);
      const [recoveredSession, created] = await StreamSession.findOrCreate({
        where: { channel: sanitizedChannel.toLowerCase() },
        defaults: {
          channel: sanitizedChannel.toLowerCase(),
          start_score: startScore,
          start_wt_rank: null,
          started_at: new Date(),
        },
      });
      session = recoveredSession as any;
      if (created) {
        await channelInstance.update({ session_start_rs: startScore });
        logger.info(`[record] Recovered missing live session for ${sanitizedChannel}`);
      }
    }

    if (!session) {
      await ctx.say(
        `@${username}, no active session found. Tracking begins automatically when the stream goes live.`,
        ctx.tags?.["id"]
      );
      return;
    }

    const fromFinalsId = await finalsId.getSession(playerId, new Date(session.started_at));
    if (fromFinalsId) {
      await sendRecord(ctx, username, fromFinalsId, true);
      return;
    }

    cachedData ??= await getLatestLeaderboardData();
    if (!cachedData) {
      await ctx.say(
        `@${username}, leaderboard data is temporarily unavailable.`,
        ctx.tags?.["id"]
      );
      return;
    }

    const finalsName = playerId.toLowerCase();
    player ??= searchPlayer(cachedData, finalsName);

    if (!player) {
      await ctx.say(
        `@${username}, not currently found on the ranked leaderboard.`,
        ctx.tags?.["id"]
      );
      return;
    }

    await sendRecord(
      ctx,
      username,
      { startRS: session.start_score, currentRS: player.rankScore ?? 0 },
      false
    );
  } catch (error) {
    logger.error("[record] Error in record command:", error);
    await ctx.say(
      `@${username}, there was an error checking your session RS.`,
      ctx.tags?.["id"]
    );
  }
};

export const aliases = ["wl", "winloss", "session"];
