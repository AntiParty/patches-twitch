import { Router } from 'express';
import axios from 'axios';
import { Channel, Giveaway } from '@/db';
import { requireUserAPI } from '@/middleware/auth.middleware';
import { csrfProtection } from '@/middleware/csrf.middleware';
import {
  closeGiveaway,
  countEntries,
  createGiveaway,
  drawWinner,
  getActiveGiveaway,
  getChannelGiveaway,
  listEntries,
  listHistory,
  lockGiveaway,
  parseRerolls,
  parseWinners,
  pauseGiveaway,
  removeEntrantEntries,
  rerollWinner,
  resumeGiveaway,
  setWinnerClaimed,
  startNextRound,
  updateGiveawaySettings,
  type DrawResult,
} from '@/services/giveaway.service';
import { prepareDraw } from '@/services/giveawayRewardState.service';
import { checkRedemptionsScope } from '@/services/twitchChannelPoints.service';
import logger from '@/util/logger';
import { botControlHeaders, botControlUrl } from '@/util/botControl';

// Read per call so a test can point it at its own control server.
const botUrl = () => process.env.BOT_CONTROL_URL || botControlUrl;

/** How long to wait for the bot. Exported so tests can shorten it. */
export const giveawayTimeouts = { announceMs: 20_000 };

const CHANGED_MESSAGE = 'This giveaway just changed. Refresh and try again.';
const IN_PROGRESS_MESSAGE = 'Another giveaway change is still finishing. Try again in a moment.';

type FailureReason = Extract<DrawResult, { ok: false }>['reason'];

const FAILURES: Record<FailureReason, [number, string]> = {
  not_found: [404, 'Giveaway not found.'],
  not_winner: [409, 'That viewer is no longer a winner. Refresh and try again.'],
  claimed: [409, 'That winner is marked as claimed. Unmark them to reroll.'],
  no_entries: [409, 'This giveaway has no entries to draw from.'],
  all_won: [409, 'Everyone else who entered has already been drawn.'],
  closed: [409, 'This giveaway has ended, so no more winners can be added.'],
  changed: [409, CHANGED_MESSAGE],
  conflict: [409, 'The winners changed at the same time. Please try again.'],
};

function sendFailure(res: any, reason: FailureReason) {
  const [status, error] = FAILURES[reason];
  return res.status(status).json({ error, ...(reason === 'changed' ? { reason } : {}) });
}

/** Passes on the bot's "changed" or "in progress" answer. False for any other failure. */
function sendControlConflict(res: any, err: any): boolean {
  const reason = err?.response?.data?.reason;
  if (reason === 'changed') sendFailure(res, 'changed');
  else if (reason === 'in_progress') res.status(409).json({ reason, error: IN_PROGRESS_MESSAGE });
  else return false;
  return true;
}

/**
 * The active giveaway, if it is the one the dashboard was showing. Otherwise
 * sends a 409 and returns null, so a stale tab changes nothing.
 */
async function intendedGiveaway(req: any, res: any, channel: ChannelIdentity): Promise<Giveaway | null> {
  const giveaway = await getActiveGiveaway(channel.username);
  if (!giveaway || Number(req.body?.giveawayId) !== giveaway.id) {
    sendFailure(res, 'changed');
    return null;
  }
  return giveaway;
}

/** The `:id` giveaway if it is this channel's, otherwise sends a 404 and returns null. */
async function ownedGiveaway(req: any, res: any, channel: ChannelIdentity): Promise<Giveaway | null> {
  const id = Number(req.params.id);
  const giveaway = Number.isInteger(id) && id > 0 ? await getChannelGiveaway(channel.username, id) : null;
  if (!giveaway) sendFailure(res, 'not_found');
  return giveaway;
}

function readUserId(req: any): string {
  const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
  return userId.length > 128 ? '' : userId;
}

interface ChannelIdentity {
  id: number;
  username: string;
}

async function resolveChannel(req: any): Promise<ChannelIdentity | null> {
  const sessionChannelId = Number(req.session?.channelId);
  if (Number.isInteger(sessionChannelId) && sessionChannelId > 0) {
    const channel = (await Channel.findByPk(sessionChannelId)) as any;
    if (channel) return { id: Number(channel.id), username: String(channel.username) };
  }
  const username = req.session?.twitchUsername;
  if (typeof username === 'string' && username) {
    const channel = (await Channel.findOne({ where: { username } })) as any;
    if (channel) return { id: Number(channel.id), username: String(channel.username) };
  }
  return null;
}

