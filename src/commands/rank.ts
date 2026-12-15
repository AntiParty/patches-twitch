import { Channel, getCustomResponse, RankGoal } from "../db";
import logger from "../util/logger";
import { searchPlayer } from "../util/leaderboardSearch";
import { lookupDemand, classifyLookup } from "@/services/lookupDemand.service";
import { getLatestLeaderboardData, getTransitionSuffix } from "../util/leaderboardCache";
import { computeGoalProgress, normalizeStoredGoal } from "../util/rankGoal";

interface CommandContext {
  say: (message: string, replyToId?: string) => Promise<void>;
  raw: (line: string) => void;
  user: string;
  channel: string;
  message: string;
  tags?: Record<string, any>;
}

/**
 * Validates and sanitizes a player ID input
 * Valid format: Name#1234 (alphanumeric name, # separator, 1-6 digits)
 * Returns sanitized player ID or null if invalid
 */
function validatePlayerId(input: string): string | null {
  if (!input || typeof input !== 'string') return null;

  // Trim and limit length to prevent abuse
  const trimmed = input.trim().slice(0, 50);

  // Must contain exactly one # separator
  const parts = trimmed.split('#');
  if (parts.length !== 2) return null;

  const [name, tag] = parts;

  // Name: 1-30 chars — alphanumeric, underscores, hyphens, spaces, and periods (e.g. TITAN2.0)
  if (!name || name.length < 1 || name.length > 30) return null;
  if (!/^[\w\s\-.]+$/i.test(name)) return null;

  // Tag: 1-6 digits only
  if (!tag || !/^\d{1,6}$/.test(tag)) return null;

  // Return sanitized version
  return `${name}#${tag}`;
}

const processedMessages = new Set<string>();

async function maybeSendCustomResponse(
  command: string,
  ctx: CommandContext,
  vars: Record<string, any>
) {
  const normalizedChannel = ctx.channel.replace("#", "");
  const resp = await getCustomResponse(normalizedChannel, command);
  if (resp) {
    const message = resp.replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
    await ctx.say(message);
    return true;
  }
  return false;
}

export const execute = async (ctx: CommandContext, _channel?: string, _message?: string, _tags?: any, args?: string[]) => {
  const username = ctx.tags?.["display-name"] || ctx.user || "user";
  const messageId = ctx.tags?.["id"] || `msg_${Date.now()}`;

  if (processedMessages.has(messageId)) return;
  processedMessages.add(messageId);
  setTimeout(() => processedMessages.delete(messageId), 10_000);

  const normalizedChannel = ctx.channel.replace("#", "");

  try {
    // Check if a player ID was provided as an argument (e.g., !rank carnifex#7330)
    let finalsName: string | null = null;
    let isLookup = false;
    let lookupTarget: string | null = null;

    const playerArgs = args?.filter(arg => !/^@[a-z0-9_]{1,25}[,.!?]?$/i.test(arg));

    if (playerArgs && playerArgs.length > 0) {
      // Join args in case player name has spaces (e.g., "Some Name#1234")
      const inputRaw = playerArgs.join(' ').trim().slice(0, 50);

      if (inputRaw.includes('#')) {
        // Full ID provided — validate strictly
        const validatedId = validatePlayerId(inputRaw);
        if (validatedId) {
          finalsName    = validatedId.toLowerCase();
          isLookup      = true;
          lookupTarget  = validatedId;
        } else {
          await ctx.say(
            `@${username}, invalid player format. Use: !rank PlayerName#1234`,
            ctx.tags?.["id"]
          );
          return;
        }
      } else {
        // Name-only search — sanitize then let searchPlayer handle matching
        if (inputRaw.length < 2) {
          await ctx.say(`@${username}, search query too short.`, ctx.tags?.["id"]);
          return;
        }
        if (!/^[\w\s\-.]+$/i.test(inputRaw)) {
          await ctx.say(`@${username}, invalid player name.`, ctx.tags?.["id"]);
          return;
        }
        finalsName   = inputRaw.toLowerCase();
        isLookup     = true;
        lookupTarget = inputRaw; // overwritten below once player is found
      }
    }

    // If no valid player ID provided, use the streamer's linked account
    let linkedName: string | null = null;
    if (!finalsName) {
      const channelInstance = await Channel.findOne({ where: { username: normalizedChannel } }) as any;
      if (!channelInstance?.player_id?.trim()) {
        await ctx.say(
          `@${username}, no THE FINALS player name linked. Use !link FinalsName#1234`,
          ctx.tags?.["id"]
        );
        return;
      }
      linkedName = channelInstance.player_id.trim();
      finalsName = linkedName!.toLowerCase();
    }

    const regularData = await getLatestLeaderboardData();

    if (!regularData) {
      await ctx.say(`@${username}, leaderboard data is temporarily unavailable.`, ctx.tags?.["id"]);
      return;
    }

    const player = searchPlayer(regularData, finalsName!, { fuzzy: isLookup });
    void lookupDemand.recordLookup({
      channel: normalizedChannel,
      outcome: classifyLookup({ isViewerLookup: isLookup, found: Boolean(player) }),
      query: finalsName!,
    });

    // Use the actual found name for display (so "lamp" → "lamp#5944")
    if (isLookup && player) {
      lookupTarget = player.name ?? lookupTarget;
    }

    const vars = {
      username,
      rank: player?.rank ?? "N/A",
      league: player?.league ?? "",
      rankScore: player?.rankScore ? player.rankScore.toLocaleString() : "",
      score: player?.rankScore ? player.rankScore.toLocaleString() : "", // Alias
      found: player ? "true" : "false",
    };

    // Only use custom response for streamer's own rank, not lookups — and only when
    // ranked, since the template's {rank}/{rankScore}/{league} would render blank.
    if (!isLookup && player) {
      const usedCustom = await maybeSendCustomResponse("rank", ctx, vars);
      if (usedCustom) return;
    }

    // Check if user has a goal set (only for streamer's rank)
    const goal = !isLookup
      ? await RankGoal.findOne({ where: { channel: normalizedChannel } }) as any
      : null;

    // Build response - different prefix for lookups vs streamer
    let response = `@${username}, `;
    const displayName = isLookup ? lookupTarget : null;

    if (player) {
      if (isLookup) {
        response += `${displayName} is #${player.rank} (${player.league}) - ${player.rankScore.toLocaleString()} RS`;
      } else {
        response += `current rank is #${player.rank} (${player.league}) - ${player.rankScore.toLocaleString()} RS`;

        // Add goal information if exists
        if (goal) {
          const progress = computeGoalProgress(normalizeStoredGoal(goal), goal.starting_rank_score, player, regularData);
          if (!progress.achieved && progress.rsAway) {
            response += `. ${progress.rsAway.toLocaleString()} RS away from ${progress.target.label}`;
          }
        }
      }
    } else {
      if (isLookup) {
        response += `"${displayName}" not found on ranked leaderboard.`;
      } else {
        response += `${linkedName} isn't on the ranked leaderboard yet (top 10,000 only).`;
      }
    }

    // Append transition notice when S10 just started but leaderboard isn't live yet
    if (player) {
      response += await getTransitionSuffix();
    }

    await ctx.say(response, ctx.tags?.["id"]);
  } catch (err) {
    logger.error("[rank] Error executing command:", err);
    // Fix for issue #5: actionable error with a next step.
    await ctx.say(
      `@${username} couldn't load rank data right now — usually a leaderboard API blip. Try again shortly. Persistent? https://discord.gg/2UKzvzSEqA`,
      ctx.tags?.["id"]
    );
  }
};

export const aliases = ["r", "rs", "rankscore"];
