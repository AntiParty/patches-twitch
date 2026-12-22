/**
 * Giveaway endpoints of the bot Control API. Reward, EventSub and chat work
 * happens here; the caller mounts it behind the control secret check.
 */
import { Router } from 'express';
import { Channel, Giveaway } from '@/db';
import {
  announcementText,
  claimAnnouncement,
  clearRewardCleanup,
  closeGiveaway,
  createGiveaway,
  getActiveGiveaway,
  getChannelGiveaway,
  isActiveReward,
  pauseGiveaway,
  queueRewardCleanup,
  recordAnnouncement,
  startNextRound,
  updateGiveawaySettings,
} from '@/services/giveaway.service';
import { RoundNotOpenedError, replaceRewardForNextRound } from '@/services/giveawayRoundReward.service';
import { endGiveawayReward } from '@/services/giveawayRewardState.service';
import { createRewardReplacingLeftover, type CreateRewardInput } from '@/services/twitchChannelPoints.service';
import type * as channelPoints from '@/services/twitchChannelPoints.service';
import type { ChatSendResult } from '@/util/chatSendOutcome';
import logger from '@/util/logger';

export interface GiveawayControlDependencies {
  twitch: Pick<
    typeof channelPoints,
    | 'checkRedemptionsScope'
    | 'createReward'
    | 'readReward'
    | 'openReward'
    | 'updateReward'
    | 'deleteReward'
    | 'setRewardPaused'
    | 'findManageableRewardByTitle'
    | 'getRewardDiagnostics'
  >;
  subscribeRedemption: (channel: Channel, rewardId: string) => Promise<void>;
  unsubscribeRedemption: (channel: Channel, rewardId: string) => Promise<void>;
  sendMessage: (message: string, channelName: string) => Promise<ChatSendResult | undefined>;
}

function readChannelName(req: any): string {
  return String(req.body?.channel || '').trim().toLowerCase();
}

function sendChanged(res: any) {
  return res.status(409).json({ reason: 'changed', error: 'The giveaway changed' });
}