function serialize(giveaway: Giveaway | null) {
  if (!giveaway) return null;
  return {
    id: giveaway.id,
    type: giveaway.type,
    status: giveaway.status,
    prize: giveaway.prize,
    maxTicketsPerUser: giveaway.max_tickets_per_user,
    targetWinnerCount: giveaway.target_winner_count,
    winners: parseWinners(giveaway),
    rewardCost: giveaway.reward_cost,
    maxPerUserPerStream: giveaway.max_per_user_per_stream,
    maxPerStream: giveaway.max_per_stream,
    cooldownSeconds: giveaway.cooldown_seconds,
    winnerUsername: giveaway.winner_username,
    winnerSlot: giveaway.winner_slot,
    createdAt: giveaway.created_at,
    drawnAt: giveaway.drawn_at,
    closedAt: giveaway.closed_at,
    roundNumber: giveaway.round_number,
    rerolls: parseRerolls(giveaway),
  };
}

async function withChannel(
  req: any,
  res: any,
  operation: string,
  fn: (channel: ChannelIdentity) => Promise<any>
) {
  try {
    const channel = await resolveChannel(req);
    if (!channel) return res.status(404).json({ error: 'Channel not found.' });
    return await fn(channel);
  } catch (err) {
    logger.error(`[GiveawayDashboard] ${operation} failed`, err);
    return res.status(500).json({ error: 'Giveaway request failed.' });
  }
}

const router = Router();

router.get('/api/user/giveaways/current', requireUserAPI, (req, res) =>
  withChannel(req, res, 'current', async (channel) => {
    const giveaway = await getActiveGiveaway(channel.username);
    const summary = giveaway ? await listEntries(giveaway.id) : { perUser: [], total: 0 };
    // The dashboard polls this route while a giveaway is live. Scope validation
    // talks to Twitch, so only do it while the creation form actually needs it.
    const redeemScope = giveaway ? giveaway.type === 'redeem' : (await checkRedemptionsScope(channel.id)) !== false; // unknown (Twitch unreachable) is not "missing scope"
    return res.json({
      giveaway: serialize(giveaway),
      perUser: summary.perUser,
      total: summary.total,
      redeemScope,
    });
  })
);

router.get('/api/user/giveaways/history', requireUserAPI, (req, res) =>
  withChannel(req, res, 'history', async (channel) => {
    const before = Math.floor(Number(req.query.before));
    const limit = Math.floor(Number(req.query.limit));
    const page = await listHistory(channel.username, {
      before: before > 0 ? before : undefined,
      limit: limit >= 1 ? Math.min(25, limit) : 10,
    });
    return res.json({
      items: page.items.map(({ giveaway, ...counts }) => ({ ...serialize(giveaway), ...counts })),
      nextCursor: page.nextCursor,
    });
  })
);

router.get('/api/user/giveaways/:id/entries', requireUserAPI, (req, res) =>
  withChannel(req, res, 'entries', async (channel) => {
    const giveaway = await ownedGiveaway(req, res, channel);
    if (!giveaway) return;
    const { perUser, total } = await listEntries(giveaway.id);
    return res.json({ perUser, total });
  })
);

router.post('/api/user/giveaways/:id/reroll', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'reroll', async (channel) => {
    const userId = readUserId(req);
    if (!userId) return res.status(400).json({ error: 'A valid winner is required.' });
    const giveaway = await ownedGiveaway(req, res, channel);
    if (!giveaway) return;
    if (!(await readyToDraw(giveaway, channel, res))) return;
    const result = await rerollWinner(giveaway.id, userId);
    if (!result.ok) return sendFailure(res, result.reason);
    return res.json({
      winner: { userId: result.userId, username: result.username, slot: result.slot, total: result.total },
    });
  })
);

router.post('/api/user/giveaways/:id/claim', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'claim', async (channel) => {
    const userId = readUserId(req);
    if (!userId || typeof req.body?.claimed !== 'boolean') {
      return res.status(400).json({ error: 'A winner and claimed state are required.' });
    }
    const giveaway = await ownedGiveaway(req, res, channel);
    if (!giveaway) return;
    const result = await setWinnerClaimed(giveaway.id, userId, req.body.claimed);
    if (!result.ok) return sendFailure(res, result.reason);
    return res.json({ success: true });
  })
);

router.post('/api/user/giveaways/entries/remove', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'removeEntrant', async (channel) => {
    const userId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    if (!userId || userId.length > 128) {
      return res.status(400).json({ error: 'A valid viewer is required.' });
    }
    const rawAmount = req.body?.amount;
    const amount = rawAmount === undefined ? undefined : Number(rawAmount);
    if (amount !== undefined && (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000)) {
      return res.status(400).json({ error: 'Entry amount must be a positive whole number.' });
    }
    const giveaway = await intendedGiveaway(req, res, channel);
    if (!giveaway) return;

    const removed = await removeEntrantEntries(giveaway.id, userId, amount);
    if (removed === null) return sendFailure(res, 'changed');
    if (removed === 0) {
      return res.status(404).json({ error: 'That viewer no longer has any entries.' });
    }
    return res.json({ success: true, removed });
  })
);

router.post('/api/user/giveaways', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'create', async (channel) => {
    const prize = typeof req.body?.prize === 'string' ? req.body.prize.trim().slice(0, 120) : null;
    const result = await createGiveaway({
      channel: channel.username,
      type: 'ticket',
      prize,
      // One entry per person; 0 = spin as many winners as you want.
      targetWinnerCount: 0,
    });
    if (!result.ok) {
      return res.status(409).json({ error: 'A giveaway is already active. Close it first.' });
    }
    return res.json({ giveaway: serialize(result.giveaway) });
  })
);

// Edit the live giveaway. Prize applies to both types; cost/prompt/color also
// patch the Twitch reward (the redemption subscription is keyed by reward id,
// so entries keep flowing while the reward changes).
router.post('/api/user/giveaways/update', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'update', async (channel) => {
    const giveaway = await intendedGiveaway(req, res, channel);
    if (!giveaway) return;

    const maxPrizeLen = giveaway.type === 'redeem' ? 45 : 120;
    const prize =
      typeof req.body?.prize === 'string' && req.body.prize.trim()
        ? req.body.prize.trim().slice(0, maxPrizeLen)
        : null;
    const cost = Number.isFinite(Number(req.body?.cost)) && Number(req.body?.cost) > 0
      ? Math.floor(Number(req.body.cost))
      : null;
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 200) : '';
    const backgroundColor =
      typeof req.body?.backgroundColor === 'string' ? req.body.backgroundColor : '';
    // New winner target; can't drop below the number already drawn this round.
    const rawWinnerCount = Number(req.body?.winnerCount);
    const winnerCount =
      Number.isFinite(rawWinnerCount) && rawWinnerCount >= 1
        ? Math.max(parseWinners(giveaway).length, Math.min(50, Math.floor(rawWinnerCount)))
        : null;
    // Reward limits: undefined = not sent (keep current); <1 or non-numeric = explicitly turn off.
    const parseLimitPatch = (v: unknown): number | null | undefined => {
      if (v === undefined) return undefined;
      const n = Math.floor(Number(v));
      return Number.isFinite(n) && n >= 1 ? n : null;
    };
    const maxPerUserPerStream = parseLimitPatch(req.body?.maxPerUserPerStream);
    const maxPerStream = parseLimitPatch(req.body?.maxPerStream);
    const cooldownSeconds = parseLimitPatch(req.body?.cooldownSeconds);

    if (giveaway.type === 'redeem') {
      try {
        await axios.post(
          `${botUrl()}/giveaway/redeem/update`,
          {
            channel: channel.username,
            giveawayId: giveaway.id,
            settings: {
              title: prize ?? undefined,
              cost: cost ?? undefined,
              prompt: prompt || undefined,
              backgroundColor: backgroundColor || undefined,
              winnerCount: winnerCount ?? undefined,
              maxPerUserPerStream,
              maxPerStream,
              cooldownSeconds,
            },
          },
          { timeout: 15000, headers: botControlHeaders() },
        );
      } catch (err: any) {
        logger.error('[GiveawayDashboard] reward update proxy failed', err?.response?.data || err?.message);
        if (sendControlConflict(res, err)) return;
        const error = err?.response?.data?.reason === 'rejected'
          ? 'Twitch rejected the reward update.'
          : 'The bot did not confirm the update. Check the giveaway before trying again.';
        return res.status(502).json({ error });
      }
      return res.json({ giveaway: serialize(await giveaway.reload()) });
    }

    const saved = await updateGiveawaySettings(giveaway.id, prize ? { prize } : {});
    if (!saved) return sendFailure(res, 'changed');
    return res.json({ giveaway: serialize(await giveaway.reload()) });
  })
);