export function createGiveawayControlRouter(deps: GiveawayControlDependencies): Router {
  const router = Router();
  const { twitch } = deps;

  const createReward = (channelId: number, input: CreateRewardInput, keepRewardId?: string) =>
    createRewardReplacingLeftover(channelId, input, keepRewardId, twitch);

  // Each of these changes the reward and the giveaway together, so only one may run per channel.
  const busy = new Set<string>();
  const exclusive = (handler: (channelName: string, req: any, res: any) => Promise<unknown>) =>
    async (req: any, res: any) => {
      const channelName = readChannelName(req);
      if (!channelName) return res.status(400).json({ error: 'channel is required' });
      if (busy.has(channelName)) {
        return res.status(409).json({ reason: 'in_progress', error: 'Another giveaway change is in progress' });
      }
      busy.add(channelName);
      try {
        await handler(channelName, req, res);
      } finally {
        busy.delete(channelName);
      }
    };

  /** The active giveaway, if it is the one the caller means. Otherwise sends a 409. */
  async function intendedGiveaway(channelName: string, req: any, res: any): Promise<Giveaway | null> {
    const giveaway = await getActiveGiveaway(channelName);
    if (!giveaway || Number(req.body?.giveawayId) !== giveaway.id) {
      sendChanged(res);
      return null;
    }
    return giveaway;
  }

  router.post('/giveaway/redeem/start', exclusive(async (channelName, req, res) => {
    const prize = typeof req.body?.prize === 'string' ? req.body.prize.trim().slice(0, 45) : '';
    const cost = Math.max(1, Math.floor(Number(req.body?.cost) || 0));
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : undefined;
    const backgroundColor = typeof req.body?.backgroundColor === 'string' ? req.body.backgroundColor : undefined;
    const winnerCount = Math.max(1, Math.min(50, Math.floor(Number(req.body?.winnerCount) || 1)));
    // Optional Twitch-enforced limits; anything below 1 or non-numeric means "no limit".
    const parseLimit = (v: any): number | undefined => {
      const n = Math.floor(Number(v));
      return Number.isFinite(n) && n >= 1 ? n : undefined;
    };
    const maxPerUserPerStream = parseLimit(req.body?.maxPerUserPerStream);
    const maxPerStream = parseLimit(req.body?.maxPerStream);
    const cooldownSeconds = parseLimit(req.body?.cooldownSeconds);
    if (!cost) return res.status(400).json({ error: 'channel and cost are required' });

    try {
      const channel = await Channel.findOne({ where: { username: channelName } });
      if (!channel?.twitch_user_id) {
        return res.status(404).json({ error: 'Channel not found' });
      }
      const scopeCheck = await twitch.checkRedemptionsScope(channel.id);
      if (scopeCheck === null) {
        // Twitch did not answer; that is not a missing scope.
        return res.status(503).json({ error: 'Could not reach Twitch. Please try again.' });
      }
      if (!scopeCheck) {
        return res.status(403).json({ reason: 'no_scope', error: 'Reauthorization required.' });
      }

      const created = await createGiveaway({
        channel: channelName,
        type: 'redeem',
        prize: prize || null,
        rewardCost: cost,
        targetWinnerCount: winnerCount,
        maxPerUserPerStream,
        maxPerStream,
        cooldownSeconds,
      });
      if (!created.ok) {
        return res.status(409).json({ error: 'A giveaway is already active. Close it first.' });
      }
      const { giveaway } = created;

      let rewardId: string | null = null;
      try {
        const reward = await createReward(channel.id, {
          title: prize || 'Giveaway Entry',
          cost,
          prompt,
          backgroundColor,
          maxPerUserPerStream,
          maxPerStream,
          cooldownSeconds,
        });
        if (!reward.ok) {
          await closeGiveaway(giveaway.id);
          if (reward.reason === 'no_scope') {
            return res.status(403).json({ reason: 'no_scope', error: 'Reauthorization required.' });
          }
          return res.status(502).json({ error: reward.message || 'Failed to create reward.' });
        }
        rewardId = reward.rewardId;
        await giveaway.update({ reward_id: rewardId });
        await deps.subscribeRedemption(channel, rewardId);
      } catch (error) {
        // Don't leave an active giveaway without its reward, or a reward without a giveaway.
        if (rewardId && !(await twitch.deleteReward(channel.id, rewardId).catch(() => false))) {
          await queueRewardCleanup(giveaway.id, rewardId);
        }
        await closeGiveaway(giveaway.id);
        throw error;
      }

      logger.info(`[ControlAPI] Started redeem giveaway for ${channelName} (reward ${rewardId})`);
      return res.json({ success: true, rewardId });
    } catch (err) {
      logger.error('[ControlAPI] Failed to start redeem giveaway:', err);
      return res.status(500).json({ error: 'Internal error' });
    }
  }));

  router.post('/giveaway/redeem/stop', exclusive(async (channelName, req, res) => {
    try {
      const channel = await Channel.findOne({ where: { username: channelName } });
      const giveaway = await intendedGiveaway(channelName, req, res);
      if (!giveaway) return;
      if (giveaway.reward_id && channel?.twitch_user_id) {
        const rewardId = giveaway.reward_id;
        // Remove the reward from the channel entirely when the giveaway ends.
        const ended = await endGiveawayReward({
          deleteReward: () => twitch.deleteReward(channel.id, rewardId),
          unsubscribe: () => deps.unsubscribeRedemption(channel, rewardId),
        });
        if (!ended) return res.status(502).json({ error: 'Twitch did not remove the reward' });
      }
      await closeGiveaway(giveaway.id);
      return res.json({ success: true });
    } catch (err) {
      logger.error('[ControlAPI] Failed to stop redeem giveaway:', err);
      return res.status(500).json({ error: 'Internal error' });
    }
  }));

  router.post('/giveaway/redeem/pause', exclusive(async (channelName, req, res) => {
    const paused = Boolean(req.body?.paused);
    try {
      const channel = await Channel.findOne({ where: { username: channelName } });
      const giveaway = await intendedGiveaway(channelName, req, res);
      if (!giveaway) return;
      if (giveaway.reward_id && channel?.twitch_user_id) {
        const updated = paused
          ? await twitch.setRewardPaused(channel.id, giveaway.reward_id, true)
          : await twitch.openReward(channel.id, giveaway.reward_id);
        if (!updated) return res.status(502).json({ error: 'Twitch did not update the reward' });
      }
      return res.json({ success: true });
    } catch (err) {
      logger.error('[ControlAPI] Failed to pause/resume redeem reward:', err);
      return res.status(500).json({ error: 'Internal error' });
    }
  }));

  // The web layer has validated the values; null turns a limit off, absent keeps it.
  router.post('/giveaway/redeem/update', exclusive(async (channelName, req, res) => {
    const { title, cost, prompt, backgroundColor, winnerCount, ...rest } = req.body?.settings ?? {};
    const { maxPerUserPerStream, maxPerStream, cooldownSeconds } = rest;
    try {
      const channel = await Channel.findOne({ where: { username: channelName } });
      const giveaway = await intendedGiveaway(channelName, req, res);
      if (!giveaway) return;
      if (giveaway.reward_id && channel?.twitch_user_id) {
        const updated = await twitch.updateReward(channel.id, giveaway.reward_id, {
          title, cost, prompt, backgroundColor, maxPerUserPerStream, maxPerStream, cooldownSeconds,
        });
        if (!updated) return res.status(502).json({ reason: 'rejected', error: 'Twitch did not update the reward' });
      }
      const saved = await updateGiveawaySettings(giveaway.id, {
        ...(title ? { prize: title } : {}),
        ...(cost ? { reward_cost: cost } : {}),
        ...(winnerCount ? { target_winner_count: winnerCount } : {}),
        ...(maxPerUserPerStream !== undefined ? { max_per_user_per_stream: maxPerUserPerStream } : {}),
        ...(maxPerStream !== undefined ? { max_per_stream: maxPerStream } : {}),
        ...(cooldownSeconds !== undefined ? { cooldown_seconds: cooldownSeconds } : {}),
      });
      if (!saved) return sendChanged(res);
      return res.json({ success: true });
    } catch (err) {
      logger.error('[ControlAPI] Failed to update redeem giveaway:', err);
      return res.status(500).json({ error: 'Internal error' });
    }
  }));

  router.post('/giveaway/redeem/reset', exclusive(async (channelName, req, res) => {
    try {
      const channel = await Channel.findOne({ where: { username: channelName } });
      const giveaway = await intendedGiveaway(channelName, req, res);
      if (!giveaway) return;
      const oldRewardId = giveaway.reward_id;
      if (!channel?.twitch_user_id || !oldRewardId) {
        return res.status(409).json({ error: 'Active channel-point giveaway not found' });
      }

      const rewardId = await replaceRewardForNextRound(
        {
          channelId: channel.id,
          rewardId: oldRewardId,
          wasOpen: giveaway.status === 'open',
          fallback: {
            title: (giveaway.prize || 'Giveaway Entry').slice(0, 45),
            cost: giveaway.reward_cost || 1,
            maxPerUserPerStream: giveaway.max_per_user_per_stream,
            maxPerStream: giveaway.max_per_stream,
            cooldownSeconds: giveaway.cooldown_seconds,
          },
        },
        {
          readReward: twitch.readReward,
          updateReward: twitch.updateReward,
          setRewardPaused: twitch.setRewardPaused,
          createReward,
          openReward: twitch.openReward,
          getRewardPausedState: async (channelId, nextRewardId) =>
            (await twitch.getRewardDiagnostics(channelId, nextRewardId))?.isPaused ?? null,
          deleteReward: twitch.deleteReward,
          addSubscription: (nextRewardId) => {
            void deps.subscribeRedemption(channel, nextRewardId).catch((error) => {
              logger.warn(`[ControlAPI] Could not subscribe redemption ${nextRewardId}:`, error);
            });
          },
          removeSubscription: (rewardToRemove) => deps.unsubscribeRedemption(channel, rewardToRemove),
          startNextRound: async (nextRewardId) => Boolean(await startNextRound(giveaway.id, nextRewardId)),
          isActiveReward,
          queueCleanup: (rewardToDelete) => queueRewardCleanup(giveaway.id, rewardToDelete),
          clearCleanup: (deletedRewardId) => clearRewardCleanup(giveaway.id, deletedRewardId),
        },
      );

      logger.info(`[ControlAPI] Opened next giveaway round for ${channelName} (reward ${rewardId})`);
      return res.json({ success: true, rewardId });
    } catch (err) {
      logger.error('[ControlAPI] Failed to reset redeem giveaway:', err);
      if (err instanceof RoundNotOpenedError) {
        // Match the paused reward, so Resume in the dashboard reopens both.
        const giveaway = await getActiveGiveaway(channelName).catch(() => null);
        if (giveaway) await pauseGiveaway(giveaway.id).catch(() => false);
        return res.status(502).json({ reason: 'round_cleared', error: 'The next round started but its reward is still paused' });
      }
      return res.status(502).json({ error: 'Could not open the next giveaway round' });
    }
  }));

  // The bot sends and records, so the outcome is kept even if the web request gives up.
  router.post('/giveaway/announce', async (req: any, res: any) => {
    const channelName = readChannelName(req);
    const giveawayId = Number(req.body?.giveawayId);
    const userId = typeof req.body?.userId === 'string' ? req.body.userId : '';
    if (!channelName || !userId || !Number.isInteger(giveawayId)) return sendChanged(res);

    try {
      if (!(await getChannelGiveaway(channelName, giveawayId))) {
        return res.status(404).json({ reason: 'not_found', error: 'Giveaway not found' });
      }
      const claim = await claimAnnouncement(giveawayId, userId, req.body?.repeat !== false);
      if (!claim.ok) return res.status(409).json({ reason: claim.reason });
      if (!claim.send) return res.json({ outcome: claim.outcome });

      const fresh = await getChannelGiveaway(channelName, giveawayId);
      const message = fresh && announcementText(fresh, userId);
      if (!message) return res.status(409).json({ reason: 'not_winner' });

      let result: ChatSendResult;
      try {
        result = (await deps.sendMessage(message, channelName)) ?? { status: 'unknown' };
      } catch (err) {
        logger.error('[ControlAPI] Giveaway announcement failed:', err);
        result = { status: 'unknown' };
      }
      // Twitch drops a duplicate only when the same message reached chat moments ago.
      const status = result.code === 'msg_duplicate' || result.status === 'sent'
        ? 'sent'
        : result.status === 'rejected' ? 'failed' : 'unknown';
      const code = status === 'sent' ? undefined : result.code;
      await recordAnnouncement(giveawayId, userId, claim.stamp, status, code);
      return res.json({ outcome: status, code });
    } catch (err) {
      logger.error('[ControlAPI] Failed to announce giveaway winner:', err);
      return res.status(500).json({ error: 'Internal error' });
    }
  });

  return router;
}