// "Close Giveaway": stop new entries, keep it drawable from whoever entered.
router.post('/api/user/giveaways/lock', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'lock', async (channel) => {
    const giveaway = await intendedGiveaway(req, res, channel);
    if (!giveaway) return;
    if (giveaway.status !== 'open' && giveaway.status !== 'paused') return sendFailure(res, 'changed');
    if (giveaway.type === 'redeem' && giveaway.reward_id) {
      try {
        await setRewardPausedViaControl(channel.username, giveaway.id, true);
      } catch (err) {
        if (sendControlConflict(res, err)) return;
        return res.status(502).json({ error: 'Twitch could not pause the reward. Entries are still open.' });
      }
    }
    if (!(await lockGiveaway(giveaway.id))) return sendFailure(res, 'changed');
    return res.json({ success: true });
  })
);

/** Sends an error and returns false when a winner can't be drawn yet. */
async function readyToDraw(giveaway: Giveaway, channel: ChannelIdentity, res: any): Promise<boolean> {
  let pauseError: unknown;
  const state = await prepareDraw(giveaway, {
    countEntries: () => countEntries(giveaway.id),
    pauseReward: () => setRewardPausedViaControl(channel.username, giveaway.id, true).catch((err) => {
      pauseError = err;
      throw err;
    }),
  });
  if (state === 'ready') return true;
  if (state === 'no_entries') res.status(409).json({ error: 'No entries to draw from yet.' });
  else if (!sendControlConflict(res, pauseError)) {
    res.status(502).json({ error: 'Twitch could not pause the reward, so no winner was drawn. Please try again.' });
  }
  return false;
}

// Drawing only picks the winner and returns it. The chat announcement is a
// separate call the dashboard fires once the on-stream roll animation finishes,
// so chat doesn't see the winner before the reveal.
router.post('/api/user/giveaways/draw', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'draw', async (channel) => {
    const giveaway = await intendedGiveaway(req, res, channel);
    if (!giveaway) return;
    // Checked before the reward is paused, so a stale tab changes nothing.
    const expectedCount = Number(req.body?.winnerCount ?? NaN);
    if (expectedCount !== parseWinners(giveaway).length) return sendFailure(res, 'changed');
    if (!(await readyToDraw(giveaway, channel, res))) return;
    const result = await drawWinner(giveaway.id, undefined, expectedCount);
    if (!result.ok) return sendFailure(res, result.reason);
    return res.json({
      winner: { userId: result.userId, username: result.username, slot: result.slot, total: result.total },
    });
  })
);

/** A plain reason for the common ways Twitch or the bot refuses a chat message. */
function rejectionReason(code: string | undefined): string | undefined {
  if (!code) return undefined;
  if (code === 'followers_only_mode') return 'Chat is in followers-only mode. Make the bot a moderator or VIP.';
  if (code === 'filtered') return 'The chat filter blocked it.';
  if (code === 'queue_full') return 'The bot has too many chat messages waiting.';
  if (code === 'unreachable') return 'Twitch could not be reached.';
  if (['no_token', 'missing_credentials', 'http_401', 'http_403'].includes(code)) {
    return 'The bot is not allowed to send to this chat right now.';
  }
  if (code === 'http_429') return 'Chat is receiving messages too quickly.';
  return undefined;
}

const REFUSALS: Record<string, string> = {
  still_sending: 'That announcement is still sending. Wait a moment.',
  just_announced: 'That winner was just announced. Wait a few seconds to announce again.',
};

function sendAnnouncement(res: any, outcome: string, message?: string) {
  const status = outcome === 'sent' || outcome === 'already_sent' ? 200 : outcome === 'failed' ? 502 : 202;
  return res.status(status).json({
    outcome,
    ...(message ? { message } : {}),
    ...(outcome === 'failed' ? { error: message || 'Twitch did not accept the chat message.' } : {}),
  });
}

// Announce a winner in chat. The bot reads the name from the database, so the
// client can't inject arbitrary chat content.
router.post('/api/user/giveaways/announce', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'announce', async (channel) => {
    const userId = readUserId(req);
    const giveawayId = Number(req.body?.giveawayId);
    if (!userId || !giveawayId) return sendFailure(res, 'changed');
    // Ended giveaways can be announced too.
    if (!(await getChannelGiveaway(channel.username, giveawayId))) return sendFailure(res, 'not_found');

    try {
      const { data } = await axios.post(
        `${botUrl()}/giveaway/announce`,
        { channel: channel.username, giveawayId, userId, repeat: req.body?.repeat !== false },
        { timeout: giveawayTimeouts.announceMs, headers: botControlHeaders() },
      );
      return sendAnnouncement(res, data.outcome, rejectionReason(data.code));
    } catch (err: any) {
      logger.error('[GiveawayDashboard] announce proxy failed', err?.response?.data || err?.message);
      const status = err?.response?.status;
      const reason = err?.response?.data?.reason;
      if (status === 409 && REFUSALS[reason]) return res.status(409).json({ reason, error: REFUSALS[reason] });
      if (reason === 'changed' || reason === 'not_found' || reason === 'not_winner' || reason === 'conflict') {
        return sendFailure(res, reason);
      }
      // The request never reached a working bot, so nothing was sent.
      if (status === 401 || status === 404 || ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(err?.code)) {
        return sendAnnouncement(res, 'failed', 'The bot could not be reached.');
      }
      return sendAnnouncement(res, 'unknown');
    }
  })
);

router.post('/api/user/giveaways/close', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'close', async (channel) => {
    const giveaway = await intendedGiveaway(req, res, channel);
    if (!giveaway) return;
    // Closing only the row would leave its Twitch reward taking points.
    if (giveaway.type === 'redeem') {
      return res.status(400).json({ error: 'End channel-point giveaways with redeem/close.' });
    }
    if (!(await closeGiveaway(giveaway.id))) return sendFailure(res, 'changed');
    return res.json({ success: true });
  })
);

async function setRewardPausedViaControl(channel: string, giveawayId: number, paused: boolean) {
  try {
    await axios.post(`${botUrl()}/giveaway/redeem/pause`, { channel, giveawayId, paused }, { timeout: 8000, headers: botControlHeaders() });
  } catch (err: any) {
    logger.error('[GiveawayDashboard] reward pause proxy failed', err?.response?.data || err?.message);
    throw err;
  }
}

router.post('/api/user/giveaways/pause', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'pause', async (channel) => {
    const giveaway = await intendedGiveaway(req, res, channel);
    if (!giveaway) return;
    if (giveaway.status !== 'open') return sendFailure(res, 'changed');
    if (giveaway.type === 'redeem' && giveaway.reward_id) {
      try {
        await setRewardPausedViaControl(channel.username, giveaway.id, true);
      } catch (err) {
        if (sendControlConflict(res, err)) return;
        return res.status(502).json({ error: 'Twitch could not pause the reward. The giveaway is still live.' });
      }
    }
    if (!(await pauseGiveaway(giveaway.id))) return sendFailure(res, 'changed');
    return res.json({ success: true });
  })
);

router.post('/api/user/giveaways/resume', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'resume', async (channel) => {
    const giveaway = await intendedGiveaway(req, res, channel);
    if (!giveaway) return;
    if (giveaway.status !== 'paused') return sendFailure(res, 'changed');
    if (giveaway.type === 'redeem' && giveaway.reward_id) {
      try {
        await setRewardPausedViaControl(channel.username, giveaway.id, false);
      } catch (err) {
        if (sendControlConflict(res, err)) return;
        return res.status(502).json({ error: 'Twitch could not resume the reward. The giveaway is still paused.' });
      }
    }
    if (!(await resumeGiveaway(giveaway.id))) return sendFailure(res, 'changed');
    return res.json({ success: true });
  })
);

// Save this round and open a fresh one. Channel-point rounds also get a new reward.
router.post('/api/user/giveaways/reset', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'reset', async (channel) => {
    const giveaway = await intendedGiveaway(req, res, channel);
    if (!giveaway) return;
    if (giveaway.type === 'redeem' && giveaway.reward_id) {
      try {
        await axios.post(
          `${botUrl()}/giveaway/redeem/reset`,
          { channel: channel.username, giveawayId: giveaway.id },
          { timeout: 15000, headers: botControlHeaders() },
        );
        return res.json({ success: true });
      } catch (err: any) {
        logger.error('[GiveawayDashboard] reward reset proxy failed', err?.response?.data || err?.message);
        if (sendControlConflict(res, err)) return;
        let error = 'Twitch could not open the next reward round. Your entries are saved.';
        if (err?.response?.data?.reason === 'round_cleared') {
          error = 'The last round is saved, but Twitch could not open the new reward. Press Resume to try again.';
        } else if (!err?.response) {
          error = 'The bot did not confirm the next round. Check the entries and reward before trying again.';
        }
        return res.status(502).json({ error });
      }
    }
    if (giveaway.type === 'redeem') {
      return res.status(409).json({ error: 'This giveaway has no Twitch reward yet. If it stays this way, end it and start a new one.' });
    }
    if (!(await startNextRound(giveaway.id))) return sendFailure(res, 'changed');
    return res.json({ success: true });
  })
);

// --- Channel-point redeem giveaway: reward + EventSub lifecycle lives in the bot process ---

router.post('/api/user/giveaways/redeem/start', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'redeemStart', async (channel) => {
    const prize = typeof req.body?.prize === 'string' ? req.body.prize.trim().slice(0, 45) : '';
    const cost = Math.max(1, Math.floor(Number(req.body?.cost) || 0));
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 200) : '';
    const backgroundColor = typeof req.body?.backgroundColor === 'string' ? req.body.backgroundColor : '';
    const winnerCount = Math.max(1, Math.min(50, Math.floor(Number(req.body?.winnerCount) || 1)));
    const maxPerUserPerStream = req.body?.maxPerUserPerStream;
    const maxPerStream = req.body?.maxPerStream;
    const cooldownSeconds = req.body?.cooldownSeconds;
    if (!cost) return res.status(400).json({ error: 'A point cost is required.' });
    try {
      const response = await axios.post(
        `${botUrl()}/giveaway/redeem/start`,
        {
          channel: channel.username,
          prize,
          cost,
          prompt,
          backgroundColor,
          winnerCount,
          maxPerUserPerStream,
          maxPerStream,
          cooldownSeconds,
        },
        { timeout: 10000, headers: botControlHeaders() }
      );
      return res.json(response.data);
    } catch (err: any) {
      const status = err?.response?.status;
      const data = err?.response?.data;
      if (status === 403 && data?.reason === 'no_scope') {
        return res.status(403).json({ error: 'Reauthorization required.', state: 'reauth_required', reauthUrl: '/reauth' });
      }
      if (sendControlConflict(res, err)) return;
      if (status === 409) return res.status(409).json({ error: data?.error || 'A giveaway is already active.' });
      logger.error('[GiveawayDashboard] redeemStart proxy failed', data || err?.message);
      return res.status(502).json({ error: 'Could not start the channel-point giveaway.' });
    }
  })
);

router.post('/api/user/giveaways/redeem/close', requireUserAPI, csrfProtection, (req, res) =>
  withChannel(req, res, 'redeemClose', async (channel) => {
    const giveaway = await intendedGiveaway(req, res, channel);
    if (!giveaway) return;
    try {
      await axios.post(
        `${botUrl()}/giveaway/redeem/stop`,
        { channel: channel.username, giveawayId: giveaway.id },
        { timeout: 10000, headers: botControlHeaders() }
      );
    } catch (err: any) {
      logger.error('[GiveawayDashboard] redeemClose proxy failed', err?.response?.data || err?.message);
      if (sendControlConflict(res, err)) return;
      return res.status(502).json({
        error: 'Twitch could not remove the reward. The giveaway was left active so you can retry.',
      });
    }
    // The bot has normally closed it already.
    await closeGiveaway(giveaway.id);
    return res.json({ success: true });
  })
);

export default router;
